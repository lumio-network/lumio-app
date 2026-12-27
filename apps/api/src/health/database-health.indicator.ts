import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Client } from "pg";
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
  const client = new Client({
    connectionString: databaseUrl,
    connectionTimeoutMillis: timeoutMs,
    query_timeout: timeoutMs,
  });

  try {
    await client.connect();
    await client.query("SELECT 1");
  } finally {
    await client.end();
  }
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
