import request from "supertest";
import app from "../index";

describe("CORS headers", () => {
  it("allows the additional request headers in preflight responses", async () => {
    const response = await request(app)
      .options("/health")
      .set("Access-Control-Request-Method", "GET")
      .set(
        "Access-Control-Request-Headers",
        "x-admin-key,if-none-match,cache-control,accept-language",
      );

    expect(response.status).toBe(204);
    const allowedHeaders = response.headers["access-control-allow-headers"]
      .toLowerCase()
      .split(",")
      .map((header: string) => header.trim());

    expect(allowedHeaders).toEqual(
      expect.arrayContaining([
        "x-admin-key",
        "if-none-match",
        "cache-control",
        "accept-language",
      ]),
    );
  });

  it("exposes the documented response headers to browser clients", async () => {
    const response = await request(app)
      .options("/health")
      .set("Access-Control-Request-Method", "GET");

    const exposedHeaders = response.headers["access-control-expose-headers"]
      .toLowerCase()
      .split(",")
      .map((header: string) => header.trim());

    expect(exposedHeaders).toEqual(
      expect.arrayContaining([
        "x-cache",
        "x-simulation-mode",
        "x-request-id",
        "etag",
        "retry-after",
        "ratelimit-limit",
        "ratelimit-remaining",
        "ratelimit-reset",
      ]),
    );
  });
});
