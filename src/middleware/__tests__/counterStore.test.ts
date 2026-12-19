import { InMemoryCounterStore } from "../counterStore";

describe("InMemoryCounterStore (#325)", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("returns null and removes expired entries", async () => {
    let now = 1_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => now);

    const store = new InMemoryCounterStore({ sweepIntervalMs: 0 });
    await store.set("ip-1", { count: 3, windowStart: now }, 5_000);

    expect(await store.get("ip-1")).toEqual({ count: 3, windowStart: now });

    now += 5_001;
    expect(await store.get("ip-1")).toBeNull();
    expect(store.size).toBe(0);

    store.close();
  });

  it("caps map size at maxEntries using LRU eviction", async () => {
    const maxEntries = 50;
    const store = new InMemoryCounterStore({
      maxEntries,
      sweepIntervalMs: 0,
    });

    for (let i = 0; i < maxEntries + 100; i++) {
      await store.set(`ip-${i}`, { count: 1, windowStart: 1000 }, 60_000);
    }

    expect(store.size).toBeLessThanOrEqual(maxEntries);
    store.close();
  });
});
