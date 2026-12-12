const mockRedisInstance = {
  get: jest.fn(),
  set: jest.fn(),
  del: jest.fn(),
  quit: jest.fn(),
  disconnect: jest.fn(),
  on: jest.fn(),
};

jest.mock("ioredis", () => {
  return jest.fn().mockImplementation(() => mockRedisInstance);
});

jest.mock("../../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

describe("counterStore", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...originalEnv };
    delete process.env.BRUTE_FORCE_REDIS_URL;
    delete process.env.REDIS_URL;
    mockRedisInstance.get.mockResolvedValue(null);
    mockRedisInstance.set.mockResolvedValue("OK");
    mockRedisInstance.del.mockResolvedValue(1);
    mockRedisInstance.quit.mockResolvedValue("OK");
    mockRedisInstance.disconnect.mockImplementation(() => undefined);
    mockRedisInstance.on.mockImplementation(() => mockRedisInstance);
  });

  afterEach(async () => {
    // close singleton from whichever module instance was used
    jest.resetModules();
    process.env = originalEnv;
  });

  async function load() {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = await import("../counterStore");
    const loggerMod = await import("../../utils/logger");
    return { ...mod, logger: (loggerMod as any).logger };
  }

  it("uses in-memory backend when no redis url is configured", async () => {
    jest.resetModules();
    const { getCounterStore, closeCounterStore } = await load();

    const store = getCounterStore();
    expect(await store.get("ip:1.2.3.4")).toBeNull();

    await store.set("ip:1.2.3.4", { count: 2, windowStart: 100 }, 5000);
    expect(await store.get("ip:1.2.3.4")).toEqual({
      count: 2,
      windowStart: 100,
    });

    await store.delete("ip:1.2.3.4");
    expect(await store.get("ip:1.2.3.4")).toBeNull();

    await closeCounterStore(); // no-op for memory store, should not throw
  });

  it("uses Redis backend when REDIS_URL is set and delegates operations", async () => {
    process.env.REDIS_URL = "redis://localhost:6379";
    jest.resetModules();
    mockRedisInstance.get.mockResolvedValueOnce(
      JSON.stringify({ count: 5, windowStart: 123, blockedUntil: 999 }),
    );

    const { getCounterStore, closeCounterStore } = await load();
    const store = getCounterStore();

    const rec = await store.get("1.2.3.4");
    expect(mockRedisInstance.get).toHaveBeenCalledWith("bf:1.2.3.4");
    expect(rec).toEqual({ count: 5, windowStart: 123, blockedUntil: 999 });

    await store.set("1.2.3.4", { count: 1, windowStart: 1 }, 1234);
    expect(mockRedisInstance.set).toHaveBeenCalledWith(
      "bf:1.2.3.4",
      JSON.stringify({ count: 1, windowStart: 1 }),
      "PX",
      1234,
    );

    await store.delete("1.2.3.4");
    expect(mockRedisInstance.del).toHaveBeenCalledWith("bf:1.2.3.4");

    await closeCounterStore();
    expect(mockRedisInstance.quit).toHaveBeenCalled();
  });

  it("returns null when redis key is missing", async () => {
    process.env.BRUTE_FORCE_REDIS_URL = "redis://localhost:6379";
    jest.resetModules();
    mockRedisInstance.get.mockResolvedValueOnce(null);

    const { getCounterStore } = await load();
    const store = getCounterStore();
    await expect(store.get("missing")).resolves.toBeNull();
  });

  it("falls back to in-memory when redis emits error", async () => {
    process.env.REDIS_URL = "redis://localhost:6379";
    jest.resetModules();

    let errorHandler: ((err: Error) => void) | undefined;
    mockRedisInstance.on.mockImplementation(
      (event: string, cb: (arg: unknown) => void) => {
        if (event === "error") errorHandler = cb as (err: Error) => void;
        return mockRedisInstance;
      },
    );

    const { getCounterStore, logger } = await load();
    getCounterStore(); // initialize redis-backed store

    expect(errorHandler).toBeDefined();
    errorHandler!(new Error("redis down"));

    // after error the singleton is replaced with in-memory store
    const store = getCounterStore();
    await store.set("k", { count: 1, windowStart: 1 }, 1000);
    await expect(store.get("k")).resolves.toEqual({ count: 1, windowStart: 1 });
    expect(logger.warn).toHaveBeenCalled();
  });

  it("falls back to in-memory when Redis constructor throws", async () => {
    process.env.REDIS_URL = "redis://localhost:6379";
    jest.resetModules();

    // Make the mocked ioredis constructor throw for this import.
    const ioredisMod = await import("ioredis");
    (ioredisMod as unknown as jest.Mock).mockImplementationOnce(() => {
      throw new Error("ctor fail");
    });

    const { getCounterStore, logger } = await load();
    const store = getCounterStore();
    await store.set("x", { count: 9, windowStart: 2 }, 1000);
    expect(await store.get("x")).toEqual({ count: 9, windowStart: 2 });
    expect(logger.warn).toHaveBeenCalled();
  });

  it("closeCounterStore resets singleton and is safe when no store", async () => {
    jest.resetModules();
    const { closeCounterStore, getCounterStore } = await load();
    await expect(closeCounterStore()).resolves.toBeUndefined();

    // create memory store then close (no redis.quit)
    getCounterStore();
    await expect(closeCounterStore()).resolves.toBeUndefined();
  });

  it("closeCounterStore handles redis quit throwing by disconnecting", async () => {
    process.env.REDIS_URL = "redis://localhost:6379";
    jest.resetModules();
    mockRedisInstance.quit.mockRejectedValueOnce(new Error("quit failed"));

    const { getCounterStore, closeCounterStore } = await load();
    getCounterStore();
    await closeCounterStore();
    expect(mockRedisInstance.disconnect).toHaveBeenCalled();
  });

  it("reuses singleton store instance", async () => {
    jest.resetModules();
    const { getCounterStore } = await load();
    const a = getCounterStore();
    const b = getCounterStore();
    expect(a).toBe(b);
  });
});
