import { HealthService } from "./health.service";
import type { DatabaseHealthIndicator } from "./database-health.indicator";

describe("HealthService", () => {
  afterEach(() => jest.restoreAllMocks());

  const createDatabaseIndicator = (
    check: jest.Mock = jest.fn().mockResolvedValue({
      status: "up",
      details: "database probe succeeded",
    }),
  ) =>
    ({
      check,
    }) as unknown as DatabaseHealthIndicator;

  it("reports a healthy liveness and database check", async () => {
    const result = await new HealthService(createDatabaseIndicator()).performHealthCheck();

    expect(result.status).toBe("ok");
    expect(result.service).toBe("lumio-api");
    expect(result.indicators).toHaveProperty("liveness.status", "up");
    expect(result.indicators).toHaveProperty("database.status", "up");
  });

  it("reports an unhealthy liveness check", async () => {
    jest.spyOn(process, "uptime").mockReturnValue(0);

    const result = await new HealthService(createDatabaseIndicator()).performHealthCheck();

    expect(result.status).toBe("unhealthy");
    expect(result.indicators).toHaveProperty("liveness.status", "down");
  });

  it("reports the database indicator message when the probe throws", async () => {
    const databaseIndicator = createDatabaseIndicator(
      jest.fn().mockRejectedValue(new Error("database is unreachable")),
    );

    const result = await new HealthService(databaseIndicator).performHealthCheck();

    expect(result.status).toBe("unhealthy");
    expect(result.indicators).toHaveProperty("database.status", "down");
    expect(result.indicators).toHaveProperty(
      "database.details",
      "database probe failed: database is unreachable",
    );
  });
});
