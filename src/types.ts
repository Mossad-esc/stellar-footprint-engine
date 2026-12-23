import { ErrorCode } from "./constants";

export interface ResponseEnvelope<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  code?: ErrorCode;
}

export interface FootprintEntry {
  /** Raw base64 is retained even if the SDK cannot decode a future key. */
  xdr: string;
  type: "ContractData" | "ContractCode" | "Account" | "TrustLine" | "Unknown";
  contractId?: string;
  ttlInfo?: TtlInfo;
}

export interface FootprintStats {
  readOnlyCount: number;
  readWriteCount: number;
  totalEntries: number;
  /** Serialized read-only array size, including its four-byte length prefix. */
  readOnlySizeBytes: number;
  /** Serialized read-write array size, including its four-byte length prefix. */
  readWriteSizeBytes: number;
  /** Exact serialized LedgerFootprint size; retained name for API compatibility. */
  estimatedSizeBytes: number;
  isSAC: boolean;
  assetInfo?: AssetInfo;
  breakdown: FootprintBreakdown;
}

export type StorageCategory =
  | "contractCode"
  | "contractInstance"
  | "persistentData"
  | "temporaryData";

export interface StorageStats {
  count: number;
  /** Size of serialized ledger keys, excluding values unavailable in a footprint. */
  estimatedSizeBytes: number;
  readOnly: string[];
  readWrite: string[];
}

export type FootprintBreakdown = Record<StorageCategory, StorageStats>;

export interface AssetInfo {
  code: string;
  issuer?: string;
}

export type ContractType = "token" | "sac" | "unknown";

export interface SacContract {
  contractId: string;
  isSAC: true;
  assetInfo?: AssetInfo;
}

export interface AuthEntry {
  contractId: string;
  functionName: string;
  xdr: string;
  authorizer?: string;
  credentialsType?: string;
  invocationTree?: AuthorizationInvocation;
}

export interface ContractEvent {
  type: string;
  contractId: string;
  topics: string[];
  data: string;
}

export interface ContractInvocation {
  /** Contract address; predicted from the network and preimage for deployments. */
  contractId: string;
  isContractCreation?: boolean;
  functionName: string;
  args: string[];
  argTypes?: string[];
  interfaceEstimation?: {
    name: "SEP-41" | "SEP-40" | "DAO governance" | "unknown";
    basis: "function name and argument types";
  };
}

export type AuthorizationLevel = "payment" | "admin";

export interface AuthorizationInvocation {
  type: string;
  invocation?: ContractInvocation;
  authorizationLevel: AuthorizationLevel;
  subInvocations: AuthorizationInvocation[];
}

export interface SignerThresholdReport {
  /** Reports are per tree, so signatures for different payloads cannot be combined. */
  invocationXdr: string;
  accountId: string;
  authorizationLevel: AuthorizationLevel;
  /** Each supplied signer appears once. Missing account data means unknown weight. */
  signers: { publicKey: string; weight: number | null }[];
  thresholdRequired: number | null;
  totalWeight: number | null;
  /** Weight comparison only; custom contract authorization cannot be checked locally. */
  isSufficient: boolean | null;
}

export interface DryRunResult {
  dryRun: true;
  network: string;
  sourceAccount: string;
  sequence: string;
  operationCount: number;
  operations: {
    type: string;
    source: string | null;
    invocation?: ContractInvocation;
    authEntries?: AuthEntry[];
    requiredSigners?: string[];
  }[];
}

export interface TtlInfo {
  /** Unknown for archived entries when the RPC omits their original TTL. */
  liveUntilLedger: number | null;
  expiresInLedgers: number | null;
  requiresExtension?: boolean;
  requiresRestore?: boolean;
}

export interface TtlExtensionRecommendation {
  /** Relative ledger count accepted by ExtendFootprintTTLOp, not an absolute sequence. */
  extendTo: number;
  entries: string[];
  restoreFirst: boolean;
}

/** Shared domain types — re-exported by service modules for backward compatibility. */

/**
 * XDR decode target type.
 */
export type XdrType = "transaction" | "operation" | "ledger_key" | "auth_entry";

/**
 * Result of decoding an XDR envelope.
 */
export interface DecodeResult {
  success: boolean;
  type: XdrType;
  decoded?: unknown;
  error?: string;
}

/**
 * Fee operation classification.
 */
export type FeeOperationType = "invoke" | "restore" | "extend";

/**
 * Fee estimate result.
 */
export interface FeeEstimate {
  baseFee: string;
  resourceFee: string;
  totalFee: string;
  feeInXLM: string;
  operationType?: FeeOperationType;
  breakdown?: {
    baseFee: string;
    writeFee: string;
    refundableFee: string;
    otherResourceFee: string;
  };
}

/**
 * Footprint input for comparison.
 */
export interface FootprintInput {
  readOnly: string[];
  readWrite: string[];
}

/**
 * Result of comparing two footprints.
 */
export interface FootprintDiffResult {
  /** Entries added in the 'after' footprint */
  added: {
    readOnly: string[];
    readWrite: string[];
  };
  /** Entries removed in the 'after' footprint */
  removed: {
    readOnly: string[];
    readWrite: string[];
  };
  /** Entries unchanged between before and after */
  unchanged: {
    readOnly: string[];
    readWrite: string[];
  };
}

/**
 * Optimization statistics (single source of truth).
 */
export interface OptimizationStats {
  originalReadOnlyCount: number;
  optimizedReadOnlyCount: number;
  removedCount: number;
}

/**
 * Simulation result envelope returned by the public API.
 * Aligned with SimulateResult; adds remediation, resourceExceeded, and cachedAtLedger.
 */
export interface SimulationEnvelope {
  success: boolean;
  simulatedAt?: string;
  upgradedFromV0?: boolean;
  footprint?: {
    readOnly: FootprintEntry[];
    readWrite: FootprintEntry[];
    breakdown?: FootprintBreakdown;
  };
  contracts?: string[];
  contractType?: ContractType;
  isSAC?: boolean;
  assetInfo?: AssetInfo;
  sacContracts?: SacContract[];
  ttl?: Record<string, TtlInfo>;
  ttlWarnings?: string[];
  optimized?: boolean;
  rawFootprint?: {
    readOnly: string[];
    readWrite: string[];
  };
  footprintStats?: FootprintStats;
  invocation?: ContractInvocation;
  authEntries?: AuthEntry[];
  events?: ContractEvent[];
  cost?: {
    cpuInsns: string;
    memBytes: string;
    ttlExtension?: TtlExtensionRecommendation;
  };
  resourceFee?: string;
  error?: string;
  code?: ErrorCode;
  contractId?: string;
  requiredSigners?: string[];
  threshold?: number;
  signerThresholdReports?: SignerThresholdReport[];
  operations?: SimulationEnvelope[];
  feeBump?: boolean;
  diagnosticEvents?: string[];
  cacheHit?: boolean;
  type?: string;
  warnings?: string[];
  /** Remediation action recommended when the simulation failed. */
  remediation?: string;
  /** Whether the simulation exceeded resource limits. */
  resourceExceeded?: boolean;
  /** Ledger at which the result was cached. */
  cachedAtLedger?: number;
}
