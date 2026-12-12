import * as StellarSdk from "@stellar/stellar-sdk";

import * as stellarConfig from "../../config/stellar";
import { RPC_MAX_PAYLOAD_BYTES } from "../../constants";
import { getRpcStats, resetRpcPool, simulateViaRpc } from "../rpcClient";

jest.mock("../../config/stellar", () => ({
  ...jest.requireActual("../../config/stellar"),
  getRpcServer: jest.fn(),
}));

jest.mock("../../middleware/metrics", () => ({
  __esModule: true,
  default: {
    recordHedgedRequest: jest.fn(),
    recordCacheHit: jest.fn(),
    recordCacheMiss: jest.fn(),
    recordL1Hit: jest.fn(),
    recordL1Miss: jest.fn(),
    recordL2Hit: jest.fn(),
    recordL2Miss: jest.fn(),
    recordSingleflightCoalesced: jest.fn(),
    recordSingleflightPending: jest.fn(),
    recordCacheLatency: jest.fn(),
    recordCacheOperation: jest.fn(),
    recordMemoryCacheKeys: jest.fn(),
    recordMemoryCacheBytes: jest.fn(),
    recordMemoryCacheEviction: jest.fn(),
    recordEmergencyTrim: jest.fn(),
    recordSimulation: jest.fn(),
    recordSimulationDuration: jest.fn(),
    recordRpcError: jest.fn(),
    incrementActiveSimulations: jest.fn(),
    decrementActiveSimulations: jest.fn(),
    recordXdrBytes: jest.fn(),
    recordFootprintEntries: jest.fn(),
    getMetrics: jest.fn().mockResolvedValue(""),
    getRegister: jest.fn(),
  },
}));

const mockedGetRpcServer = stellarConfig.getRpcServer as jest.MockedFunction<
  typeof stellarConfig.getRpcServer
>;

function createSampleTx() {
  const kp = StellarSdk.Keypair.random();
  const account = new StellarSdk.Account(kp.publicKey(), "1");
  return new StellarSdk.TransactionBuilder(account, {
    fee: StellarSdk.BASE_FEE,
    networkPassphrase: StellarSdk.Networks.TESTNET,
  })
    .addOperation(
      StellarSdk.Operation.manageData({ name: "ping", value: "pong" }),
    )
    .setTimeout(30)
    .build();
}

describe("#251 — pooled simulateViaRpc payload guard and rpc stats", () => {
  const mockSimulateTransaction = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    resetRpcPool();
    mockedGetRpcServer.mockReturnValue({
      simulateTransaction: mockSimulateTransaction,
      getLedgerEntries: jest.fn(),
    } as unknown as StellarSdk.rpc.Server);
  });

  afterEach(() => {
    resetRpcPool();
    delete process.env.TESTNET_RPC_URL;
    delete process.env.MAINNET_RPC_URL;
    delete process.env.FUTURENET_RPC_URL;
  });

  it("throws RPC_PAYLOAD_TOO_LARGE when a pooled response exceeds RPC_MAX_PAYLOAD_BYTES", async () => {
    process.env.TESTNET_RPC_URL = "https://rpc.example.com";
    const oversized = {
      id: "sim-big",
      latestLedger: 1,
      blob: "x".repeat(RPC_MAX_PAYLOAD_BYTES + 1),
    } as unknown as StellarSdk.rpc.Api.SimulateTransactionResponse;
    mockSimulateTransaction.mockResolvedValue(oversized);

    const tx = createSampleTx();
    await expect(simulateViaRpc(tx, "testnet")).rejects.toMatchObject({
      code: "RPC_PAYLOAD_TOO_LARGE",
    });
    expect(mockSimulateTransaction).toHaveBeenCalledTimes(1);
  });

  it("increments request count, error count, and latency on pooled calls", async () => {
    process.env.MAINNET_RPC_URL = "https://rpc.mainnet.example.com";
    mockSimulateTransaction.mockResolvedValue({
      id: "sim-1",
      latestLedger: 1,
    });

    const tx = createSampleTx();
    let fakeNow = 1_000_000;
    const nowSpy = jest.spyOn(Date, "now").mockImplementation(() => fakeNow);
    try {
      const pending = simulateViaRpc(tx, "mainnet");
      fakeNow += 25;
      const res = (await pending) as { id: string };
      expect(res.id).toBe("sim-1");

      const stats = getRpcStats();
      const mainnet = stats.find((s) => s.network === "mainnet");
      expect(mainnet).toBeDefined();
      if (mainnet === undefined) {
        throw new Error("mainnet stats missing");
      }
      expect(mainnet.requests).toBe(1);
      expect(mainnet.errors).toBe(0);
      expect(mainnet.avgLatencyMs).toBe(25);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("counts failed pooled calls in getRpcStats", async () => {
    process.env.FUTURENET_RPC_URL = "https://rpc.futurenet.example.com";
    mockSimulateTransaction.mockRejectedValue(new Error("boom"));

    const tx = createSampleTx();
    await expect(simulateViaRpc(tx, "futurenet")).rejects.toThrow("boom");

    const stats = getRpcStats();
    const futurenet = stats.find((s) => s.network === "futurenet");
    expect(futurenet).toBeDefined();
    if (futurenet === undefined) {
      throw new Error("futurenet stats missing");
    }
    expect(futurenet.requests).toBe(1);
    expect(futurenet.errors).toBe(1);
  });
});
