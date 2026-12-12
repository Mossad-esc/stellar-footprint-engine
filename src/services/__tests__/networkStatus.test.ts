import type { Network } from "../../config/stellar";

const mockGetLatestLedger = jest.fn();
const mockGetRpcServer = jest.fn(() => ({
  getLatestLedger: mockGetLatestLedger,
}));
const mockGetNetworkConfig = jest.fn((network: Network) => ({
  networkPassphrase:
    network === "mainnet"
      ? "Public Global Stellar Network ; September 2015"
      : network === "futurenet"
        ? "Test SDF Future Network ; October 2022"
        : "Test SDF Network ; September 2015",
}));

jest.mock("../../config/stellar", () => ({
  getRpcServer: (network: Network) => mockGetRpcServer(network),
  getNetworkConfig: (network: Network) => mockGetNetworkConfig(network),
}));

jest.mock("../../utils/logger", () => ({
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
}));

describe("networkStatus", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    process.env = { ...originalEnv };
    delete process.env.NETWORK_STATUS_TTL_MS;
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.useRealTimers();
  });

  async function loadModule() {
    const mod = await import("../networkStatus");
    const loggerMod = await import("../../utils/logger");
    return { ...mod, logger: (loggerMod as any).logger as { warn: jest.Mock } };
  }

  it("fetches status from RPC and returns expected shape", async () => {
    mockGetLatestLedger.mockResolvedValueOnce({ sequence: 12345 });
    const { getNetworkStatus } = await loadModule();

    const result = await getNetworkStatus("testnet");

    expect(mockGetRpcServer).toHaveBeenCalledWith("testnet");
    expect(mockGetNetworkConfig).toHaveBeenCalledWith("testnet");
    expect(result).toEqual({
      ledger: 12345,
      baseFee: "100",
      networkPassphrase: "Test SDF Network ; September 2015",
      rpcLatencyMs: expect.any(Number),
    });
    expect(result.rpcLatencyMs).toBeGreaterThanOrEqual(0);
  });

  it("uses cached value within TTL", async () => {
    mockGetLatestLedger.mockResolvedValue({ sequence: 100 });
    const { getNetworkStatus } = await loadModule();

    const a = await getNetworkStatus("testnet");
    const b = await getNetworkStatus("testnet");

    expect(a).toBe(b);
    expect(mockGetLatestLedger).toHaveBeenCalledTimes(1);
  });

  it("refreshes after TTL expires and notifies listeners with fresh data", async () => {
    jest.useFakeTimers();
    process.env.NETWORK_STATUS_TTL_MS = "1000";
    mockGetLatestLedger
      .mockResolvedValueOnce({ sequence: 1 })
      .mockResolvedValueOnce({ sequence: 2 });

    const { getNetworkStatus, onLedgerClose } = await loadModule();
    const listener = jest.fn();
    onLedgerClose(listener);

    const first = await getNetworkStatus("testnet");
    expect(first.ledger).toBe(1);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenLastCalledWith(
      "testnet",
      expect.objectContaining({ ledger: 1 }),
    );

    await getNetworkStatus("testnet");
    expect(mockGetLatestLedger).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1001);
    const second = await getNetworkStatus("testnet");
    expect(second.ledger).toBe(2);
    expect(mockGetLatestLedger).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenLastCalledWith(
      "testnet",
      expect.objectContaining({ ledger: 2 }),
    );
  });

  it("caches per network independently", async () => {
    mockGetLatestLedger.mockImplementation(async () => ({
      sequence: mockGetRpcServer.mock.calls.length,
    }));
    const { getNetworkStatus } = await loadModule();

    await getNetworkStatus("testnet");
    await getNetworkStatus("mainnet");
    await getNetworkStatus("testnet");

    expect(mockGetLatestLedger).toHaveBeenCalledTimes(2);
    expect(mockGetRpcServer).toHaveBeenCalledWith("testnet");
    expect(mockGetRpcServer).toHaveBeenCalledWith("mainnet");
  });

  it("getLatestLedger returns the ledger sequence", async () => {
    mockGetLatestLedger.mockResolvedValueOnce({ sequence: 777 });
    const { getLatestLedger } = await loadModule();

    await expect(getLatestLedger("testnet")).resolves.toBe(777);
  });

  it("getLatestLedgerCached caches for 2s and can force refresh", async () => {
    jest.useFakeTimers();
    mockGetLatestLedger
      .mockResolvedValueOnce({ sequence: 10, closeTime: 1000 })
      .mockResolvedValueOnce({ sequence: 11, closeTime: 2000 })
      .mockResolvedValueOnce({ sequence: 12, closeTime: 3000 });

    const { getLatestLedgerCached, getLedgerCacheStats } = await loadModule();

    const a = await getLatestLedgerCached("testnet");
    const b = await getLatestLedgerCached("testnet");
    expect(a).toEqual({ sequence: 10, closeTime: 1000 });
    expect(b).toEqual({ sequence: 10, closeTime: 1000 });
    expect(mockGetLatestLedger).toHaveBeenCalledTimes(1);
    expect(getLedgerCacheStats()).toEqual({ hits: 1, misses: 1 });

    const c = await getLatestLedgerCached("testnet", true);
    expect(c).toEqual({ sequence: 11, closeTime: 2000 });
    expect(mockGetLatestLedger).toHaveBeenCalledTimes(2);

    jest.advanceTimersByTime(2001);
    const d = await getLatestLedgerCached("testnet");
    expect(d).toEqual({ sequence: 12, closeTime: 3000 });
    expect(mockGetLatestLedger).toHaveBeenCalledTimes(3);
  });

  it("getLatestLedgerCached falls back to Date.now() when closeTime missing", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    mockGetLatestLedger.mockResolvedValueOnce({ sequence: 55 });
    const { getLatestLedgerCached } = await loadModule();

    const res = await getLatestLedgerCached("testnet");
    expect(res.sequence).toBe(55);
    expect(res.closeTime).toBe(Date.now());
  });

  it("onLedgerClose returns unsubscribe function", async () => {
    jest.useFakeTimers();
    process.env.NETWORK_STATUS_TTL_MS = "1";
    mockGetLatestLedger
      .mockResolvedValueOnce({ sequence: 1 })
      .mockResolvedValueOnce({ sequence: 2 });

    const { getNetworkStatus, onLedgerClose } = await loadModule();
    const listener = jest.fn();
    const unsubscribe = onLedgerClose(listener);

    await getNetworkStatus("testnet");
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    jest.advanceTimersByTime(5);
    await getNetworkStatus("testnet");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("swallows listener errors and logs warning", async () => {
    mockGetLatestLedger.mockResolvedValueOnce({ sequence: 9 });
    const { getNetworkStatus, onLedgerClose, logger } = await loadModule();

    const bad = jest.fn(() => {
      throw new Error("listener boom");
    });
    const good = jest.fn();
    onLedgerClose(bad);
    onLedgerClose(good);

    const result = await getNetworkStatus("testnet");
    expect(result.ledger).toBe(9);
    expect(bad).toHaveBeenCalled();
    expect(good).toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  it("defaults to testnet when network arg omitted", async () => {
    mockGetLatestLedger.mockResolvedValueOnce({ sequence: 1 });
    const { getNetworkStatus } = await loadModule();
    await getNetworkStatus();
    expect(mockGetRpcServer).toHaveBeenCalledWith("testnet");
  });
});
