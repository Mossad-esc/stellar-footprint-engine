import request from "supertest";

jest.mock("@services/simulator", () => ({
  simulateTransaction: jest.fn(),
  simulateDependentBatch: jest.fn(),
  simulateDryRun: jest.fn(),
}));

jest.mock("@services/decoder", () => ({
  decodeXdr: jest.fn(),
}));

jest.mock("@services/webhook", () => {
  const actual = jest.requireActual("@services/webhook");
  return {
    ...actual,
    getJob: jest.fn(),
    retryDeadLetter: jest.fn(),
  };
});

jest.mock("@middleware/metrics", () => ({
  __esModule: true,
  metricsMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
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

import app from "../../index";
import { simulateTransaction, simulateDependentBatch } from "@services/simulator";
import { decodeXdr } from "@services/decoder";
import { getJob, retryDeadLetter } from "@services/webhook";

const mockSimulateTransaction = simulateTransaction as jest.MockedFunction<
  typeof simulateTransaction
>;
const mockSimulateDependentBatch = simulateDependentBatch as jest.MockedFunction<
  typeof simulateDependentBatch
>;
const mockDecodeXdr = decodeXdr as jest.MockedFunction<typeof decodeXdr>;
const mockGetJob = getJob as jest.MockedFunction<typeof getJob>;
const mockRetryDeadLetter = retryDeadLetter as jest.MockedFunction<
  typeof retryDeadLetter
>;

describe("POST /api/v1/simulate/jobs/:jobId/retry", () => {
  beforeEach(() => jest.clearAllMocks());

  it("returns 404 when job does not exist", async () => {
    mockGetJob.mockReturnValue(undefined);
    const res = await request(app)
      .post("/api/v1/simulate/jobs/00000000-0000-0000-0000-000000000000/retry")
      .set("Content-Type", "application/json")
      .send({});
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({
      success: false,
      error: "Webhook job not found",
    });
  });

  it("returns 400 when job exists but is not dead-lettered", async () => {
    mockGetJob.mockReturnValue({
      jobId: "j1",
      webhookUrl: "https://example.com",
      status: "delivered",
      deliveryStatus: "delivered",
      createdAt: new Date().toISOString(),
      attempts: 1,
      maxRetries: 3,
    } as any);
    mockRetryDeadLetter.mockResolvedValue(false);

    const res = await request(app)
      .post("/api/v1/simulate/jobs/j1/retry")
      .set("Content-Type", "application/json")
      .send({});
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      success: false,
      error: "Only dead-lettered jobs can be retried",
    });
  });

  it("returns 200 and schedules redelivery for dead-lettered job", async () => {
    mockGetJob.mockReturnValue({
      jobId: "j2",
      webhookUrl: "https://example.com",
      status: "dead_letter",
      deliveryStatus: "dead_letter",
      createdAt: new Date().toISOString(),
      attempts: 4,
      maxRetries: 3,
    } as any);
    mockRetryDeadLetter.mockResolvedValue(true);

    const res = await request(app)
      .post("/api/v1/simulate/jobs/j2/retry")
      .set("Content-Type", "application/json")
      .send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      data: {
        jobId: "j2",
        status: "pending",
        deliveryStatus: "pending",
        message: "Webhook redelivery scheduled",
      },
    });
    expect(mockRetryDeadLetter).toHaveBeenCalledWith("j2");
  });
});

describe("POST /api/v1/simulate/batch/dag", () => {
  beforeEach(() => jest.clearAllMocks());

  it("returns 400 when transactions is missing/empty", async () => {
    const res = await request(app)
      .post("/api/v1/simulate/batch/dag")
      .send({ transactions: [] });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      success: false,
      error: "transactions must be a non-empty array",
    });
    expect(mockSimulateDependentBatch).not.toHaveBeenCalled();
  });

  it("returns 200 with results on success", async () => {
    mockSimulateDependentBatch.mockResolvedValue([
      { id: "a", success: true, result: { ok: true } as any },
    ] as any);

    const res = await request(app)
      .post("/api/v1/simulate/batch/dag")
      .send({
        network: "testnet",
        transactions: [{ id: "a", xdr: "AAAA" }],
      });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      data: { results: [{ id: "a", success: true }] },
    });
    expect(mockSimulateDependentBatch).toHaveBeenCalledWith(
      [{ id: "a", xdr: "AAAA" }],
      "testnet",
    );
  });

  it("returns 500 when simulateDependentBatch throws", async () => {
    mockSimulateDependentBatch.mockRejectedValue(new Error("dag boom"));

    const res = await request(app)
      .post("/api/v1/simulate/batch/dag")
      .send({ transactions: [{ id: "a", xdr: "AAAA" }] });

    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({
      success: false,
      error: "dag boom",
    });
  });
});

describe("POST /api/v1/rpc", () => {
  beforeEach(() => jest.clearAllMocks());

  it("returns 400 invalid request when jsonrpc/id invalid", async () => {
    const res = await request(app).post("/api/v1/rpc").send({ method: "x" });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      jsonrpc: "2.0",
      error: { code: -32600, message: "Invalid Request" },
    });
  });

  it("handles simulateTransaction method", async () => {
    mockSimulateTransaction.mockResolvedValue({ success: true } as any);
    const res = await request(app)
      .post("/api/v1/rpc")
      .send({
        jsonrpc: "2.0",
        id: 1,
        method: "simulateTransaction",
        params: ["XDR", "testnet"],
      });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: { success: true },
    });
    expect(mockSimulateTransaction).toHaveBeenCalledWith("XDR", "testnet");
  });

  it("handles estimateFee method", async () => {
    const res = await request(app)
      .post("/api/v1/rpc")
      .send({ jsonrpc: "2.0", id: "abc", method: "estimateFee", params: [] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ jsonrpc: "2.0", id: "abc", result: {} });
  });

  it("handles decodeXdr method", async () => {
    mockDecodeXdr.mockReturnValue({ success: true, decoded: { a: 1 } } as any);
    const res = await request(app)
      .post("/api/v1/rpc")
      .send({
        jsonrpc: "2.0",
        id: 2,
        method: "decodeXdr",
        params: ["XDR", "transaction"],
      });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      jsonrpc: "2.0",
      id: 2,
      result: { success: true, decoded: { a: 1 } },
    });
    expect(mockDecodeXdr).toHaveBeenCalledWith("XDR", "transaction");
  });

  it("returns method not found for unknown method", async () => {
    const res = await request(app)
      .post("/api/v1/rpc")
      .send({ jsonrpc: "2.0", id: 3, method: "nope", params: [] });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      jsonrpc: "2.0",
      id: 3,
      error: { code: -32601, message: "Method not found" },
    });
  });

  it("returns error object when handler throws", async () => {
    mockSimulateTransaction.mockRejectedValue(new Error("rpc fail"));
    const res = await request(app)
      .post("/api/v1/rpc")
      .send({
        jsonrpc: "2.0",
        id: 9,
        method: "simulateTransaction",
        params: ["XDR"],
      });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      jsonrpc: "2.0",
      id: 9,
      error: { code: -32602, message: "rpc fail" },
    });
  });
});
