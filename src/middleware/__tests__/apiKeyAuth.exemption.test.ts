import express, { Express } from "express";
import request from "supertest";

import { apiKeyAuth, requireScope } from "../apiKeyAuth";

describe("apiKeyAuth route exemptions and requireScope fail-closed (#320)", () => {
  afterEach(() => {
    delete process.env.API_KEYS;
  });

  it("exempts only /health and /health/* (plus /openapi.json) from apiKeyAuth", async () => {
    process.env.API_KEYS = "secret-key-1";
    const app: Express = express();
    app.use("/api/v1", apiKeyAuth, (_req, res) => {
      res.status(200).json({ ok: true });
    });

    expect((await request(app).get("/api/v1/health")).status).toBe(200);
    expect((await request(app).get("/api/v1/health/live")).status).toBe(200);
    expect((await request(app).get("/api/v1/health-admin")).status).toBe(401);
  });

  it("returns 401 for requireScope when apiKeyAuth did not run", async () => {
    const app: Express = express();
    app.get("/admin", requireScope("admin"), (_req, res) => {
      res.status(200).json({ ok: true });
    });

    const res = await request(app).get("/admin");
    expect(res.status).toBe(401);
  });
});
