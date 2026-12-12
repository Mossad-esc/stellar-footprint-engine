jest.mock("../../middleware/metrics", () => ({
  __esModule: true,
  default: {
    recordSingleflightCoalesced: jest.fn(),
    recordSingleflightPending: jest.fn(),
  },
}));

import metrics from "../../middleware/metrics";
import { Singleflight } from "../singleflight";

describe("Singleflight", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("executes the function and returns its result", async () => {
    const sf = new Singleflight();
    const fn = jest.fn().mockResolvedValue("ok");

    await expect(sf.do("k", fn)).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
    expect(sf.getPendingCount()).toBe(0);
    expect(sf.hasPending("k")).toBe(false);
  });

  it("coalesces concurrent calls for the same key", async () => {
    const sf = new Singleflight();
    let resolve!: (v: string) => void;
    const fn = jest.fn(
      () =>
        new Promise<string>((r) => {
          resolve = r;
        }),
    );

    const p1 = sf.do("same", fn);
    const p2 = sf.do("same", fn);
    const p3 = sf.do("same", fn);

    expect(sf.hasPending("same")).toBe(true);
    expect(sf.getPendingCount()).toBe(1);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(metrics.recordSingleflightCoalesced).toHaveBeenCalledTimes(2);
    expect(metrics.recordSingleflightPending).toHaveBeenCalled();

    resolve("shared");
    await expect(Promise.all([p1, p2, p3])).resolves.toEqual([
      "shared",
      "shared",
      "shared",
    ]);
    expect(sf.getPendingCount()).toBe(0);
    expect(sf.hasPending("same")).toBe(false);
  });

  it("does not coalesce calls for different keys", async () => {
    const sf = new Singleflight();
    const fnA = jest.fn().mockResolvedValue("A");
    const fnB = jest.fn().mockResolvedValue("B");

    const [a, b] = await Promise.all([sf.do("a", fnA), sf.do("b", fnB)]);
    expect(a).toBe("A");
    expect(b).toBe("B");
    expect(fnA).toHaveBeenCalledTimes(1);
    expect(fnB).toHaveBeenCalledTimes(1);
  });

  it("clears pending state after rejection and propagates error", async () => {
    const sf = new Singleflight();
    const err = new Error("boom");
    const fn = jest.fn().mockRejectedValue(err);

    await expect(sf.do("k", fn)).rejects.toThrow("boom");
    expect(sf.getPendingCount()).toBe(0);
    expect(sf.hasPending("k")).toBe(false);
  });

  it("propagates rejection to all coalesced callers", async () => {
    const sf = new Singleflight();
    let reject!: (e: Error) => void;
    const fn = jest.fn(
      () =>
        new Promise<string>((_, rej) => {
          reject = rej;
        }),
    );

    const p1 = sf.do("k", fn);
    const p2 = sf.do("k", fn);

    reject(new Error("fail"));
    await expect(p1).rejects.toThrow("fail");
    await expect(p2).rejects.toThrow("fail");
    expect(sf.getPendingCount()).toBe(0);
  });

  it("allows a new execution after previous settles", async () => {
    const sf = new Singleflight();
    const fn = jest
      .fn()
      .mockResolvedValueOnce("first")
      .mockResolvedValueOnce("second");

    await expect(sf.do("k", fn)).resolves.toBe("first");
    await expect(sf.do("k", fn)).resolves.toBe("second");
    expect(fn).toHaveBeenCalledTimes(2);
  });
});
