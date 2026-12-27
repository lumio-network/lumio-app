import type { ArgumentsHost } from "@nestjs/common";
import { Logger } from "@nestjs/common";
import { AllExceptionsFilter } from "./all-exceptions.filter";
import { RequestIdMiddleware } from "../middleware/request-id.middleware";

describe("AllExceptionsFilter", () => {
  let loggerErrorSpy: jest.SpyInstance;

  beforeEach(() => {
    loggerErrorSpy = jest.spyOn(Logger.prototype, "error").mockImplementation();
  });

  afterEach(() => {
    loggerErrorSpy.mockRestore();
  });

  it("echoes an inbound request id into a 500 response and error log", () => {
    const request = {
      headers: { "x-request-id": "custom-trace-id-12345" },
      method: "GET",
      url: "/failure",
    };
    const response = { setHeader: jest.fn() };
    const json = jest.fn();
    const status = jest.fn(() => ({ json }));
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({ status }),
        getRequest: () => request,
      }),
    } as unknown as ArgumentsHost;

    new RequestIdMiddleware().use(request, response, jest.fn());
    new AllExceptionsFilter().catch(new Error("handler failed"), host);

    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: "custom-trace-id-12345",
      }),
    );
    expect(loggerErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining("requestId=custom-trace-id-12345"),
      expect.any(String),
    );
  });
});
