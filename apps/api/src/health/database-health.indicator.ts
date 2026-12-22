import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { createConnection, Socket } from "node:net";
import type { AppConfig } from "../config/env.validation";

export interface HealthIndicatorResult {
  status: "up" | "down";
  details?: string;
}

const DATABASE_PROBE_TIMEOUT_MS = 1_000;

@Injectable()
export class DatabaseHealthIndicator {
  constructor(private readonly configService: ConfigService<AppConfig>) {}

  async check(): Promise<HealthIndicatorResult> {
    const databaseUrl = this.configService.get<string>("DATABASE_URL");

    if (!databaseUrl) {
      return {
        status: "down",
        details: "database probe failed: DATABASE_URL is not configured",
      };
    }

    try {
      await probeDatabase(databaseUrl, DATABASE_PROBE_TIMEOUT_MS);
      return { status: "up", details: "database probe succeeded" };
    } catch (error) {
      return {
        status: "down",
        details: `database probe failed: ${toErrorMessage(error)}`,
      };
    }
  }
}

export async function probeDatabase(databaseUrl: string, timeoutMs: number): Promise<void> {
  const connection = parseDatabaseUrl(databaseUrl);

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let buffer = Buffer.alloc(0);
    let authenticationComplete = false;
    let queryPhase = false;
    let clientFirstBare = "";
    let serverFirst = "";
    let saslNonce = "";

    const socket = createConnection({ host: connection.host, port: connection.port }, () => {
      socket.write(createStartupMessage(connection));
    });

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      socket.destroy();
      resolve();
    };

    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      socket.destroy();
      reject(error instanceof Error ? error : new Error(toErrorMessage(error)));
    };

    const timeout = setTimeout(
      () => fail(new Error(`database probe timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );

    socket.on("error", fail);
    socket.on("close", () => {
      if (!settled) fail(new Error("database connection closed before the probe completed"));
    });

    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);

      try {
        while (buffer.length >= 5) {
          const messageLength = buffer.readUInt32BE(1);
          const frameLength = messageLength + 1;
          if (buffer.length < frameLength) return;

          const messageType = String.fromCharCode(buffer[0]!);
          const payload = buffer.subarray(5, frameLength);
          buffer = buffer.subarray(frameLength);

          if (queryPhase) {
            if (messageType === "E") throw new Error(parseErrorMessage(payload));
            if (messageType === "Z") finish();
            continue;
          }

          if (messageType === "R") {
            handleAuthentication(payload);
          } else if (messageType === "E") {
            throw new Error(parseErrorMessage(payload));
          } else if (messageType === "Z") {
            if (!authenticationComplete) {
              throw new Error("database server did not complete authentication");
            }
            queryPhase = true;
            sendProtocolMessage(socket, "Q", Buffer.from("SELECT 1\0"));
          }
        }
      } catch (error) {
        fail(error);
      }
    });

    function handleAuthentication(payload: Buffer): void {
      const authenticationType = payload.readUInt32BE(0);

      if (authenticationType === 0) {
        authenticationComplete = true;
        return;
      }

      if (authenticationType === 3) {
        sendPasswordMessage(socket, connection.password);
        return;
      }

      if (authenticationType === 5) {
        const salt = payload.subarray(4, 8);
        const innerHash = createHash("md5")
          .update(`${connection.password}${connection.username}`)
          .digest("hex");
        const passwordHash = createHash("md5")
          .update(`${innerHash}${salt.toString("binary")}`)
          .digest("hex");
        sendPasswordMessage(socket, `md5${passwordHash}`);
        return;
      }

      if (authenticationType === 10) {
        const mechanisms = payload.subarray(4).toString("utf8").split("\0");
        if (!mechanisms.includes("SCRAM-SHA-256")) {
          throw new Error("database server does not support SCRAM-SHA-256");
        }

        saslNonce = randomBytes(18).toString("base64");
        clientFirstBare = `n=*,r=${saslNonce}`;
        const saslInitial = Buffer.from(`n,,${clientFirstBare}`);
        const mechanism = Buffer.from("SCRAM-SHA-256\0");
        const responseLength = Buffer.alloc(4);
        responseLength.writeUInt32BE(saslInitial.length);
        sendProtocolMessage(socket, "p", Buffer.concat([mechanism, responseLength, saslInitial]));
        return;
      }

      if (authenticationType === 11) {
        serverFirst = payload.subarray(4).toString("utf8");
        const attributes = parseScramAttributes(serverFirst);
        const serverNonce = attributes.get("r");
        const salt = attributes.get("s");
        const iterations = Number(attributes.get("i"));

        if (!serverNonce?.startsWith(saslNonce) || !salt || !iterations) {
          throw new Error("database server returned invalid SCRAM authentication data");
        }

        const clientFinalWithoutProof = `c=biws,r=${serverNonce}`;
        const saltedPassword = pbkdf2Sync(
          connection.password,
          Buffer.from(salt, "base64"),
          iterations,
          32,
          "sha256",
        );
        const clientKey = createHmac("sha256", saltedPassword).update("Client Key").digest();
        const storedKey = createHash("sha256").update(clientKey).digest();
        const authMessage = `${clientFirstBare},${serverFirst},${clientFinalWithoutProof}`;
        const clientSignature = createHmac("sha256", storedKey).update(authMessage).digest();
        const proof = Buffer.alloc(clientKey.length);
        for (let index = 0; index < proof.length; index += 1) {
          proof[index] = clientKey[index]! ^ clientSignature[index]!;
        }

        sendProtocolMessage(
          socket,
          "p",
          Buffer.from(`${clientFinalWithoutProof},p=${proof.toString("base64")}`),
        );
        return;
      }

      if (authenticationType === 12) return;

      throw new Error(`unsupported database authentication type: ${authenticationType}`);
    }
  });
}

function parseDatabaseUrl(databaseUrl: string): {
  host: string;
  port: number;
  username: string;
  password: string;
  database: string;
} {
  const url = new URL(databaseUrl);
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new Error("DATABASE_URL must use postgres:// or postgresql://");
  }

  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : 5432,
    username: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)),
  };
}

function createStartupMessage(connection: { username: string; database: string }): Buffer {
  const protocolVersion = Buffer.alloc(4);
  protocolVersion.writeUInt32BE(196_608);

  const fields = Buffer.from(
    `user\0${connection.username}\0database\0${connection.database}\0client_encoding\0UTF8\0\0`,
  );
  const payload = Buffer.concat([protocolVersion, fields]);
  const header = Buffer.alloc(4);
  header.writeUInt32BE(payload.length + 4);
  return Buffer.concat([header, payload]);
}

function sendPasswordMessage(socket: Socket, password: string): void {
  sendProtocolMessage(socket, "p", Buffer.from(`${password}\0`));
}

function sendProtocolMessage(socket: Socket, type: string, payload: Buffer): void {
  const header = Buffer.alloc(5);
  header.writeUInt8(type.charCodeAt(0), 0);
  header.writeUInt32BE(payload.length + 4, 1);
  socket.write(Buffer.concat([header, payload]));
}

function parseErrorMessage(payload: Buffer): string {
  let message = "database probe failed";
  for (let offset = 0; offset < payload.length;) {
    const fieldType = payload[offset]!;
    offset += 1;
    if (fieldType === 0) break;

    const end = payload.indexOf(0, offset);
    if (end === -1) break;
    if (fieldType === "M".charCodeAt(0)) message = payload.subarray(offset, end).toString();
    offset = end + 1;
  }
  return message;
}

function parseScramAttributes(value: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const attribute of value.split(",")) {
    const separator = attribute.indexOf("=");
    if (separator > 0) {
      attributes.set(attribute.slice(0, separator), attribute.slice(separator + 1));
    }
  }
  return attributes;
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
