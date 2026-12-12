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

import { simulateTransaction } from "@services/simulator";

import {
  HISTORY_MAX_IPS,
  clearHistoryStore,
  historyStore,
  pruneExpiredHistory,
  recordHistory,
  type HistoryEntry,
} from "../controllers";

const mockSimulateTransaction = simulateTransaction as jest.MockedFunction<
  typeof simulateTransaction
>;

const VALID_XDR =
  "AAAAAgAAAACnDQTKOBdaOH0ynf6k7SpkytahlUjNsWgm4WEB8rmE1QAAAGQAAAAAAAAAZwAAAAEAAAAAAAAAAAAAAABp6joKAAAAAAAAAAEAAAAAAAAAGAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFaGVsbG8AAAAAAAABAAAAAQAAAAAAAAAAAAAAAfK5hNUAAABAIbPVF4x6vSLx/J3T0SDhvTNtytA/BNO+qMJ74p/b3Y8xpBhR7xzy68FuEyffaF9fNXHEC+77WK+oOJpfon1tCg==";

const makeEntry = (overrides: Partial<HistoryEntry> = {}): HistoryEntry => ({
  timestamp: new Date().toISOString(),
  network: "testnet",
  success: true,
  readOnlyCount: 2,
  readWriteCount: 1,
  ...overrides,
});

const successResult = () => ({
  success: true,
  footprint: {
    readOnly: [{ xdr: "ro1" }, { xdr: "ro2" }],
    readWrite: [{ xdr: "rw1" }],
  },
  contracts: [],
  contractType: "unknown" as const,
  ttl: {},
  optimized: false,
  rawFootprint: { readOnly: ["ro1", "ro2"], readWrite: ["rw1"] },
  cost: { cpuInsns: "1000", memBytes: "512" },
});

const ipFor = (i: number): string =>
  `198.51.${Math.floor(i / 256) % 256}.${i % 256}`;

describe("simulate history wiring (#278)", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    clearHistoryStore();
    delete process.env.TRUSTED_PROXY_COUNT;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.TRUSTED_PROXY_COUNT;
  });

  it("records a completed simulation visible via GET /simulate/history", async () => {
    mockSimulateTransaction.mockResolvedValueOnce(successResult());

    const postRes = await request(app)
      .post("/api/v1/simulate")
      .send({ xdr: VALID_XDR, network: "testnet" });
    expect(postRes.status).toBe(200);

    const res = await request(app).get("/api/v1/simulate/history");
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({
      network: "testnet",
      success: true,
      readOnlyCount: 2,
      readWriteCount: 1,
    });
    expect(typeof res.body.data[0].timestamp).toBe("string");
  });

  it("records a failed simulation under status=failed", async () => {
    mockSimulateTransaction.mockResolvedValueOnce({
      success: false,
      error: "Transaction simulation failed: insufficient balance",
    });

    const postRes = await request(app)
      .post("/api/v1/simulate")
      .send({ xdr: VALID_XDR, network: "testnet" });
    expect(postRes.status).toBe(422);

    const failed = await request(app)
      .get("/api/v1/simulate/history")
      .query({ status: "failed" });
    expect(failed.body.total).toBe(1);
    expect(failed.body.data[0]).toMatchObject({
      success: false,
      readOnlyCount: 0,
      readWriteCount: 0,
    });

    const succeeded = await request(app)
      .get("/api/v1/simulate/history")
      .query({ status: "success" });
    expect(succeeded.body.total).toBe(0);
  });

  it("does not record when simulateTransaction throws", async () => {
    mockSimulateTransaction.mockRejectedValueOnce(
      new Error("RPC connection refused"),
    );

    const postRes = await request(app)
      .post("/api/v1/simulate")
      .send({ xdr: VALID_XDR, network: "testnet" });
    expect(postRes.status).toBe(500);

    const res = await request(app).get("/api/v1/simulate/history");
    expect(res.body.total).toBe(0);
  });

  it("records async webhook simulations once they complete", async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue({ ok: true }) as unknown as typeof fetch;
    mockSimulateTransaction.mockResolvedValueOnce(successResult());

    const postRes = await request(app).post("/api/v1/simulate").send({
      xdr: VALID_XDR,
      network: "mainnet",
      webhookUrl: "https://example.com/callback",
    });
    expect(postRes.status).toBe(202);

    await new Promise((resolve) => setTimeout(resolve, 25));

    const res = await request(app).get("/api/v1/simulate/history");
    expect(res.body.total).toBe(1);
    expect(res.body.data[0]).toMatchObject({
      network: "mainnet",
      success: true,
    });
  });

  it("ignores spoofed X-Forwarded-For when no trusted proxy is configured", async () => {
    mockSimulateTransaction.mockResolvedValueOnce(successResult());

    const postRes = await request(app)
      .post("/api/v1/simulate")
      .set("X-Forwarded-For", "203.0.113.99")
      .send({ xdr: VALID_XDR, network: "testnet" });
    expect(postRes.status).toBe(200);

    expect(historyStore.has("203.0.113.99")).toBe(false);

    const res = await request(app)
      .get("/api/v1/simulate/history")
      .set("X-Forwarded-For", "198.51.100.7");
    expect(res.body.total).toBe(1);
    expect(historyStore.has("198.51.100.7")).toBe(false);
  });

  it("keys history by the trusted-proxy client IP when TRUSTED_PROXY_COUNT is set", async () => {
    process.env.TRUSTED_PROXY_COUNT = "1";
    mockSimulateTransaction.mockResolvedValueOnce(successResult());

    const forwarded = "203.0.113.10, 127.0.0.1";
    const postRes = await request(app)
      .post("/api/v1/simulate")
      .set("X-Forwarded-For", forwarded)
      .send({ xdr: VALID_XDR, network: "testnet" });
    expect(postRes.status).toBe(200);
    expect(historyStore.has("203.0.113.10")).toBe(true);

    const res = await request(app)
      .get("/api/v1/simulate/history")
      .set("X-Forwarded-For", forwarded);
    expect(res.body.total).toBe(1);

    const direct = await request(app).get("/api/v1/simulate/history");
    expect(direct.body.total).toBe(0);
  });

  it("deletes the caller's bucket when all of its entries have expired", async () => {
    mockSimulateTransaction.mockResolvedValueOnce(successResult());

    const postRes = await request(app)
      .post("/api/v1/simulate")
      .send({ xdr: VALID_XDR, network: "testnet" });
    expect(postRes.status).toBe(200);

    const key = historyStore.keys().next().value as string;
    expect(key).toBeDefined();
    for (const item of historyStore.get(key) ?? []) {
      item.expiresAt = Date.now() - 1_000;
    }

    const res = await request(app).get("/api/v1/simulate/history");
    expect(res.body.total).toBe(0);
    expect(historyStore.has(key)).toBe(false);
  });
});

describe("historyStore bounds (#278)", () => {
  beforeEach(() => {
    clearHistoryStore();
  });

  it("evicts the oldest IP buckets beyond HISTORY_MAX_IPS without unbounded growth", () => {
    const extra = 5;
    for (let i = 0; i < HISTORY_MAX_IPS + extra; i++) {
      recordHistory(ipFor(i), makeEntry());
    }

    expect(historyStore.size).toBe(HISTORY_MAX_IPS);
    for (let i = 0; i < extra; i++) {
      expect(historyStore.has(ipFor(i))).toBe(false);
    }
    expect(historyStore.has(ipFor(HISTORY_MAX_IPS + extra - 1))).toBe(true);
  });

  it("keeps a recently recorded IP when evicting beyond the cap (LRU)", () => {
    const recentIp = "192.0.2.1";
    recordHistory(recentIp, makeEntry());
    for (let i = 0; i < HISTORY_MAX_IPS - 1; i++) {
      recordHistory(ipFor(i), makeEntry());
    }
    expect(historyStore.size).toBe(HISTORY_MAX_IPS);

    // Touch the oldest IP, then add one new IP: the untouched oldest goes.
    recordHistory(recentIp, makeEntry());
    recordHistory("192.0.2.2", makeEntry());

    expect(historyStore.size).toBe(HISTORY_MAX_IPS);
    expect(historyStore.has(recentIp)).toBe(true);
    expect(historyStore.has(ipFor(0))).toBe(false);
    expect(historyStore.has("192.0.2.2")).toBe(true);
  });

  it("prunes expired empty buckets across keys", () => {
    recordHistory("192.0.2.10", makeEntry());
    recordHistory("192.0.2.11", makeEntry());

    const expired = historyStore.get("192.0.2.10") ?? [];
    for (const item of expired) item.expiresAt = Date.now() - 1_000;

    pruneExpiredHistory();

    expect(historyStore.has("192.0.2.10")).toBe(false);
    expect(historyStore.has("192.0.2.11")).toBe(true);
    expect(historyStore.size).toBe(1);
  });
});
