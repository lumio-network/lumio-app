import { Injectable } from "@nestjs/common";
import { DatabaseHealthIndicator, type HealthIndicatorResult } from "./database-health.indicator";

@Injectable()
export class HealthService {
  constructor(private readonly databaseHealthIndicator: DatabaseHealthIndicator) {}

  async performHealthCheck(): Promise<{
    status: "ok" | "unhealthy";
    service: string;
    time: string;
    indicators: Record<string, unknown>;
  }> {
    const database = await this.checkDatabase();
    const indicators = {
      liveness: this.checkLiveness(),
      database,
    };
    const allHealthy = Object.values(indicators).every((indicator) => indicator.status === "up");

    return {
      status: allHealthy ? "ok" : "unhealthy",
      service: "lumio-api",
      time: new Date().toISOString(),
      indicators,
    };
  }

  private checkLiveness(): { status: "up" | "down"; details?: string } {
    try {
      const uptime = process.uptime();
      return uptime > 0
        ? { status: "up", details: `uptime: ${uptime}s` }
        : { status: "down", details: "process uptime is 0" };
    } catch (error) {
      return { status: "down", details: `liveness check failed: ${(error as Error).message}` };
    }
  }

  private async checkDatabase(): Promise<HealthIndicatorResult> {
    try {
      return await this.databaseHealthIndicator.check();
    } catch (error) {
      return {
        status: "down",
        details: `database probe failed: ${(error as Error).message}`,
      };
    }
  }
}
