import request from "supertest";

import app from "../index";

const REQUIRED_ALLOWED_HEADERS = [
  "x-admin-key",
  "if-none-match",
  "cache-control",
  "accept-language",
];

const REQUIRED_EXPOSED_HEADERS = [
  "x-cache",
  "x-simulation-mode",
  "x-request-id",
  "etag",
  "retry-after",
  "ratelimit-limit",
  "ratelimit-remaining",
  "ratelimit-reset",
];

function headerSet(value: string | undefined): Set<string> {
  return new Set(
    (value ?? "")
      .split(",")
      .map((header) => header.trim().toLowerCase())
      .filter(Boolean),
  );
}

describe("CORS allowed and exposed headers (#304)", () => {
  it("permits admin, conditional, cache and locale headers on preflight", async () => {
    const res = await request(app)
      .options("/api/v1/health")
      .set("Access-Control-Request-Method", "GET");

    expect(res.status).toBe(204);
    const allowed = headerSet(res.headers["access-control-allow-headers"]);
    for (const header of REQUIRED_ALLOWED_HEADERS) {
      expect(allowed).toContain(header);
    }
  });

  it("exposes operational response headers to cross-origin clients", async () => {
    const res = await request(app).get("/metrics");

    expect(res.status).toBe(200);
    const exposed = headerSet(res.headers["access-control-expose-headers"]);
    for (const header of REQUIRED_EXPOSED_HEADERS) {
      expect(exposed).toContain(header);
    }
  });
});
