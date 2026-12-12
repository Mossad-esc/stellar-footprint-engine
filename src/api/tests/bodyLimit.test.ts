/* eslint-disable import-x/order */
import request from "supertest";

import app from "../../index";

// Mock the simulator service before any imports resolve it
jest.mock("@services/simulator", () => ({
  ...jest.requireActual("@services/simulator"),
  simulateTransaction: jest.fn(),
}));

// Mock metrics to avoid prom-client side effects in tests
jest.mock("@middleware/metrics", () => ({
  __esModule: true,
  metricsMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
  metrics: {
    incrementActiveSimulations: jest.fn(),
    decrementActiveSimulations: jest.fn(),
    recordSimulation: jest.fn(),
    recordSimulationDuration: jest.fn(),
    recordCacheHit: jest.fn(),
    recordCacheMiss: jest.fn(),
    recordRpcError: jest.fn(),
    recordXdrBytes: jest.fn(),
    getMetrics: jest.fn().mockResolvedValue(""),
    getRegister: jest.fn(),
  },
  default: {
    incrementActiveSimulations: jest.fn(),
    decrementActiveSimulations: jest.fn(),
    recordSimulation: jest.fn(),
    recordSimulationDuration: jest.fn(),
    recordCacheHit: jest.fn(),
    recordCacheMiss: jest.fn(),
    recordRpcError: jest.fn(),
    recordXdrBytes: jest.fn(),
    getMetrics: jest.fn().mockResolvedValue(""),
    getRegister: jest.fn(),
  },
}));

/**
 * Regression tests for Issue #303 — `POST /api/v1/decode/batch` must share
 * the 2MB batch body limit instead of falling back to the 250kb default.
 */
describe("Batch body-limit routing", () => {
  function buildPayload(sizeBytes: number): string {
    const prefix = '{"transactions":["';
    const suffix = '"]}';
    const fillerLength = Math.max(0, sizeBytes - prefix.length - suffix.length);
    return `${prefix}${"a".repeat(fillerLength)}${suffix}`;
  }

  it("accepts a 500KB payload on POST /api/v1/decode/batch (no 413)", async () => {
    const payload = buildPayload(500 * 1024);

    const response = await request(app)
      .post("/api/v1/decode/batch")
      .set("Content-Type", "application/json")
      .send(payload);

    // The transactions are garbage XDR, so a 4xx from the decode validation
    // is expected — but the body must clear the JSON parser first.
    expect(response.status).not.toBe(413);
  });

  it("still rejects a 500KB payload on POST /api/v1/simulate with 413", async () => {
    const payload = buildPayload(500 * 1024);

    const response = await request(app)
      .post("/api/v1/simulate")
      .set("Content-Type", "application/json")
      .send(payload);

    expect(response.status).toBe(413);
  });

  it("accepts a small payload on POST /api/v1/decode/batch", async () => {
    const response = await request(app)
      .post("/api/v1/decode/batch")
      .set("Content-Type", "application/json")
      .send({ transactions: [] });

    expect(response.status).not.toBe(413);
  });
});
