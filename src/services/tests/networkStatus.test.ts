/**
 * Tests for networkStatus.ts fixes from issue #268:
 *  - getLatestLedger() routes through the 2s cache (getLatestLedgerCached)
 *  - concurrent calls are coalesced via Singleflight
 *  - emitLedgerClose fires only when sequence advances
 *  - getNetworkStatus() returns live baseFee from getFeeStats()
 */

import * as stellarConfig from "../../config/stellar";
import {
  getLatestLedger,
  getLatestLedgerCached,
  getNetworkStatus,
  onLedgerClose,
  getLedgerCacheStats,
} from "../networkStatus";

jest.mock("../../config/stellar", () => ({
  ...jest.requireActual("../../config/stellar"),
  getRpcServer: jest.fn(),
  getNetworkConfig: jest.fn(() => ({
    networkPassphrase: "Test SDF Network ; September 2015",
  })),
}));

const mockedGetRpcServer = stellarConfig.getRpcServer as jest.MockedFunction<
  typeof stellarConfig.getRpcServer
>;

function makeMockServer(
  sequence: number,
  baseFee = "200",
  getFeeStatsImpl?: () => Promise<unknown>,
) {
  return {
    getLatestLedger: jest.fn().mockResolvedValue({ sequence }),
    getFeeStats: getFeeStatsImpl
      ? jest.fn(getFeeStatsImpl)
      : jest.fn().mockResolvedValue({ lastLedgerBaseFee: baseFee }),
  } as unknown as import("@stellar/stellar-sdk").rpc.Server;
}

// Reset module-level cache state between tests by forcing a unique network
// per test group so entries never bleed between suites.
//
// Note: because networkStatus.ts uses module-level Maps, tests that share the
// same network string may interact.  We work around this with forceRefresh
// and by using distinct sequence numbers.

describe("getLatestLedgerCached — 2s TTL and singleflight (#268)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Reset NETWORK_STATUS_TTL_MS so getNetworkStatus cache doesn't interfere.
    delete process.env.NETWORK_STATUS_TTL_MS;
  });

  it("caches the result and avoids a second RPC call within the TTL", async () => {
    const server = makeMockServer(100);
    mockedGetRpcServer.mockReturnValue(server);

    const r1 = await getLatestLedgerCached("testnet", true);
    const r2 = await getLatestLedgerCached("testnet");
    expect(r1.sequence).toBe(100);
    expect(r2.sequence).toBe(100);
    // getLatestLedger should have been called only once.
    expect(server.getLatestLedger).toHaveBeenCalledTimes(1);
  });

  it("re-fetches after forceRefresh", async () => {
    const server = makeMockServer(200);
    mockedGetRpcServer.mockReturnValue(server);

    await getLatestLedgerCached("testnet", true);
    await getLatestLedgerCached("testnet", true);
    expect(server.getLatestLedger).toHaveBeenCalledTimes(2);
  });
});

describe("getLatestLedger — routes through 2s cache not 10s status (#268)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns the latest ledger sequence", async () => {
    const server = makeMockServer(300);
    mockedGetRpcServer.mockReturnValue(server);

    const seq = await getLatestLedger("testnet");
    expect(typeof seq).toBe("number");
    expect(seq).toBeGreaterThan(0);
  });

  it("coalesces concurrent calls to getLatestLedger via singleflight", async () => {
    // Use a delayed mock so concurrent calls can queue up.
    let resolveCall!: (v: { sequence: number }) => void;
    const server = {
      getLatestLedger: jest
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<{ sequence: number }>((r) => {
              resolveCall = r;
            }),
        )
        .mockResolvedValue({ sequence: 400 }),
      getFeeStats: jest.fn().mockResolvedValue({ lastLedgerBaseFee: "150" }),
    } as unknown as import("@stellar/stellar-sdk").rpc.Server;
    mockedGetRpcServer.mockReturnValue(server);

    // Kick off two concurrent calls before the first resolves.
    const p1 = getLatestLedgerCached("futurenet", true);
    const p2 = getLatestLedgerCached("futurenet", true);

    // Let the first call resolve.
    resolveCall({ sequence: 400 });
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1.sequence).toBe(400);
    expect(r2.sequence).toBe(400);
    // The singleflight should have coalesced at least one RPC call.
    expect(server.getLatestLedger).toHaveBeenCalledTimes(1);
  });
});

describe("emitLedgerClose — deduplicate on same sequence (#268)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NETWORK_STATUS_TTL_MS = "0"; // force every call to bypass cache
  });

  afterEach(() => {
    delete process.env.NETWORK_STATUS_TTL_MS;
  });

  it("fires only once per unique ledger sequence", async () => {
    const server = makeMockServer(500);
    mockedGetRpcServer.mockReturnValue(server);

    const listener = jest.fn();
    const unsub = onLedgerClose(listener);

    await getNetworkStatus("mainnet");
    await getNetworkStatus("mainnet");

    // Both calls return sequence 500; listener must have fired exactly once.
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][1].ledger).toBe(500);

    unsub();
  });

  it("fires again when the sequence advances", async () => {
    const server = {
      getLatestLedger: jest
        .fn()
        .mockResolvedValueOnce({ sequence: 600 })
        .mockResolvedValueOnce({ sequence: 601 }),
      getFeeStats: jest.fn().mockResolvedValue({ lastLedgerBaseFee: "100" }),
    } as unknown as import("@stellar/stellar-sdk").rpc.Server;
    mockedGetRpcServer.mockReturnValue(server);

    const listener = jest.fn();
    const unsub = onLedgerClose(listener);

    await getNetworkStatus("futurenet");
    await getNetworkStatus("futurenet");

    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener.mock.calls[0][1].ledger).toBe(600);
    expect(listener.mock.calls[1][1].ledger).toBe(601);

    unsub();
  });
});

describe("getNetworkStatus — live baseFee from getFeeStats (#268)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NETWORK_STATUS_TTL_MS = "0"; // bypass cache
  });

  afterEach(() => {
    delete process.env.NETWORK_STATUS_TTL_MS;
  });

  it("returns baseFee from getFeeStats when available", async () => {
    const server = makeMockServer(700, "250");
    mockedGetRpcServer.mockReturnValue(server);

    const result = await getNetworkStatus("testnet");
    expect(result.baseFee).toBe("250");
  });

  it("falls back to '100' when getFeeStats rejects", async () => {
    const server = {
      getLatestLedger: jest.fn().mockResolvedValue({ sequence: 800 }),
      getFeeStats: jest.fn().mockRejectedValue(new Error("not supported")),
    } as unknown as import("@stellar/stellar-sdk").rpc.Server;
    mockedGetRpcServer.mockReturnValue(server);

    const result = await getNetworkStatus("testnet");
    expect(result.baseFee).toBe("100");
  });

  it("falls back to '100' when getFeeStats is not a function", async () => {
    const server = {
      getLatestLedger: jest.fn().mockResolvedValue({ sequence: 900 }),
      // No getFeeStats method at all.
    } as unknown as import("@stellar/stellar-sdk").rpc.Server;
    mockedGetRpcServer.mockReturnValue(server);

    const result = await getNetworkStatus("mainnet");
    expect(result.baseFee).toBe("100");
  });
});
