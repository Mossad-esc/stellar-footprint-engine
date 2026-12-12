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
 * Regression tests for Issue #300 — unversioned multi-segment /api URLs must
 * redirect with "/"-joined paths instead of comma-delimited ones.
 */
describe("Unversioned /api redirect", () => {
  it("redirects a multi-segment URL with a joined path and preserves the query string", async () => {
    const response = await request(app).get(
      "/api/simulate/supported-networks?foo=1",
    );

    expect(response.status).toBe(308);
    expect(response.headers.location).toBe(
      "/api/v1/simulate/supported-networks?foo=1",
    );
  });

  it("redirects a single-segment URL unchanged", async () => {
    const response = await request(app).get("/api/simulate");

    expect(response.status).toBe(308);
    expect(response.headers.location).toBe("/api/v1/simulate");
  });
});
