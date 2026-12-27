import { randomUUID } from "node:crypto";
import type { NestMiddleware } from "@nestjs/common";

interface RequestWithId {
  headers: { "x-request-id"?: string | string[] };
  requestId?: string;
}

interface ResponseWithHeaders {
  setHeader(name: string, value: string): unknown;
}

export class RequestIdMiddleware implements NestMiddleware {
  use(request: RequestWithId, response: ResponseWithHeaders, next: () => void): void {
    const inboundId = request.headers["x-request-id"];
    const requestId = typeof inboundId === "string" && inboundId.trim() ? inboundId : randomUUID();

    request.requestId = requestId;
    response.setHeader("X-Request-Id", requestId);
    next();
  }
}
