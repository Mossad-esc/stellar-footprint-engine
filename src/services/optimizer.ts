import type { FootprintEntry } from "./footprintParser";
import { type OptimizationStats } from "../types";

export type { OptimizationStats } from "../types";
import { logger } from "../utils/logger";

/**
 * Result of footprint optimization
 */
export interface FootprintStats {
  originalReadOnlyCount: number;
  optimizedReadOnlyCount: number;
  removedCount: number;
  /** Number of readOnly keys pruned because they were covered by readWrite. */
  prunedCount: number;
  /**
   * Exact decoded byte savings: sum of Buffer.from(entry, "base64").length for
   * every removed entry.  Previously this used a hardcoded constant of 100 per
   * entry which conflated stroops with bytes; this value is now accurate.
   */
  estimatedByteFeeSavings: number;
}

export interface OptimizationResult {
  readOnly: FootprintEntry[];
  readWrite: FootprintEntry[];
  optimized: boolean;
  rawFootprint: {
    readOnly: FootprintEntry[];
    readWrite: FootprintEntry[];
  };
  stats: OptimizationStats;
  stats: FootprintStats;
}

/**
 * Canonicalise a footprint entry key to a stable base64 string for set
 * membership checks.  The `.xdr` field already stores the raw base64 that
 * came off the wire, so we normalise padding and use that directly rather
 * than introducing a lossy hash.
 */
function toCanonicalBase64(xdr: string): string {
  // Strip any trailing whitespace then re-pad to a multiple of 4 so that
  // two strings representing the same bytes compare equal.
  const stripped = xdr.trim().replace(/=+$/, "");
  const padded = stripped + "=".repeat((4 - (stripped.length % 4)) % 4);
  return padded;
}

/**
 * Deduplicate an array of FootprintEntry by canonical base64 key, preserving
 * the first occurrence.  Duplicate keys within a Stellar LedgerFootprint are
 * protocol-invalid and must be removed.
 */
function deduplicateEntries(entries: FootprintEntry[]): FootprintEntry[] {
  const seen = new Set<string>();
  const result: FootprintEntry[] = [];
  for (const entry of entries) {
    const canon = toCanonicalBase64(entry.xdr);
    if (!seen.has(canon)) {
      seen.add(canon);
      result.push(entry);
    }
  }
  return result;
}

/**
 * Optimize footprint by:
 *  1. Deduplicating intra-array duplicate keys (protocol-invalid; both readOnly
 *     and readWrite are deduplicated independently).
 *  2. Removing read-only entries that are already in read-write (readWrite
 *     implies read access).
 *
 * estimatedByteFeeSavings is computed as the exact decoded byte size
 * (Buffer.from(entry.xdr, "base64").length) of all removed entries.
 *
 * @param readOnly  - Array of read-only footprint entries
 * @param readWrite - Array of read-write footprint entries
 * @returns Optimized footprint with redundant entries removed and full stats
 */
export function optimizeFootprint(
  readOnly: FootprintEntry[],
  readWrite: FootprintEntry[],
): OptimizationResult {
  // Step 1: deduplicate within each array.
  const dedupedReadWrite = deduplicateEntries(readWrite);
  const dedupedReadOnly = deduplicateEntries(readOnly);

  // Step 2: build canonical key set from (deduplicated) readWrite.
  const readWriteKeys = new Set(
    dedupedReadWrite.map((e) => toCanonicalBase64(e.xdr)),
  );

  // Step 3: filter readOnly entries covered by readWrite.
  const optimizedReadOnly = dedupedReadOnly.filter(
    (entry) => !readWriteKeys.has(toCanonicalBase64(entry.xdr)),
  );

  // Collect all removed entries (intra-array duplicates + RO∩RW).
  const removedEntries: FootprintEntry[] = [];

  // Intra-array duplicates from readOnly (originals minus deduped).
  const originalROKeys = new Set<string>();
  for (const entry of readOnly) {
    const canon = toCanonicalBase64(entry.xdr);
    if (originalROKeys.has(canon)) {
      removedEntries.push(entry);
    } else {
      originalROKeys.add(canon);
    }
  }

  // Intra-array duplicates from readWrite.
  const originalRWKeys = new Set<string>();
  for (const entry of readWrite) {
    const canon = toCanonicalBase64(entry.xdr);
    if (originalRWKeys.has(canon)) {
      removedEntries.push(entry);
    } else {
      originalRWKeys.add(canon);
    }
  }

  // readOnly entries pruned because they appear in readWrite.
  const prunedCount = dedupedReadOnly.length - optimizedReadOnly.length;
  for (const entry of dedupedReadOnly) {
    if (readWriteKeys.has(toCanonicalBase64(entry.xdr))) {
      removedEntries.push(entry);
    }
  }

  const removedCount = readOnly.length - optimizedReadOnly.length;
  const optimized =
    removedCount > 0 || dedupedReadWrite.length < readWrite.length;

  // Exact decoded byte savings: sum of actual XDR byte lengths.
  const estimatedByteFeeSavings = removedEntries.reduce(
    (sum, entry) => sum + Buffer.from(entry.xdr, "base64").length,
    0,
  );

  const stats: FootprintStats = {
    originalReadOnlyCount: readOnly.length,
    optimizedReadOnlyCount: optimizedReadOnly.length,
    removedCount,
    prunedCount,
    estimatedByteFeeSavings,
  };

  if (optimized) {
    logger.info(
      {
        originalReadOnlyCount: stats.originalReadOnlyCount,
        optimizedReadOnlyCount: stats.optimizedReadOnlyCount,
        prunedCount: stats.prunedCount,
        estimatedByteFeeSavings: stats.estimatedByteFeeSavings,
      },
      "footprint optimizer: pruned redundant readOnly keys covered by readWrite",
    );
  }

  return {
    readOnly: optimizedReadOnly,
    readWrite: dedupedReadWrite,
    optimized,
    rawFootprint: {
      readOnly,
      readWrite,
    },
    stats,
  };
}
