import { logger } from "../utils/logger";
import type { FootprintEntry } from "./footprintParser";

/**
 * Result of footprint optimization
 */
export interface FootprintStats {
  originalReadOnlyCount: number;
  optimizedReadOnlyCount: number;
  /** Total number of entries removed from both readOnly and readWrite. */
  removedCount: number;
  /**
   * Number of readOnly entries pruned, either because they duplicated an
   * earlier readOnly key or because they were covered by readWrite.
   */
  prunedCount: number;
  /** Byte-fee savings from removed entries, using their decoded XDR sizes. */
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
 * Decoded byte length of an entry's XDR payload.
 */
function decodedByteLength(entry: FootprintEntry): number {
  return Buffer.from(entry.xdr, "base64").length;
}

/**
 * Optimize footprint by removing duplicate keys and read-only entries that
 * are already in read-write.  Entries in readWrite imply read access, so
 * redundant readOnly entries can be removed without any data loss.
 * Duplicate keys are protocol-invalid in a Stellar `LedgerFootprint`, so
 * both arrays are deduplicated by canonical base64 key.
 *
 * @param readOnly  - Array of read-only footprint entries
 * @param readWrite - Array of read-write footprint entries
 * @returns Optimized footprint with redundant entries removed and full stats
 */
export function optimizeFootprint(
  readOnly: FootprintEntry[],
  readWrite: FootprintEntry[],
): OptimizationResult {
  // Deduplicate readWrite by canonical base64 key, keeping first occurrences.
  const readWriteKeys = new Set<string>();
  const optimizedReadWrite: FootprintEntry[] = [];
  const removedReadWrite: FootprintEntry[] = [];

  for (const entry of readWrite) {
    const key = toCanonicalBase64(entry.xdr);
    if (readWriteKeys.has(key)) {
      removedReadWrite.push(entry);
      continue;
    }
    readWriteKeys.add(key);
    optimizedReadWrite.push(entry);
  }

  // Deduplicate readOnly and drop entries whose key is covered by readWrite.
  const readOnlyKeys = new Set<string>();
  const optimizedReadOnly: FootprintEntry[] = [];
  const removedReadOnly: FootprintEntry[] = [];

  for (const entry of readOnly) {
    const key = toCanonicalBase64(entry.xdr);
    if (readOnlyKeys.has(key) || readWriteKeys.has(key)) {
      removedReadOnly.push(entry);
      continue;
    }
    readOnlyKeys.add(key);
    optimizedReadOnly.push(entry);
  }

  const removedEntries = [...removedReadOnly, ...removedReadWrite];
  const prunedCount = removedReadOnly.length;
  const removedCount = removedEntries.length;
  const optimized = removedCount > 0;

  // Exact byte savings: sum the decoded XDR size of every removed entry.
  const estimatedByteFeeSavings = removedEntries.reduce(
    (total, entry) => total + decodedByteLength(entry),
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
      "footprint optimizer: pruned duplicate and redundant footprint keys",
    );
  }

  return {
    readOnly: optimizedReadOnly,
    readWrite: optimizedReadWrite,
    optimized,
    rawFootprint: {
      readOnly,
      readWrite,
    },
    stats,
  };
}
