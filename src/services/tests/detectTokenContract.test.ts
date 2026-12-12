import * as StellarSdk from "@stellar/stellar-sdk";

import {
  CONTRACT_TYPE_CACHE_MAX,
  detectTokenContract,
  getContractTypeCacheSize,
} from "../footprintParser";

const { xdr } = StellarSdk;

const CONTRACT_BYTES = Buffer.alloc(32, 1);
const CONTRACT_HEX = CONTRACT_BYTES.toString("hex");
const WASM_HASH_BYTES = Buffer.alloc(32, 2);
const WASM_HASH_HEX = WASM_HASH_BYTES.toString("hex");

/** LedgerEntryData for the contract's instance entry, as the RPC returns it. */
function instanceEntry(executable?: StellarSdk.xdr.ContractExecutable) {
  return {
    key: xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: xdr.ScAddress.scAddressTypeContract(
          new xdr.ContractId(CONTRACT_BYTES),
        ),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: "persistent",
      }),
    ),
    val: xdr.LedgerEntryData.contractData(
      new xdr.ContractDataEntry({
        ext: xdr.ExtensionPoint.v0(),
        contract: xdr.ScAddress.scAddressTypeContract(
          new xdr.ContractId(CONTRACT_BYTES),
        ),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: "persistent",
        val: xdr.ScVal.scvContractInstance(
          new xdr.ScContractInstance({
            executable:
              executable ??
              xdr.ContractExecutable.contractExecutableWasm(WASM_HASH_BYTES),
            storage: null,
          }),
        ),
      }),
    ),
  };
}

/** LedgerEntryData for the WASM code entry. */
function codeEntry(wasm: string) {
  return {
    key: xdr.LedgerKey.contractCode(
      new xdr.LedgerKeyContractCode({ hash: WASM_HASH_BYTES }),
    ),
    val: xdr.LedgerEntryData.contractCode(
      new xdr.ContractCodeEntry({
        ext: xdr.ExtensionPoint.v0(),
        hash: WASM_HASH_BYTES,
        code: Buffer.from(wasm),
      }),
    ),
  };
}

const SEP41_WASM =
  "transfer transfer_from burn burn_from balance allowance approve decimals name symbol";

function mockServer(...responses: unknown[]) {
  const getLedgerEntries = jest.fn();
  for (const r of responses) {
    if (r instanceof Error) getLedgerEntries.mockRejectedValueOnce(r);
    else getLedgerEntries.mockResolvedValueOnce(r);
  }
  return { getLedgerEntries } as unknown as StellarSdk.rpc.Server & {
    getLedgerEntries: jest.Mock;
  };
}

function hashHex(key: StellarSdk.xdr.LedgerKey): string {
  const hash = key.value.hash;
  return Buffer.from(
    hash instanceof Uint8Array ? hash : (hash as { value: Uint8Array }).value,
  ).toString("hex");
}

describe("detectTokenContract", () => {
  it("resolves the instance entry, then its wasmHash, then the contract code", async () => {
    const id = "1a".repeat(32);
    const server = mockServer(
      { entries: [instanceEntry()] },
      { entries: [codeEntry(SEP41_WASM)] },
    );

    await expect(detectTokenContract(id, server)).resolves.toBe("token");

    expect(server.getLedgerEntries).toHaveBeenCalledTimes(2);
    const first = server.getLedgerEntries.mock
      .calls[0][0] as StellarSdk.xdr.LedgerKey;
    const second = server.getLedgerEntries.mock
      .calls[1][0] as StellarSdk.xdr.LedgerKey;

    expect(first.type).toBe("contractData");
    expect(first.value.key.type).toBe("scvLedgerKeyContractInstance");
    expect(second.type).toBe("contractCode");
    expect(hashHex(second)).toBe(WASM_HASH_HEX);
  });

  it("does not cache the result of a transient RPC failure and retries next time", async () => {
    const id = "2b".repeat(32);
    const server = mockServer(
      new Error("503 Service Unavailable"),
      { entries: [instanceEntry()] },
      { entries: [codeEntry(SEP41_WASM)] },
    );

    await expect(detectTokenContract(id, server)).resolves.toBe("unknown");
    await expect(detectTokenContract(id, server)).resolves.toBe("token");

    expect(server.getLedgerEntries).toHaveBeenCalledTimes(3);
  });

  it("keeps the cache within its bound when more contracts than the max are seen", async () => {
    for (let i = 0; i < CONTRACT_TYPE_CACHE_MAX + 50; i++) {
      const id = `3c${i.toString(16).padStart(2, "0")}`.repeat(11).slice(0, 64);
      const server = mockServer({ entries: [] });
      await detectTokenContract(id, server);
    }
    expect(getContractTypeCacheSize()).toBeLessThanOrEqual(
      CONTRACT_TYPE_CACHE_MAX,
    );
  });

  it("accepts a C... StrKey contract ID and refuses an empty one without an RPC call", async () => {
    const strKey = StellarSdk.StrKey.encodeContract(Buffer.alloc(32, 7));
    const server = mockServer(
      { entries: [instanceEntry()] },
      { entries: [codeEntry(SEP41_WASM)] },
    );

    await expect(detectTokenContract(strKey, server)).resolves.toBe("token");

    const emptyServer = mockServer();
    await expect(detectTokenContract("", emptyServer)).resolves.toBe("unknown");
    expect(emptyServer.getLedgerEntries).not.toHaveBeenCalled();
  });
});
