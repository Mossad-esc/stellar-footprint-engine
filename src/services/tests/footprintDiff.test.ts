import * as StellarSdk from "@stellar/stellar-sdk";

import {
  contractDataKey,
  sacFootprint,
  TEST_ACCOUNT,
} from "../../tests/fixtures/footprints";
import {
  footprintDiff,
  formatDiffAsMarkdown,
  type FootprintInput,
} from "../footprintDiff";

describe("footprintDiff", () => {
  const xdrA = "AAAA1";
  const xdrB = "AAAA2";
  const xdrC = "AAAA3";
  const b64xdrA = "BBBB1";
  const b64xdrB = "BBBB2";

  it("returns added entries correctly", () => {
    const before: FootprintInput = { readOnly: [xdrA], readWrite: [] };
    const after: FootprintInput = { readOnly: [xdrA, xdrB], readWrite: [] };

    const result = footprintDiff(before, after);

    expect(result.added.readOnly).toEqual([xdrB]);
    expect(result.added.readWrite).toEqual([]);
    expect(result.removed.readOnly).toEqual([]);
    expect(result.removed.readWrite).toEqual([]);
    expect(result.unchanged.readOnly).toEqual([xdrA]);
  });

  it("returns removed entries correctly", () => {
    const before: FootprintInput = { readOnly: [xdrA, xdrB], readWrite: [] };
    const after: FootprintInput = { readOnly: [xdrA], readWrite: [] };

    const result = footprintDiff(before, after);

    expect(result.added.readOnly).toEqual([]);
    expect(result.removed.readOnly).toEqual([xdrB]);
    expect(result.unchanged.readOnly).toEqual([xdrA]);
  });

  it("returns unchanged entries correctly", () => {
    const before: FootprintInput = {
      readOnly: [xdrA, xdrB],
      readWrite: [b64xdrA],
    };
    const after: FootprintInput = {
      readOnly: [xdrA, xdrB, xdrC],
      readWrite: [b64xdrA, b64xdrB],
    };

    const result = footprintDiff(before, after);

    expect(result.added.readOnly).toEqual([xdrC]);
    expect(result.added.readWrite).toEqual([b64xdrB]);
    expect(result.removed.readOnly).toEqual([]);
    expect(result.removed.readWrite).toEqual([]);
    expect(result.unchanged.readOnly).toEqual([xdrA, xdrB]);
    expect(result.unchanged.readWrite).toEqual([b64xdrA]);
  });

  it("handles undefined footprints as empty arrays", () => {
    const result = footprintDiff({} as FootprintInput, {} as FootprintInput);

    expect(result.added.readOnly).toEqual([]);
    expect(result.added.readWrite).toEqual([]);
    expect(result.removed.readOnly).toEqual([]);
    expect(result.removed.readWrite).toEqual([]);
    expect(result.unchanged.readOnly).toEqual([]);
    expect(result.unchanged.readWrite).toEqual([]);
  });

  it("handles completely equal footprints", () => {
    const footprint: FootprintInput = {
      readOnly: [xdrA, xdrB],
      readWrite: [b64xdrA],
    };

    const result = footprintDiff(footprint, footprint);

    expect(result.added.readOnly).toEqual([]);
    expect(result.added.readWrite).toEqual([]);
    expect(result.removed.readOnly).toEqual([]);
    expect(result.removed.readWrite).toEqual([]);
    expect(result.unchanged.readOnly).toEqual([xdrA, xdrB]);
    expect(result.unchanged.readWrite).toEqual([b64xdrA]);
  });

  it("handles complete replacement of entries", () => {
    const before: FootprintInput = { readOnly: [xdrA], readWrite: [] };
    const after: FootprintInput = { readOnly: [xdrB, xdrC], readWrite: [] };

    const result = footprintDiff(before, after);

    expect(result.added.readOnly).toEqual([xdrB, xdrC]);
    expect(result.removed.readOnly).toEqual([xdrA]);
    expect(result.unchanged.readOnly).toEqual([]);
    expect(result.modified).toEqual([]);
  });

  it("canonicalizes unpadded and whitespace-padded keys and deduplicates inputs", () => {
    // "AQ==" is Buffer.from([1]).toString("base64"); "BAU=" is [4, 5].
    const before: FootprintInput = {
      readOnly: ["AQ", "AQ==", "  AQ==  ", "BAU=", "BAU"],
      readWrite: [],
    };
    const after: FootprintInput = {
      readOnly: ["AQ==", "BAU"],
      readWrite: [],
    };

    const result = footprintDiff(before, after);

    expect(result.added).toEqual({ readOnly: [], readWrite: [] });
    expect(result.removed).toEqual({ readOnly: [], readWrite: [] });
    expect(result.unchanged.readOnly).toEqual(["AQ==", "BAU="]);
    expect(result.modified).toEqual([]);
  });

  it("treats a real XDR key and its unpadded form as the same key", () => {
    const canonical = contractDataKey(3).toXDR("base64");
    const unpadded = canonical.replace(/=+$/, "");

    const result = footprintDiff(
      { readOnly: [unpadded], readWrite: [] },
      { readOnly: [` ${canonical}\n`, canonical], readWrite: [] },
    );

    expect(result.added.readOnly).toEqual([]);
    expect(result.removed.readOnly).toEqual([]);
    expect(result.unchanged.readOnly).toEqual([canonical]);
    expect(result.modified).toEqual([]);
  });

  it("deduplicates duplicate added keys in the output", () => {
    const result = footprintDiff(
      { readOnly: [], readWrite: [] },
      { readOnly: ["AQ", "AQ==", "AQ=="], readWrite: ["BAU", "BAU="] },
    );

    expect(result.added.readOnly).toEqual(["AQ=="]);
    expect(result.added.readWrite).toEqual(["BAU="]);
  });

  it("reports a readOnly to readWrite upgrade in modified", () => {
    const canonical = contractDataKey(4).toXDR("base64");
    const unpadded = canonical.replace(/=+$/, "");

    const result = footprintDiff(
      { readOnly: [unpadded], readWrite: [] },
      { readOnly: [], readWrite: [canonical, unpadded] },
    );

    expect(result.modified).toEqual([
      { xdr: canonical, from: "readOnly", to: "readWrite" },
    ]);
    // added/removed stay backward-compatible: the key is still listed there.
    expect(result.added.readWrite).toEqual([canonical]);
    expect(result.removed.readOnly).toEqual([canonical]);
    expect(result.unchanged.readOnly).toEqual([]);
    expect(result.unchanged.readWrite).toEqual([]);
  });

  it("reports a readWrite to readOnly downgrade in modified", () => {
    const result = footprintDiff(
      { readOnly: [], readWrite: ["AQ=="] },
      { readOnly: ["AQ"], readWrite: [] },
    );

    expect(result.modified).toEqual([
      { xdr: "AQ==", from: "readWrite", to: "readOnly" },
    ]);
    expect(result.added.readOnly).toEqual(["AQ=="]);
    expect(result.removed.readWrite).toEqual(["AQ=="]);
  });

  it("does not report a key that stays readOnly as modified when also added readWrite", () => {
    const result = footprintDiff(
      { readOnly: ["AQ=="], readWrite: [] },
      { readOnly: ["AQ=="], readWrite: ["AQ=="] },
    );

    expect(result.modified).toEqual([]);
    expect(result.unchanged.readOnly).toEqual(["AQ=="]);
    expect(result.added.readWrite).toEqual(["AQ=="]);
  });
});

describe("formatDiffAsMarkdown", () => {
  const contract = contractDataKey(1).toXDR("base64");
  const otherContract = contractDataKey(2).toXDR("base64");
  const account = sacFootprint(StellarSdk.Asset.native())
    .build()
    .resources.footprint.readWrite[1].toXDR("base64");
  const trustline = sacFootprint(new StellarSdk.Asset("USDC", TEST_ACCOUNT))
    .build()
    .resources.footprint.readWrite[1].toXDR("base64");

  it("renders additions and removals with contract and account identifiers", () => {
    const diff = footprintDiff(
      { readOnly: [contract], readWrite: [account] },
      { readOnly: [otherContract], readWrite: [trustline] },
    );
    expect(formatDiffAsMarkdown(diff)).toBe(
      [
        "| Change Type | Entry Type | Contract ID / Account | Access Mode |",
        "| --- | --- | --- | --- |",
        `| + | ContractData | ${StellarSdk.StrKey.encodeContract(Buffer.alloc(32, 2))} | RO |`,
        `| + | TrustLine | ${TEST_ACCOUNT} | RW |`,
        `| - | ContractData | ${StellarSdk.StrKey.encodeContract(Buffer.alloc(32, 1))} | RO |`,
        `| - | Account | ${TEST_ACCOUNT} | RW |`,
        "",
      ].join("\n"),
    );
  });

  it.each([
    [
      { readOnly: [contract], readWrite: [] },
      { readOnly: [], readWrite: [contract] },
      "RO → RW",
    ],
    [
      { readOnly: [], readWrite: [contract] },
      { readOnly: [contract], readWrite: [] },
      "RW → RO",
    ],
  ] as const)(
    "renders access changes as a single modified row",
    (before, after, mode) => {
      const diff = footprintDiff(
        before as FootprintInput,
        after as FootprintInput,
      );
      const original = JSON.stringify(diff);
      const markdown = formatDiffAsMarkdown(diff);
      expect(markdown).toContain(
        `| modified | ContractData | ${StellarSdk.StrKey.encodeContract(Buffer.alloc(32, 1))} | ${mode} |`,
      );
      expect(markdown).not.toContain("| + |");
      expect(markdown).not.toContain("| - |");
      expect(JSON.stringify(diff)).toBe(original);
    },
  );

  it("does not include unchanged entries", () => {
    const footprint = { readOnly: [contract], readWrite: [account] };
    const markdown = formatDiffAsMarkdown(footprintDiff(footprint, footprint));
    expect(markdown).toContain("No footprint changes.");
    expect(markdown).not.toContain(TEST_ACCOUNT);
  });

  it("renders transitions from the modified field even without added/removed overlap", () => {
    const diff = {
      added: { readOnly: [], readWrite: [] },
      removed: { readOnly: [], readWrite: [] },
      unchanged: { readOnly: [], readWrite: [] },
      modified: [
        {
          xdr: contract.replace(/=+$/, ""),
          from: "readOnly" as const,
          to: "readWrite" as const,
        },
      ],
    };
    const markdown = formatDiffAsMarkdown(diff);

    expect(markdown).toContain(
      `| modified | ContractData | ${StellarSdk.StrKey.encodeContract(Buffer.alloc(32, 1))} | RO → RW |`,
    );
    expect(markdown).not.toContain("| + |");
    expect(markdown).not.toContain("| - |");
  });

  it("infers transitions for legacy diff objects without a modified field", () => {
    const legacy = {
      added: { readOnly: [], readWrite: [contract] },
      removed: { readOnly: [contract], readWrite: [] },
      unchanged: { readOnly: [], readWrite: [] },
    } as Parameters<typeof formatDiffAsMarkdown>[0];
    const markdown = formatDiffAsMarkdown(legacy);

    expect(markdown).toContain("| modified | ContractData |");
    expect(markdown).toContain("RO → RW");
    expect(markdown).not.toContain("| + |");
    expect(markdown).not.toContain("| - |");
  });

  it("renders unknown keys safely and deduplicates table rows", () => {
    const unsafe = "<script>|\nnot xdr";
    const diff = footprintDiff(
      { readOnly: [], readWrite: [] },
      { readOnly: [unsafe, unsafe], readWrite: [] },
    );
    const markdown = formatDiffAsMarkdown(diff);
    expect(markdown).toContain("| + | Unknown | — | RO |");
    expect(markdown).not.toContain(unsafe);
    expect(markdown.match(/\| \+ \|/g)).toHaveLength(1);
  });
});
