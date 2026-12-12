import * as StellarSdk from "@stellar/stellar-sdk";

import { parseFootprintEntries } from "./footprintParser";

/**
 * A footprint input for comparison
 */
export interface FootprintInput {
  readOnly: string[];
  readWrite: string[];
}

/**
 * A ledger key whose access mode changed between the two footprints.
 */
export interface FootprintDiffModifiedEntry {
  xdr: string;
  from: "readOnly" | "readWrite";
  to: "readOnly" | "readWrite";
}

/**
 * Result of comparing two footprints
 */
export interface FootprintDiffResult {
  /** Entries added in the 'after' footprint */
  added: {
    readOnly: string[];
    readWrite: string[];
  };
  /** Entries removed in the 'after' footprint (present in 'before' but not in 'after') */
  removed: {
    readOnly: string[];
    readWrite: string[];
  };
  /** Entries unchanged between before and after */
  unchanged: {
    readOnly: string[];
    readWrite: string[];
  };
  /**
   * Entries that moved between read-only and read-write access.
   * These keys also appear in `added`/`removed` (in their new/old access
   * lists respectively), so consumers of those fields are unaffected.
   */
  modified: FootprintDiffModifiedEntry[];
}

/**
 * Canonicalize a base64 ledger key so padding/whitespace variants of the
 * same key compare equal (e.g. `"QQ"` and `"QQ=="` both become `"QQ=="`).
 * Whitespace is stripped first. Strings that are not well-formed base64
 * (invalid characters, or an unpadded length of `1 mod 4`, which
 * `Buffer.from(..., "base64")` would silently truncate) are returned
 * whitespace-stripped but otherwise unchanged, so distinct opaque keys
 * are never collapsed into one another.
 */
function canonicalizeXdr(xdr: string): string {
  if (typeof xdr !== "string") return xdr;
  const compact = xdr.replace(/\s+/g, "");
  if (compact === "") return "";
  const unpadded = compact.replace(/=+$/, "");
  if (!/^[A-Za-z0-9+/_-]*$/.test(unpadded) || unpadded.length % 4 === 1) {
    return compact;
  }
  return Buffer.from(compact, "base64").toString("base64");
}

/** Canonicalize every key and drop duplicates, keeping first-seen order. */
function canonicalizeAndDedupe(keys: string[] | undefined): string[] {
  if (!Array.isArray(keys)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const key of keys) {
    const canonical = canonicalizeXdr(key);
    if (!seen.has(canonical)) {
      seen.add(canonical);
      result.push(canonical);
    }
  }
  return result;
}

/**
 * Compare two footprint objects and return added, removed, unchanged, and
 * access-mode-modified ledger keys. Keys are canonicalized (base64 padding
 * and whitespace normalized) and deduplicated before comparison, so
 * `added`/`removed`/`unchanged` contain each canonical key at most once.
 * `modified` additionally surfaces read-only ↔ read-write transitions;
 * those keys remain in `added`/`removed` as before for compatibility.
 * @param before - The before footprint (XDR strings)
 * @param after - The after footprint (XDR strings)
 * @returns Object containing added, removed, unchanged, and modified XDR strings
 */
export function footprintDiff(
  before: FootprintInput,
  after: FootprintInput,
): FootprintDiffResult {
  const beforeReadOnly = canonicalizeAndDedupe(before?.readOnly);
  const beforeReadWrite = canonicalizeAndDedupe(before?.readWrite);
  const afterReadOnly = canonicalizeAndDedupe(after?.readOnly);
  const afterReadWrite = canonicalizeAndDedupe(after?.readWrite);

  const beforeReadOnlySet = new Set(beforeReadOnly);
  const beforeReadWriteSet = new Set(beforeReadWrite);
  const afterReadOnlySet = new Set(afterReadOnly);
  const afterReadWriteSet = new Set(afterReadWrite);

  // Added entries (in after but not in before, in the same access list)
  const addedReadOnly = afterReadOnly.filter(
    (xdr) => !beforeReadOnlySet.has(xdr),
  );
  const addedReadWrite = afterReadWrite.filter(
    (xdr) => !beforeReadWriteSet.has(xdr),
  );

  // Removed entries (in before but not in after, in the same access list)
  const removedReadOnly = beforeReadOnly.filter(
    (xdr) => !afterReadOnlySet.has(xdr),
  );
  const removedReadWrite = beforeReadWrite.filter(
    (xdr) => !afterReadWriteSet.has(xdr),
  );

  // Unchanged entries (present in both, in the same access list)
  const unchangedReadOnly = beforeReadOnly.filter((xdr) =>
    afterReadOnlySet.has(xdr),
  );
  const unchangedReadWrite = beforeReadWrite.filter((xdr) =>
    afterReadWriteSet.has(xdr),
  );

  // Access-mode transitions: removed from one list and added to the other.
  // Read-write upgrades (readOnly -> readWrite) are listed first, each group
  // in the order the keys appear in the 'after' footprint.
  const removedReadOnlySet = new Set(removedReadOnly);
  const removedReadWriteSet = new Set(removedReadWrite);
  const modified: FootprintDiffModifiedEntry[] = [
    ...addedReadWrite
      .filter((xdr) => removedReadOnlySet.has(xdr))
      .map((xdr) => ({
        xdr,
        from: "readOnly" as const,
        to: "readWrite" as const,
      })),
    ...addedReadOnly
      .filter((xdr) => removedReadWriteSet.has(xdr))
      .map((xdr) => ({
        xdr,
        from: "readWrite" as const,
        to: "readOnly" as const,
      })),
  ];

  return {
    added: { readOnly: addedReadOnly, readWrite: addedReadWrite },
    removed: { readOnly: removedReadOnly, readWrite: removedReadWrite },
    unchanged: { readOnly: unchangedReadOnly, readWrite: unchangedReadWrite },
    modified,
  };
}
/** Render access changes as modifications without altering the JSON diff. */
export function formatDiffAsMarkdown(diff: FootprintDiffResult): string {
  const rows: string[] = [];
  const modifiedRows: string[] = [];
  const sorted = (keys: string[]): string[] =>
    canonicalizeAndDedupe(keys).sort((a, b) =>
      Buffer.compare(Buffer.from(a, "base64"), Buffer.from(b, "base64")),
    );
  const row = (change: string, key: string, mode: string): string => {
    const entry = parseFootprintEntries([key])[0];
    const id =
      entry.type === "ContractData" && entry.contractId
        ? StellarSdk.StrKey.encodeContract(Buffer.from(entry.contractId, "hex"))
        : (entry.accountId ?? entry.contractId ?? "—");
    return `| ${change} | ${entry.type} | ${id} | ${mode} |`;
  };

  // Work on canonical copies so the caller's diff is never mutated.
  const added = {
    readOnly: new Set(canonicalizeAndDedupe(diff.added?.readOnly)),
    readWrite: new Set(canonicalizeAndDedupe(diff.added?.readWrite)),
  };
  const removed = {
    readOnly: new Set(canonicalizeAndDedupe(diff.removed?.readOnly)),
    readWrite: new Set(canonicalizeAndDedupe(diff.removed?.readWrite)),
  };

  // Prefer the explicit `modified` list; fall back to inferring transitions
  // from added/removed for diff objects built before `modified` existed.
  let modified: FootprintDiffModifiedEntry[];
  if (Array.isArray(diff.modified)) {
    const seen = new Set<string>();
    modified = [];
    for (const entry of diff.modified) {
      if (
        !entry ||
        typeof entry.xdr !== "string" ||
        (entry.from !== "readOnly" && entry.from !== "readWrite") ||
        (entry.to !== "readOnly" && entry.to !== "readWrite") ||
        entry.from === entry.to
      ) {
        continue;
      }
      const xdr = canonicalizeXdr(entry.xdr);
      const dedupeKey = `${entry.from}->${entry.to}:${xdr}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      modified.push({ xdr, from: entry.from, to: entry.to });
    }
  } else {
    modified = [
      ...[...added.readOnly]
        .filter((xdr) => removed.readWrite.has(xdr))
        .map((xdr) => ({
          xdr,
          from: "readWrite" as const,
          to: "readOnly" as const,
        })),
      ...[...added.readWrite]
        .filter((xdr) => removed.readOnly.has(xdr))
        .map((xdr) => ({
          xdr,
          from: "readOnly" as const,
          to: "readWrite" as const,
        })),
    ];
  }

  // Modified keys render once, as a transition, not as a +/- pair.
  for (const entry of modified) {
    added[entry.to].delete(entry.xdr);
    removed[entry.from].delete(entry.xdr);
  }

  for (const [mode, label] of [
    ["readOnly", "RO"],
    ["readWrite", "RW"],
  ] as const) {
    for (const key of sorted([...added[mode]])) rows.push(row("+", key, label));
  }
  for (const [mode, label] of [
    ["readOnly", "RO"],
    ["readWrite", "RW"],
  ] as const) {
    for (const key of sorted([...removed[mode]]))
      rows.push(row("-", key, label));
  }
  // Keep the historical row order: RW -> RO transitions before RO -> RW.
  for (const [from, to, label] of [
    ["readWrite", "readOnly", "RW → RO"],
    ["readOnly", "readWrite", "RO → RW"],
  ] as const) {
    for (const key of sorted(
      modified
        .filter((entry) => entry.from === from && entry.to === to)
        .map((entry) => entry.xdr),
    )) {
      modifiedRows.push(row("modified", key, label));
    }
  }
  rows.push(...modifiedRows);
  return [
    "| Change Type | Entry Type | Contract ID / Account | Access Mode |",
    "| --- | --- | --- | --- |",
    ...rows,
    ...(rows.length === 0 ? ["", "No footprint changes."] : []),
    "",
  ].join("\n");
}
