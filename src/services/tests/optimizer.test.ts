import { type FootprintEntry, LedgerKeyType } from "../footprintParser";
import { optimizeFootprint } from "../optimizer";

const entry = (xdr: string): FootprintEntry => ({
  xdr,
  type: LedgerKeyType.CONTRACT_DATA,
});

// Use realistic-looking base64 strings so the canonical comparison is exercised.
const A = entry("AAAAAAAAAAA=");
const B = entry("AAAAAAAAAAB=");
const C = entry("AAAAAAAAAAC=");

// Same payload as B but with slightly different (but equivalent) padding
const B_EQUIV = entry("AAAAAAAAAAB");

describe("optimizeFootprint", () => {
  it("removes readOnly entries that are also in readWrite", () => {
    const result = optimizeFootprint([A, B], [B, C]);
    expect(result.readOnly).toEqual([A]);
    expect(result.readWrite).toEqual([B, C]);
    expect(result.stats).toMatchObject({
      originalReadOnlyCount: 2,
      optimizedReadOnlyCount: 1,
      removedCount: 1,
    });
  });

  it("sets optimized: true when entries are removed", () => {
    const result = optimizeFootprint([A, B], [B]);
    expect(result.optimized).toBe(true);
    expect(result.stats).toMatchObject({
      originalReadOnlyCount: 2,
      optimizedReadOnlyCount: 1,
      removedCount: 1,
    });
  });

  it("sets optimized: false when no entries are removed", () => {
    const result = optimizeFootprint([A], [B]);
    expect(result.optimized).toBe(false);
    expect(result.readOnly).toEqual([A]);
    expect(result.readWrite).toEqual([B]);
    expect(result.stats).toMatchObject({
      originalReadOnlyCount: 1,
      optimizedReadOnlyCount: 1,
      removedCount: 0,
    });
  });

  it("returns empty outputs for empty inputs", () => {
    const result = optimizeFootprint([], []);
    expect(result.readOnly).toEqual([]);
    expect(result.readWrite).toEqual([]);
    expect(result.optimized).toBe(false);
    expect(result.stats).toMatchObject({
      originalReadOnlyCount: 0,
      optimizedReadOnlyCount: 0,
      removedCount: 0,
    });
  });

  it("preserves rawFootprint with original entries", () => {
    const result = optimizeFootprint([A, B], [B]);
    expect(result.rawFootprint.readOnly).toEqual([A, B]);
    expect(result.rawFootprint.readWrite).toEqual([B]);
  });

  it("removes multiple overlapping entries while retaining distinct ones", () => {
    const result = optimizeFootprint([A, B, C], [A, C]);
    expect(result.readOnly).toEqual([B]);
    expect(result.readWrite).toEqual([A, C]);
    expect(result.optimized).toBe(true);
    expect(result.stats).toMatchObject({
      originalReadOnlyCount: 3,
      optimizedReadOnlyCount: 1,
      removedCount: 2,
    });
  });
});

describe("optimizeFootprint deduplication and exact byte savings (#267)", () => {
  it("removes duplicate keys within readOnly", () => {
    const result = optimizeFootprint([A, A, B], []);
    expect(result.readOnly).toEqual([A, B]);
    expect(result.readWrite).toEqual([]);
    expect(result.optimized).toBe(true);
    expect(result.stats.originalReadOnlyCount).toBe(3);
    expect(result.stats.optimizedReadOnlyCount).toBe(2);
  });

  it("removes duplicate keys within readWrite", () => {
    const result = optimizeFootprint([], [B, B, C]);
    expect(result.readOnly).toEqual([]);
    expect(result.readWrite).toEqual([B, C]);
    expect(result.optimized).toBe(true);
  });

  it("removes duplicates in both arrays simultaneously", () => {
    const result = optimizeFootprint([A, A, B], [B, B, C]);
    // readOnly: [A, A, B] deduped → [A, B]; then B removed (in RW) → [A]
    // readWrite: [B, B, C] deduped → [B, C]
    expect(result.readOnly).toEqual([A]);
    expect(result.readWrite).toEqual([B, C]);
    expect(result.optimized).toBe(true);
  });

  it("computes exact decoded byte savings instead of hardcoded 100", () => {
    // Prune A from readOnly (it is in readWrite); savings = actual byte length.
    const result = optimizeFootprint([A, B], [A, C]);
    const expectedSavings = Buffer.from(A.xdr, "base64").length;
    expect(result.stats.estimatedByteFeeSavings).toBe(expectedSavings);
    expect(result.stats.estimatedByteFeeSavings).not.toBe(100);
  });

  it("treats padding-equivalent variants as duplicates", () => {
    // B_EQUIV has the same decoded bytes as B but different base64 padding.
    const result = optimizeFootprint([B, B_EQUIV], []);
    // Both map to the same canonical key; only one should remain.
    expect(result.readOnly).toHaveLength(1);
  });
});
