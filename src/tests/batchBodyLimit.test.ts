/**
 * Body size limits: batch endpoints (including decode batch) accept up to 2MB,
 * every other JSON route is capped at 250kb.
 */
import request from "supertest";

import app from "../index";

const LARGE_BODY = { items: ["x".repeat(500 * 1024)] };

describe("JSON body size limits", () => {
  it("does not reject a 500KB payload to POST /api/v1/decode/batch with 413", async () => {
    const res = await request(app)
      .post("/api/v1/decode/batch")
      .send(LARGE_BODY);
    expect(res.status).not.toBe(413);
  });

  it("does not reject a 500KB payload to POST /api/v1/simulate/batch with 413", async () => {
    const res = await request(app)
      .post("/api/v1/simulate/batch")
      .send(LARGE_BODY);
    expect(res.status).not.toBe(413);
  });

  it("still rejects a 500KB payload to POST /api/v1/simulate with 413", async () => {
    const res = await request(app).post("/api/v1/simulate").send(LARGE_BODY);
    expect(res.status).toBe(413);
  });
});
