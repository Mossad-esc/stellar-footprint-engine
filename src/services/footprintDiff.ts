import * as StellarSdk from "@stellar/stellar-sdk";

import {
  type FootprintDiffResult,
  type FootprintInput,
} from "../types";
import { parseFootprintEntries } from "./footprintParser";

export type { FootprintDiffResult, FootprintInput } from "../types";
/**
 * A footprint input for comparison
 */
export interface FootprintInput {
  readOnly: string[];
  readWrite: string[];
}

/** Canonical base64: decode then re-encode to normalise padding variants. */
function canonicalBase64(xdr: string): string {
  try {
    return Buffer.from(xdr, "base64").toString("base64");
  } catch {
    return xdr;
  }
}

/** Deduplicate an array by canonical base64 key while preserving order. */
function deduplicateKeys(keys: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const key of keys) {
    const canon = canonicalBase64(key);
    if (!seen.has(canon)) {
      seen.add(canon);
      result.push(key);
    }
  }
  return result;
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
   * Keys that moved between readOnly and readWrite (RO↔RW transitions).
   * Keeping added/removed/unchanged backward-compatible; this field captures
   * access-mode upgrades/downgrades as structured JSON.
   */
  modified: Array<{
    xdr: string;
    from: "readOnly" | "readWrite";
    to: "readOnly" | "readWrite";
  }>;
}

/**
 * Compare two footprint objects and return added, removed, unchanged and
 * modified ledger keys.  Inputs are canonicalised (base64 padding normalised)
 * and deduplicated before diffing so that equivalent keys always compare equal.
 *
 * @param before - The before footprint (XDR strings)
 * @param after - The after footprint (XDR strings)
 * @returns Object containing added, removed, unchanged and modified XDR strings
 */
export function footprintDiff(
  before: FootprintInput,
  after: FootprintInput,
): FootprintDiffResult {
  // Deduplicate inputs first so duplicates never appear in output arrays.
  const beforeReadOnly = deduplicateKeys(before.readOnly ?? []);
  const beforeReadWrite = deduplicateKeys(before.readWrite ?? []);
  const afterReadOnly = deduplicateKeys(after.readOnly ?? []);
  const afterReadWrite = deduplicateKeys(after.readWrite ?? []);

  // Canonical-key lookup sets for membership tests.
  const beforeROCanon = new Map(
    beforeReadOnly.map((k) => [canonicalBase64(k), k]),
  );
  const beforeRWCanon = new Map(
    beforeReadWrite.map((k) => [canonicalBase64(k), k]),
  );
  const afterROCanon = new Map(
    afterReadOnly.map((k) => [canonicalBase64(k), k]),
  );
  const afterRWCanon = new Map(
    afterReadWrite.map((k) => [canonicalBase64(k), k]),
  );

  // Detect RO→RW and RW→RO transitions.
  const modified: FootprintDiffResult["modified"] = [];
  const modifiedROtoRW = new Set<string>(); // canonical keys
  const modifiedRWtoRO = new Set<string>(); // canonical keys

  for (const [canon, key] of afterRWCanon) {
    if (!beforeRWCanon.has(canon) && beforeROCanon.has(canon)) {
      modified.push({ xdr: key, from: "readOnly", to: "readWrite" });
      modifiedROtoRW.add(canon);
    }
  }
  for (const [canon, key] of afterROCanon) {
    if (!beforeROCanon.has(canon) && beforeRWCanon.has(canon)) {
      modified.push({ xdr: key, from: "readWrite", to: "readOnly" });
      modifiedRWtoRO.add(canon);
    }
  }

  // Added entries (in after but not in before, excluding transitions).
  const addedReadOnly = afterReadOnly.filter((k) => {
    const canon = canonicalBase64(k);
    return !beforeROCanon.has(canon) && !modifiedRWtoRO.has(canon);
  });
  const addedReadWrite = afterReadWrite.filter((k) => {
    const canon = canonicalBase64(k);
    return !beforeRWCanon.has(canon) && !modifiedROtoRW.has(canon);
  });

  // Removed entries (in before but not in after, excluding transitions).
  const removedReadOnly = beforeReadOnly.filter((k) => {
    const canon = canonicalBase64(k);
    return !afterROCanon.has(canon) && !modifiedROtoRW.has(canon);
  });
  const removedReadWrite = beforeReadWrite.filter((k) => {
    const canon = canonicalBase64(k);
    return !afterRWCanon.has(canon) && !modifiedRWtoRO.has(canon);
  });

  // Unchanged entries (present in both with the same access mode).
  const unchangedReadOnly = beforeReadOnly.filter((k) =>
    afterROCanon.has(canonicalBase64(k)),
  );
  const unchangedReadWrite = beforeReadWrite.filter((k) =>
    afterRWCanon.has(canonicalBase64(k)),
  );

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

  // Use the structured modified field when present (populated by footprintDiff);
  // fall back to the legacy removed-set scan for callers passing a plain object.
  const hasStructuredModified =
    Array.isArray(diff.modified) && diff.modified.length > 0;

  const removed = {
    readOnly: new Set(diff.removed.readOnly),
    readWrite: new Set(diff.removed.readWrite),
  };
  const sorted = (keys: string[]): string[] =>
    [...new Set(keys)].sort((a, b) =>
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

  if (hasStructuredModified) {
    // Render structured modified entries, then additions and removals.
    for (const mod of diff.modified) {
      const label =
        mod.from === "readOnly" && mod.to === "readWrite"
          ? "RO → RW"
          : "RW → RO";
      modifiedRows.push(row("modified", mod.xdr, label));
      // Remove from the sets so they don't appear as plain added/removed.
      if (mod.from === "readOnly") removed.readOnly.delete(mod.xdr);
      if (mod.from === "readWrite") removed.readWrite.delete(mod.xdr);
    }
    // Additions excluding items already in modified.
    const modifiedXdrSet = new Set(diff.modified.map((m) => m.xdr));
    for (const [mode, label] of [
      ["readOnly", "RO"],
      ["readWrite", "RW"],
    ] as const) {
      for (const key of sorted(diff.added[mode])) {
        if (!modifiedXdrSet.has(key)) rows.push(row("+", key, label));
      }
    }
  } else {
    // Legacy path: derive transitions from the removed set (preserves
    // behaviour for callers that build FootprintDiffResult manually).
    for (const [mode, other, label, previous] of [
      ["readOnly", "readWrite", "RO", "RW"],
      ["readWrite", "readOnly", "RW", "RO"],
    ] as const) {
      for (const key of sorted(diff.added[mode])) {
        if (removed[other].delete(key))
          modifiedRows.push(row("modified", key, `${previous} → ${label}`));
        else rows.push(row("+", key, label));
      }
    }
  }

  for (const [mode, label] of [
    ["readOnly", "RO"],
    ["readWrite", "RW"],
  ] as const) {
    for (const key of sorted([...removed[mode]]))
      rows.push(row("-", key, label));
  }
  rows.push(...modifiedRows);
  return [
    "| Change Type | Entry Type | Contract ID / Account | Access Mode |",
    "| --- | --- | --- | --- |",
    ...rows,
    ...(rows.length === 0 && modifiedRows.length === 0
      ? ["", "No footprint changes."]
      : []),
    "",
  ].join("\n");
}
