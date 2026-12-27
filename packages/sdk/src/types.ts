export type Network = "mainnet" | "testnet" | "futurenet";

export type XdrType = "transaction" | "operation" | "ledger_key" | "auth_entry";

export type FeeOperationType = "invoke" | "restore" | "extend";

export type StorageCategory =
  | "contractCode"
  | "contractInstance"
  | "persistentData"
  | "temporaryData";

export type ContractType = "token" | "sac" | "unknown";

export type AuthorizationLevel = "payment" | "admin";

export interface ResponseEnvelope<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  code?: string;
}

export interface RequestOptions {
  /** Optional AbortSignal to cancel the request (no retries on abort). */
  signal?: AbortSignal;
  /** Optional Idempotency-Key header for safe retries of mutating requests. */
  idempotencyKey?: string;
  /** Optional per-request X-Request-Id correlation header override. */
  requestId?: string;
  /** Optional per-request Accept-Language header override. */
  locale?: string;
}

export interface StellarFootprintClientConfig {
  /** Base URL of the Stellar Footprint Engine API (default: "http://localhost:3000/api/v1"). */
  baseURL?: string;
  /** Request timeout in milliseconds (default: 30000). */
  timeout?: number;
  /** Number of automatic retries for transient failures (default: 2). */
  retries?: number;
  /** Base delay in milliseconds for exponential backoff between retries (default: 250). */
  retryDelayMs?: number;
  /** Optional API key sent in the X-API-Key header. */
  apiKey?: string;
  /** Optional admin key sent in the X-Admin-Key header (and Authorization: Bearer if bearerToken is unset). */
  adminKey?: string;
  /** Optional bearer token sent in the Authorization: Bearer header. */
  bearerToken?: string;
  /** Optional default X-Request-Id correlation header. */
  requestId?: string;
  /** Optional default Accept-Language header (e.g. "en-US", "fr"). */
  locale?: string;
  /** Additional default headers to include with every request. */
  headers?: Record<string, string>;
  /** Custom fetch implementation (defaults to globalThis.fetch). */
  fetch?: typeof globalThis.fetch;
  /** Enable conditional ETag / If-None-Match caching (default: true). */
  etagCache?: boolean;
}

export interface AssetInfo {
  code: string;
  issuer?: string;
}

export interface StorageStats {
  count: number;
  estimatedSizeBytes: number;
  readOnly: string[];
  readWrite: string[];
}

export type FootprintBreakdown = Record<StorageCategory, StorageStats>;

export interface FootprintStats {
  readOnlyCount: number;
  readWriteCount: number;
  totalEntries: number;
  readOnlySizeBytes: number;
  readWriteSizeBytes: number;
  estimatedSizeBytes: number;
  isSAC: boolean;
  assetInfo?: AssetInfo;
  breakdown: FootprintBreakdown;
}

export interface FootprintEntry {
  xdr: string;
  type: string;
  contractId?: string;
  durability?: string;
  keyHash?: string;
  isSAC?: boolean;
  assetInfo?: AssetInfo;
  [key: string]: unknown;
}

export interface FootprintInput {
  readOnly: string[];
  readWrite: string[];
}

export interface SacContract {
  contractId: string;
  isSAC: true;
  assetInfo?: AssetInfo;
}

export interface ContractInvocation {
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

export interface AuthorizationInvocation {
  type: string;
  invocation?: ContractInvocation;
  authorizationLevel: AuthorizationLevel;
  subInvocations: AuthorizationInvocation[];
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

export interface SignerThresholdReport {
  invocationXdr: string;
  accountId: string;
  authorizationLevel: AuthorizationLevel;
  signers: { publicKey: string; weight: number | null }[];
  thresholdRequired: number | null;
  totalWeight: number | null;
  isSufficient: boolean | null;
}

export interface TtlInfo {
  liveUntilLedger: number | null;
  expiresInLedgers: number | null;
  requiresExtension?: boolean;
  requiresRestore?: boolean;
}

export interface TtlExtensionRecommendation {
  extendTo: number;
  entries: string[];
  restoreFirst: boolean;
}

export interface SimulationCost {
  cpuInsns: string;
  memBytes: string;
  ttlExtension?: TtlExtensionRecommendation;
}

export interface SimulateOptions extends RequestOptions {
  network?: Network;
  webhookUrl?: string;
  ledgerSequence?: number;
  dryRun?: boolean;
  maxLedgerAge?: number;
}

export interface SimulateResult {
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
  rawFootprint?: FootprintInput;
  footprintStats?: FootprintStats;
  invocation?: ContractInvocation;
  authEntries?: AuthEntry[];
  events?: ContractEvent[];
  cost?: SimulationCost;
  resourceFee?: string;
  error?: string;
  code?: string;
  contractId?: string;
  requiredSigners?: string[];
  threshold?: number;
  signerThresholdReports?: SignerThresholdReport[];
  operations?: SimulateResult[];
  feeBump?: boolean;
  diagnosticEvents?: string[];
  cacheHit?: boolean;
  type?: string;
  warnings?: string[];
  /** Present when webhookUrl is provided and the simulation is queued asynchronously. */
  accepted?: boolean;
  jobId?: string;
  status?: "pending" | "completed" | "failed";
}

export interface BatchTransactionInput {
  xdr: string;
  ledgerSequence?: number;
}

export interface BatchSimulateOptions extends RequestOptions {
  network?: Network;
}

export interface BatchSimulateItem extends SimulateResult {
  index: number;
}

export interface BatchSimulateResult {
  results: BatchSimulateItem[];
}

export interface EstimateFeeOptions extends RequestOptions {
  cpuInsns?: string;
  memBytes?: string;
  network?: Network;
  operationType?: FeeOperationType;
  footprint?: FootprintInput;
  extendTo?: number;
}

export type EstimateFeeRequest =
  | {
      operationType?: "invoke";
      cpuInsns: string;
      memBytes: string;
      xdr?: string;
      network?: Network;
    }
  | {
      operationType?: "invoke";
      xdr: string;
      cpuInsns?: string;
      memBytes?: string;
      network?: Network;
    }
  | {
      operationType: "restore" | "extend";
      xdr: string;
      footprint?: FootprintInput;
      extendTo?: number;
      network?: Network;
    }
  | {
      operationType: "restore" | "extend";
      footprint: FootprintInput;
      xdr?: string;
      extendTo?: number;
      network?: Network;
    };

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

export interface DiffFootprintsOptions extends RequestOptions {
  network?: Network;
  format?: "json" | "markdown";
}

export interface FootprintDiffResult {
  added: FootprintInput;
  removed: FootprintInput;
  unchanged: FootprintInput;
}

export interface DecodeResult {
  success: boolean;
  type: XdrType;
  decoded?: unknown;
  error?: string;
}

export type WebhookJobStatus =
  | "pending"
  | "delivered"
  | "failed"
  | "dead_letter";

export interface SimulationJob {
  jobId: string;
  webhookUrl: string;
  status: WebhookJobStatus;
  deliveryStatus: WebhookJobStatus;
  createdAt: string;
  completedAt?: string;
  attempts: number;
  maxRetries: number;
  errorMessage?: string;
  nextRetryAt?: string;
  result?: SimulateResult;
}

export interface RetrySimulationJobResult {
  jobId: string;
  status: WebhookJobStatus;
  deliveryStatus: WebhookJobStatus;
  message: string;
}

export interface CacheInvalidationResult {
  message: string;
  backend: string;
}

export interface ContractCacheInvalidationResult {
  success: boolean;
  purgedKeysCount: number;
}

export interface RpcEndpointStatus {
  network: string;
  url: string;
  requests: number;
  errors: number;
  totalLatencyMs?: number;
  avgLatencyMs?: number;
  circuitStatus: string;
}

export interface NetworkOption {
  network?: Network;
}

export interface ValidateResult {
  valid: boolean;
  error?: string;
  code?: string;
  network?: Network;
  operationCount?: number;
  [key: string]: unknown;
}

export interface RestoreResult {
  needsRestore: boolean;
  restoreXdr?: string;
  fee?: string;
  minResourceFee?: string;
  [key: string]: unknown;
}

export interface DryRunOperation {
  type: string;
  [key: string]: unknown;
}

export interface DryRunResult {
  success: boolean;
  dryRun: boolean;
  network: Network;
  operations: DryRunOperation[];
  [key: string]: unknown;
}

export interface ContractTtlResult {
  contractId: string;
  network: Network;
  liveUntilLedger: number | null;
  currentLedger?: number;
  expiresInLedgers?: number | null;
  [key: string]: unknown;
}

export interface DecodeBatchItem {
  xdr: string;
  type?: XdrType;
  id?: string | number;
}

export interface DecodeBatchItemResult {
  id?: string | number;
  success: boolean;
  decoded?: unknown;
  error?: string;
}

export interface DecodeBatchResult {
  success: boolean;
  results: DecodeBatchItemResult[];
}

export interface NetworkStatusResult {
  network: Network;
  latestLedger?: number;
  protocolVersion?: number;
  [key: string]: unknown;
}

export type AllNetworkStatusResult = Partial<
  Record<Network, NetworkStatusResult>
>;

export interface SupportedNetworksResult {
  networks: Network[];
  [key: string]: unknown;
}

export interface SimulateHistoryOptions {
  limit?: number;
  offset?: number;
  status?: string;
}

export interface SimulateHistoryEntry {
  id?: string;
  xdr?: string;
  network?: Network;
  success: boolean;
  simulatedAt: string;
  [key: string]: unknown;
}

export interface SimulateHistoryResult {
  entries: SimulateHistoryEntry[];
  total?: number;
  [key: string]: unknown;
}

export interface HealthStatus {
  status: string;
  timestamp?: string;
  [key: string]: unknown;
}

export interface ReadinessStatus {
  status: string;
  checks?: Record<string, unknown>;
  timestamp?: string;
  [key: string]: unknown;
}

export interface DependentTx {
  xdr: string;
  dependsOn?: number[];
}

export interface DependentBatchItem extends SimulateResult {
  index: number;
  tier?: number;
}

export interface DependentBatchExecutionTier {
  tier: number;
  indices: number[];
}

export interface DependentBatchResult {
  results: DependentBatchItem[];
  tiers?: DependentBatchExecutionTier[];
  [key: string]: unknown;
}

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: string | number;
  method: string;
  params?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface BatchStreamOptions {
  network?: Network;
  signal?: AbortSignal;
}

export interface BatchStreamProgressData {
  completed: number;
  total: number;
  [key: string]: unknown;
}

export interface BatchStreamResultData extends SimulateResult {
  index: number;
}

export interface BatchStreamCompleteData {
  total: number;
  succeeded?: number;
  failed?: number;
  [key: string]: unknown;
}

export interface BatchStreamProgressEvent {
  type: "progress";
  data: BatchStreamProgressData;
}

export interface BatchStreamResultEvent {
  type: "result";
  data: BatchStreamResultData;
}

export interface BatchStreamCompleteEvent {
  type: "complete";
  data: BatchStreamCompleteData;
}

export type BatchStreamEvent =
  | BatchStreamProgressEvent
  | BatchStreamResultEvent
  | BatchStreamCompleteEvent
  | { type: string; data: unknown };

export type WsChannel = "network_status";

export interface WsLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  ping?(): void;
  on?(event: string, listener: (...args: unknown[]) => void): void;
  addEventListener?(
    event: string,
    listener: (...args: unknown[]) => void,
  ): void;
  removeEventListener?(
    event: string,
    listener: (...args: unknown[]) => void,
  ): void;
  onopen?: ((event: unknown) => void) | null;
  onmessage?: ((event: { data: unknown }) => void) | null;
  onerror?: ((event: unknown) => void) | null;
  onclose?: ((event: { code?: number; reason?: string }) => void) | null;
}

export type WsConstructor = new (
  url: string,
  optionsOrProtocols?: string | string[] | Record<string, unknown>,
  options?: Record<string, unknown>,
) => WsLike;

export interface WsClientConfig {
  url?: string;
  apiKey?: string;
  token?: string;
  headers?: Record<string, string>;
  WebSocket?: WsConstructor;
  requestTimeoutMs?: number;
  reconnect?: boolean;
  reconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
  maxReconnectAttempts?: number;
  heartbeatIntervalMs?: number;
}

export interface WsSubscribedMessage {
  type: "subscribed";
  channel: WsChannel;
}

export interface WsUnsubscribedMessage {
  type: "unsubscribed";
  channel: WsChannel;
}

export interface WsSimulationResultMessage extends SimulateResult {
  type: "simulation_result";
  id?: string | number;
}

export interface WsSimulationErrorMessage {
  type: "simulation_error";
  code?: string;
  error: string;
  id?: string | number;
}

export interface WsNetworkStatusMessage extends NetworkStatusResult {
  type: "network_status";
}

export interface WsErrorMessage {
  type: "error";
  message: string;
  code?: string;
  id?: string | number;
}

export type WsServerMessage =
  | WsSubscribedMessage
  | WsUnsubscribedMessage
  | WsSimulationResultMessage
  | WsSimulationErrorMessage
  | WsNetworkStatusMessage
  | WsErrorMessage;
