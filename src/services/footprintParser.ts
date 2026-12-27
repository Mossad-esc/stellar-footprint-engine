import * as StellarSdk from "@stellar/stellar-sdk";

import {
  AssetInfo,
  ContractInvocation,
  ContractType,
  FootprintBreakdown,
  FootprintStats,
  SacContract,
  StorageCategory,
  TtlInfo,
} from "../types";

export type { ContractType };

/**
 * Types of ledger keys that can appear in a footprint
 */
export enum LedgerKeyType {
  CONTRACT_DATA = "ContractData",
  CONTRACT_CODE = "ContractCode",
  ACCOUNT = "Account",
  TRUST_LINE = "TrustLine",
  OFFER = "Offer",
  DATA = "Data",
  CLAIMABLE_BALANCE = "ClaimableBalance",
  LIQUIDITY_POOL = "LiquidityPool",
  CONFIG_SETTING = "ConfigSetting",
  TTL = "Ttl",
  UNKNOWN = "Unknown",
}

export interface FootprintEntry {
  /** Raw base64 is retained even if the SDK cannot decode a future key. */
  xdr: string;
  type: LedgerKeyType;
  contractId?: string;
  /** #263: WASM hash for contractCode entries — distinct from contractId. */
  wasmHash?: string;
  accountId?: string;
  storageType?: StorageCategory;
  isSAC?: boolean;
  assetInfo?: AssetInfo;
  ttlInfo?: TtlInfo;
}

function toBytes(val: unknown): Uint8Array {
  if (val instanceof Uint8Array) return val;
  if (val && typeof val === "object" && "value" in val) {
    return (val as { value: Uint8Array }).value;
  }
  return val as Uint8Array;
}

/** Decoded keys shared across parsing passes for one simulation. */
export type LedgerKeyCache = ReadonlyMap<string, StellarSdk.xdr.LedgerKey>;

function parseLedgerKey(
  raw: string,
  keyCache?: LedgerKeyCache,
): StellarSdk.xdr.LedgerKey | null {
  const cached = keyCache?.get(raw);
  if (cached) return cached;
  try {
    return StellarSdk.xdr.LedgerKey.fromXDR(raw, "base64");
  } catch {
    return null;
  }
}

function extractTrustlineAssetInfo(
  asset: StellarSdk.xdr.TrustLineAsset,
): AssetInfo | undefined {
  if (asset.type === "assetTypeCreditAlphanum4") {
    return {
      code: Buffer.from(toBytes(asset.alphaNum4.assetCode))
        .toString("ascii")
        .replace(/\0+$/, ""),
      issuer: StellarSdk.StrKey.encodeEd25519PublicKey(
        Buffer.from(toBytes(asset.alphaNum4.issuer.ed25519)),
      ),
    };
  }
  if (asset.type === "assetTypeCreditAlphanum12") {
    return {
      code: Buffer.from(toBytes(asset.alphaNum12.assetCode))
        .toString("ascii")
        .replace(/\0+$/, ""),
      issuer: StellarSdk.StrKey.encodeEd25519PublicKey(
        Buffer.from(toBytes(asset.alphaNum12.issuer.ed25519)),
      ),
    };
  }
  return undefined;
}

function classifyEntryType(key: StellarSdk.xdr.LedgerKey): LedgerKeyType {
  switch (key.type) {
    case "contractData":
      return LedgerKeyType.CONTRACT_DATA;
    case "contractCode":
      return LedgerKeyType.CONTRACT_CODE;
    case "account":
      return LedgerKeyType.ACCOUNT;
    case "trustline":
      return LedgerKeyType.TRUST_LINE;
    case "offer":
      return LedgerKeyType.OFFER;
    case "data":
      return LedgerKeyType.DATA;
    case "claimableBalance":
      return LedgerKeyType.CLAIMABLE_BALANCE;
    case "liquidityPool":
      return LedgerKeyType.LIQUIDITY_POOL;
    case "configSetting":
      return LedgerKeyType.CONFIG_SETTING;
    case "ttl":
      return LedgerKeyType.TTL;
    default:
      return LedgerKeyType.UNKNOWN;
  }
}

export function parseFootprintEntries(
  entries: string[],
  keyCache?: LedgerKeyCache,
): FootprintEntry[] {
  return entries.map((raw) => {
    const key = parseLedgerKey(raw, keyCache);
    if (!key) return { xdr: raw, type: LedgerKeyType.UNKNOWN };
    let contractId: string | undefined;
    let wasmHash: string | undefined;
    let accountId: string | undefined;
    let storageType: StorageCategory | undefined;
    let assetInfo: AssetInfo | undefined;
    if (key.type === "contractData") {
      if (key.contractData.contract.type === "scAddressTypeContract") {
        contractId = Buffer.from(
          toBytes(key.contractData.contract.contractId),
        ).toString("hex");
      }
      if (key.contractData.key.type === "scvLedgerKeyContractInstance") {
        storageType = "contractInstance";
      } else if (
        key.contractData.durability ===
        StellarSdk.xdr.ContractDataDurability.persistent
      ) {
        storageType = "persistentData";
      } else {
        storageType = "temporaryData";
      }
    } else if (key.type === "contractCode") {
      // #263: contractCode is keyed by WASM hash, not a contract address.
      // Store it in wasmHash so extractContracts() never returns WASM hashes.
      wasmHash = Buffer.from(toBytes(key.contractCode.hash)).toString("hex");
      storageType = "contractCode";
    } else if (key.type === "account") {
      accountId = StellarSdk.StrKey.encodeEd25519PublicKey(
        Buffer.from(toBytes(key.account.accountId.ed25519)),
      );
    } else if (key.type === "trustline") {
      accountId = StellarSdk.StrKey.encodeEd25519PublicKey(
        Buffer.from(toBytes(key.trustLine.accountId.ed25519)),
      );
      assetInfo = extractTrustlineAssetInfo(key.trustLine.asset);
    }
    return {
      xdr: raw,
      type: classifyEntryType(key),
      ...(contractId ? { contractId } : {}),
      ...(wasmHash ? { wasmHash } : {}),
      ...(accountId ? { accountId } : {}),
      ...(storageType ? { storageType } : {}),
      ...(assetInfo ? { assetInfo } : {}),
    };
  });
}

export function isSacContract(
  contractId: string,
  asset: AssetInfo,
  networkPassphrase: string = StellarSdk.Networks.TESTNET,
): boolean {
  try {
    const stellarAsset =
      asset.code === "XLM" && !asset.issuer
        ? StellarSdk.Asset.native()
        : asset.issuer
          ? new StellarSdk.Asset(asset.code, asset.issuer)
          : null;
    if (!stellarAsset) return false;
    const strKeyId = stellarAsset.contractId(networkPassphrase);
    const hexId = Buffer.from(
      StellarSdk.StrKey.decodeContract(strKeyId),
    ).toString("hex");
    return contractId === hexId || contractId === strKeyId;
  } catch {
    return false;
  }
}

function parseAssetInfoFromScVal(
  val: StellarSdk.xdr.ScVal,
): AssetInfo | undefined {
  if (val.type !== "scvContractInstance") return undefined;
  const storage = val.instance.storage ?? [];
  for (const entry of storage) {
    const isAssetInfoKey =
      (entry.key.type === "scvVec" &&
        entry.key.vec?.[0]?.type === "scvSymbol" &&
        entry.key.vec[0].sym.toString() === "AssetInfo") ||
      (entry.key.type === "scvSymbol" &&
        entry.key.sym.toString() === "AssetInfo");
    if (!isAssetInfoKey) continue;
    if (entry.val.type !== "scvVec" || !entry.val.vec?.length) continue;
    const tag = entry.val.vec[0];
    if (tag.type !== "scvSymbol") continue;
    if (tag.sym.toString() === "Native") {
      return { code: "XLM" };
    }
    if (
      (tag.sym.toString() === "AlphaNum4" ||
        tag.sym.toString() === "AlphaNum12") &&
      entry.val.vec[1]?.type === "scvMap"
    ) {
      let code: string | undefined;
      let issuer: string | undefined;
      for (const kv of entry.val.vec[1].map ?? []) {
        if (kv.key.type !== "scvSymbol") continue;
        const k = kv.key.sym.toString();
        if (k === "asset_code" && kv.val.type === "scvString") {
          code = kv.val.str.toString();
        } else if (k === "issuer" && kv.val.type === "scvBytes") {
          issuer = StellarSdk.StrKey.encodeEd25519PublicKey(
            Buffer.from(toBytes(kv.val.bytes)),
          );
        }
      }
      if (code && issuer) return { code, issuer };
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// #264 — Bounded LRU cache for SAC detection results
// ---------------------------------------------------------------------------

const SAC_CACHE_MAX = 1_000;

interface SacCacheEntry {
  result: SacContract | null;
}

/** Keyed by `${networkPassphrase}:${contractId}` */
const sacCache = new Map<string, SacCacheEntry>();

function sacCacheKey(networkPassphrase: string, contractId: string): string {
  return `${networkPassphrase}:${contractId}`;
}

function sacCacheSet(key: string, entry: SacCacheEntry): void {
  if (sacCache.size >= SAC_CACHE_MAX) {
    // Evict oldest (insertion-order) entry
    const oldest = sacCache.keys().next().value;
    if (oldest !== undefined) sacCache.delete(oldest);
  }
  sacCache.set(key, entry);
}

/** Exported for tests only. */
export function _clearSacCache(): void {
  sacCache.clear();
}

export async function detectSacContracts(
  entries: FootprintEntry[],
  server: StellarSdk.rpc.Server,
  networkPassphrase: string = StellarSdk.Networks.TESTNET,
  keyCache?: LedgerKeyCache,
): Promise<SacContract[]> {
  const instanceEntries = entries.filter(
    (e) =>
      e.type === LedgerKeyType.CONTRACT_DATA &&
      e.storageType === "contractInstance" &&
      e.contractId,
  );
  if (instanceEntries.length === 0) return [];

  // #264: separate cached from uncached, then batch uncached into one RPC call
  const cached: SacContract[] = [];
  const uncached: FootprintEntry[] = [];

  for (const entry of instanceEntries) {
    const cacheKey = sacCacheKey(networkPassphrase, entry.contractId ?? "");
    const hit = sacCache.get(cacheKey);
    if (hit !== undefined) {
      if (hit.result) cached.push(hit.result);
    } else {
      uncached.push(entry);
    }
  }

  if (uncached.length === 0) return cached;

  // Chunk at 200 keys per getLedgerEntries call (Soroban RPC limit)
  const CHUNK_SIZE = 200;
  const fetchedVals = new Map<string, StellarSdk.xdr.LedgerEntryData>();

  for (let i = 0; i < uncached.length; i += CHUNK_SIZE) {
    const chunk = uncached.slice(i, i + CHUNK_SIZE);
    const ledgerKeys = chunk.map(
      (entry) =>
        keyCache?.get(entry.xdr) ??
        StellarSdk.xdr.LedgerKey.fromXDR(entry.xdr, "base64"),
    );
    try {
      const resp = await server.getLedgerEntries(...ledgerKeys);
      const entriesList = resp.entries ?? [];
      for (let idx = 0; idx < entriesList.length; idx += 1) {
        const ledgerEntry = entriesList[idx];
        // Match returned entries back to their request key by XDR (falling back to positional index for mocks without .key)
        const keyXdr = ledgerEntry.key
          ? ledgerEntry.key.toXDR("base64")
          : chunk[idx]?.xdr;
        if (keyXdr) {
          fetchedVals.set(keyXdr, ledgerEntry.val);
        }
      }
    } catch {
      // Keep footprints usable when SAC metadata lookup fails; cache nothing
      continue;
    }
  }

  const fromFetch: SacContract[] = [];
  for (const entry of uncached) {
    const cacheKey = sacCacheKey(networkPassphrase, entry.contractId ?? "");
    const keyXdr = entry.xdr;
    const val = fetchedVals.get(keyXdr);
    if (!val || val.type !== "contractData") {
      sacCacheSet(cacheKey, { result: null });
      continue;
    }
    const assetInfo = parseAssetInfoFromScVal(val.contractData.val);
    if (
      assetInfo &&
      entry.contractId &&
      isSacContract(entry.contractId, assetInfo, networkPassphrase)
    ) {
      const sac: SacContract = {
        contractId: entry.contractId,
        isSAC: true,
        assetInfo,
      };
      sacCacheSet(cacheKey, { result: sac });
      fromFetch.push(sac);
    } else {
      sacCacheSet(cacheKey, { result: null });
    }
  }

  return [...cached, ...fromFetch];
}

export function mergeFootprints(
  footprints: { readOnly: string[]; readWrite: string[] }[],
): { readOnly: string[]; readWrite: string[] } {
  const rwSet = new Set<string>();
  const roSet = new Set<string>();
  for (const fp of footprints) {
    for (const k of fp.readWrite) rwSet.add(k);
  }
  for (const fp of footprints) {
    for (const k of fp.readOnly) {
      if (!rwSet.has(k)) roSet.add(k);
    }
  }
  return {
    readOnly: Array.from(roSet),
    readWrite: Array.from(rwSet),
  };
}

/**
 * Extract all unique contract IDs from footprint entries.
 * Only returns IDs from ContractData entries — contractCode entries carry a
 * WASM hash (not a contract address) and are excluded. (#263)
 * @param footprintEntries - Array of base64 XDR strings
 * @returns Array of unique contract IDs
 */
export function extractContracts(footprintEntries: string[]): string[] {
  const parsed = parseFootprintEntries(footprintEntries);
  const contractIds = new Set<string>();

  for (const entry of parsed) {
    // Only ContractData entries carry a real contract address in contractId.
    if (entry.type === LedgerKeyType.CONTRACT_DATA && entry.contractId) {
      contractIds.add(entry.contractId);
    }
  }

  return Array.from(contractIds);
}

/**
 * Extract all unique WASM hashes from footprint entries.
 * @param footprintEntries - Array of base64 XDR strings
 * @returns Array of unique WASM hashes (hex)
 */
export function extractWasmHashes(footprintEntries: string[]): string[] {
  const parsed = parseFootprintEntries(footprintEntries);
  const hashes = new Set<string>();
  for (const entry of parsed) {
    if (entry.type === LedgerKeyType.CONTRACT_CODE && entry.wasmHash) {
      hashes.add(entry.wasmHash);
    }
  }
  return Array.from(hashes);
}

/**
 * Parse both readOnly and readWrite footprint arrays
 * @param footprint - Object with readOnly and readWrite arrays
 * @returns Object with parsed entries and contracts array
 */
export function parseFootprint(
  footprint: {
    readOnly: string[];
    readWrite: string[];
  },
  networkPassphrase: string = StellarSdk.Networks.TESTNET,
  sacContracts: SacContract[] = [],
  keyCache?: LedgerKeyCache,
): {
  readOnly: FootprintEntry[];
  readWrite: FootprintEntry[];
  contracts: string[];
  isSAC: boolean;
  assetInfo?: AssetInfo;
  sacContracts: SacContract[];
  breakdown: FootprintBreakdown;
} {
  const readOnly = parseFootprintEntries(footprint.readOnly, keyCache);
  const readWrite = parseFootprintEntries(footprint.readWrite, keyCache);
  const entries = [...readOnly, ...readWrite];
  const contracts = [
    ...new Set(
      entries
        .filter(
          (entry): entry is FootprintEntry & { contractId: string } =>
            entry.type === LedgerKeyType.CONTRACT_DATA &&
            Boolean(entry.contractId),
        )
        .map((entry) => entry.contractId),
    ),
  ];
  const assets: AssetInfo[] = [{ code: "XLM" }];
  for (const entry of entries) {
    if (entry.type === "TrustLine" && entry.assetInfo)
      assets.push(entry.assetInfo);
  }
  const sacs = new Map(
    sacContracts.map((contract) => [contract.contractId, contract]),
  );
  for (const entry of entries) {
    if (entry.type !== "ContractData" || !entry.contractId) continue;
    const contractId = entry.contractId;
    const assetInfo = assets.find((asset) =>
      isSacContract(contractId, asset, networkPassphrase),
    );
    if (assetInfo)
      sacs.set(entry.contractId, {
        contractId: entry.contractId,
        isSAC: true,
        assetInfo,
      });
  }
  for (const entry of entries) {
    const sac =
      entry.type === "ContractData" && entry.contractId
        ? sacs.get(entry.contractId)
        : undefined;
    const balanceAsset =
      entry.type === "Account"
        ? { code: "XLM" }
        : entry.type === "TrustLine"
          ? entry.assetInfo
          : undefined;
    const balanceSac = balanceAsset
      ? [...sacs.values()].find(
          (candidate) =>
            candidate.assetInfo?.code === balanceAsset.code &&
            candidate.assetInfo?.issuer === balanceAsset.issuer,
        )
      : undefined;
    entry.isSAC = Boolean(sac || balanceSac);
    if (sac?.assetInfo) entry.assetInfo = sac.assetInfo;
    if (balanceSac?.assetInfo) entry.assetInfo = balanceSac.assetInfo;
  }
  const confirmed = [...sacs.values()];
  return {
    readOnly,
    readWrite,
    contracts,
    isSAC: confirmed.length > 0,
    ...(confirmed.length === 1 && confirmed[0].assetInfo
      ? { assetInfo: confirmed[0].assetInfo }
      : {}),
    sacContracts: confirmed,
    breakdown: buildFootprintBreakdown(readOnly, readWrite),
  };
}

function buildFootprintBreakdown(
  readOnly: FootprintEntry[],
  readWrite: FootprintEntry[],
): FootprintBreakdown {
  const empty = () => ({
    count: 0,
    estimatedSizeBytes: 0,
    readOnly: [] as string[],
    readWrite: [] as string[],
  });
  const breakdown: FootprintBreakdown = {
    contractCode: empty(),
    contractInstance: empty(),
    persistentData: empty(),
    temporaryData: empty(),
  };
  for (const [entries, mode] of [
    [readOnly, "readOnly"],
    [readWrite, "readWrite"],
  ] as const) {
    for (const entry of entries) {
      if (!entry.storageType) continue;
      const category = breakdown[entry.storageType];
      category[mode].push(entry.xdr);
      category.count++;
      category.estimatedSizeBytes += Buffer.from(entry.xdr, "base64").length;
    }
  }
  return breakdown;
}

/**
 * Canonical footprint stats using exact wire sizes (LedgerFootprint.toXDR()).
 *
 * Both XDR array length prefixes (4 bytes each) are included, matching the
 * implementation in footprintExtractor.ts.  The duplicate in this file
 * previously used Buffer.from(key, "base64").length which skips those
 * prefixes and disagrees with the wire format.
 */
export function calculateFootprintStats(
  footprint: { readOnly: string[]; readWrite: string[] },
  parsed: Pick<
    ReturnType<typeof parseFootprint>,
    "isSAC" | "assetInfo" | "breakdown"
  > = parseFootprint(footprint),
): FootprintStats {
  const keyByteLength = (key: string): number => {
    try {
      return StellarSdk.xdr.LedgerKey.fromXDR(key, "base64").toXDR().length;
    } catch {
      return Buffer.from(key, "base64").length;
    }
  };
  const readOnlySizeBytes =
    4 + footprint.readOnly.reduce((sum, key) => sum + keyByteLength(key), 0);
  const readWriteSizeBytes =
    4 + footprint.readWrite.reduce((sum, key) => sum + keyByteLength(key), 0);
  return {
    readOnlyCount: footprint.readOnly.length,
    readWriteCount: footprint.readWrite.length,
    totalEntries: footprint.readOnly.length + footprint.readWrite.length,
    readOnlySizeBytes,
    readWriteSizeBytes,
    estimatedSizeBytes: readOnlySizeBytes + readWriteSizeBytes,
    isSAC: parsed.isSAC,
    ...(parsed.assetInfo ? { assetInfo: parsed.assetInfo } : {}),
    breakdown: parsed.breakdown,
  };
}

/** SEP-41 token interface required function names */
const SEP41_FUNCTIONS = [
  "transfer",
  "transfer_from",
  "burn",
  "burn_from",
  "balance",
  "allowance",
  "approve",
  "decimals",
  "name",
  "symbol",
  "total_supply",
  "mint",
];

// ---------------------------------------------------------------------------
// #262 — Bounded LRU cache for detectTokenContract
// ---------------------------------------------------------------------------

const TOKEN_CACHE_MAX = 500;

/** Keyed by `${networkPassphrase}:${contractId}` */
const contractTypeCache = new Map<string, ContractType>();

function tokenCacheKey(networkPassphrase: string, contractId: string): string {
  return `${networkPassphrase}:${contractId}`;
}

function tokenCacheSet(key: string, value: ContractType): void {
  if (contractTypeCache.size >= TOKEN_CACHE_MAX) {
    const oldest = contractTypeCache.keys().next().value;
    if (oldest !== undefined) contractTypeCache.delete(oldest);
  }
  contractTypeCache.set(key, value);
}

/** Exported for tests only. */
export function _clearTokenCache(): void {
  contractTypeCache.clear();
}

/**
 * Detect whether a contract implements the SEP-41 token interface.
 * Result is cached per (networkPassphrase, contractId) in a bounded LRU.
 *
 * Protocol (Soroban):
 *   1. Fetch the ContractData instance entry to extract the wasmHash.
 *   2. Fetch ContractCode keyed by that wasmHash.
 *   3. Scan WASM bytes for SEP-41 function names.
 *
 * Transient RPC errors are never cached. (#262)
 *
 * @param contractId - Hex or C... StrKey contract ID
 * @param server - Soroban RPC server
 * @param networkPassphrase - Network passphrase (default testnet)
 */
export async function detectTokenContract(
  contractId: string,
  server: StellarSdk.rpc.Server,
  networkPassphrase: string = StellarSdk.Networks.TESTNET,
): Promise<ContractType> {
  if (isSacContract(contractId, { code: "XLM" }, networkPassphrase))
    return "sac";

  const cacheKey = tokenCacheKey(networkPassphrase, contractId);
  const cachedType = contractTypeCache.get(cacheKey);
  if (cachedType !== undefined) {
    return cachedType;
  }

  // #262: decode contractId — accept both hex and C... StrKey
  let contractIdBytes: Uint8Array;
  try {
    if (contractId.startsWith("C") && contractId.length === 56) {
      contractIdBytes = StellarSdk.StrKey.decodeContract(contractId);
    } else if (/^[0-9a-fA-F]{64}$/.test(contractId)) {
      const hexPairs = contractId.match(/.{2}/g) ?? [];
      contractIdBytes = Uint8Array.from(hexPairs.map((b) => parseInt(b, 16)));
    } else {
      // Unrecognised format — cache and return without RPC call
      tokenCacheSet(cacheKey, "unknown");
      return "unknown";
    }
  } catch {
    tokenCacheSet(cacheKey, "unknown");
    return "unknown";
  }

  try {
    // Step 1: fetch ContractData instance entry to find the wasmHash.
    // Use the SDK's Contract helper to build the instance key — avoids
    // manually constructing a ContractId XDR object from raw bytes.
    const strKey =
      contractId.startsWith("C") && contractId.length === 56
        ? contractId
        : StellarSdk.StrKey.encodeContract(contractIdBytes);
    const instanceKey = new StellarSdk.Contract(strKey).getFootprint();

    const instanceResp = await server.getLedgerEntries(instanceKey);
    const instanceEntry = instanceResp.entries?.[0];
    if (!instanceEntry || instanceEntry.val.type !== "contractData") {
      // No entry — do not cache (contract may not be deployed yet)
      return "unknown";
    }

    const instanceVal = instanceEntry.val.contractData.val;
    if (instanceVal.type !== "scvContractInstance") {
      tokenCacheSet(cacheKey, "unknown");
      return "unknown";
    }

    const executable = instanceVal.instance.executable;
    if (executable.type !== "contractExecutableWasm") {
      // Stellar asset contract or other non-WASM
      const result: ContractType =
        executable.type === "contractExecutableStellarAsset"
          ? "sac"
          : "unknown";
      tokenCacheSet(cacheKey, result);
      return result;
    }

    const wasmHash = toBytes(executable.wasmHash);

    // Step 2: fetch ContractCode keyed by the WASM hash
    const codeKey = StellarSdk.xdr.LedgerKey.contractCode(
      new StellarSdk.xdr.LedgerKeyContractCode({ hash: wasmHash }),
    );

    const codeResp = await server.getLedgerEntries(codeKey);
    const codeEntry = codeResp.entries?.[0];
    if (!codeEntry || codeEntry.val.type !== "contractCode") {
      // Code not on-ledger — do not cache (archival or timing issue)
      return "unknown";
    }

    // Step 3: scan WASM bytes for SEP-41 function names
    const wasmBytes = codeEntry.val.contractCode.code;
    const wasmText = new TextDecoder().decode(wasmBytes);
    const matchCount = SEP41_FUNCTIONS.filter((fn) =>
      wasmText.includes(fn),
    ).length;

    const result: ContractType = matchCount >= 6 ? "token" : "unknown";
    tokenCacheSet(cacheKey, result);
    return result;
  } catch {
    // Transient RPC error — do NOT cache so the next call retries. (#262)
    return "unknown";
  }
}

/** Parse invocations and network-specific contract IDs before deployment. */
export function parseContractInvocation(
  hostFunction: StellarSdk.xdr.HostFunction,
  networkPassphrase: string,
): ContractInvocation | undefined {
  switch (hostFunction.type) {
    case "hostFunctionTypeInvokeContract": {
      const call = hostFunction.invokeContract;
      return {
        contractId: StellarSdk.Address.fromScAddress(
          call.contractAddress,
        ).toString(),
        functionName: call.functionName.toString(),
        args: call.args.map((arg) => arg.toXDR("base64")),
      };
    }
    case "hostFunctionTypeCreateContract":
    case "hostFunctionTypeCreateContractV2": {
      const constructor =
        hostFunction.type === "hostFunctionTypeCreateContractV2";
      const creation = constructor
        ? hostFunction.createContractV2
        : hostFunction.createContract;
      const preimage = StellarSdk.xdr.HashIdPreimage.envelopeTypeContractId(
        new StellarSdk.xdr.HashIdPreimageContractId({
          networkId: StellarSdk.hash(Buffer.from(networkPassphrase)),
          contractIdPreimage: creation.contractIdPreimage,
        }),
      );
      return {
        contractId: StellarSdk.StrKey.encodeContract(
          StellarSdk.hash(preimage.toXDR()),
        ),
        functionName: constructor ? "__constructor" : "createContract",
        args:
          hostFunction.type === "hostFunctionTypeCreateContractV2"
            ? hostFunction.createContractV2.constructorArgs.map((arg) =>
                arg.toXDR("base64"),
              )
            : [],
        isContractCreation: true,
      };
    }
    default:
      return undefined;
  }
}

/** The instance key of a newly created contract must be writable. */
export function hasContractCreationInstance(
  invocation: ContractInvocation,
  readWrite: string[],
): boolean {
  const instance = new StellarSdk.Contract(invocation.contractId)
    .getFootprint()
    .toXDR("base64");
  return readWrite.includes(instance);
}
