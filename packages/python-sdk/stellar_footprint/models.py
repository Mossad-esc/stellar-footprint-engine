"""
Pydantic data models for the Stellar Footprint Engine Python SDK.

These models mirror the TypeScript interfaces defined in src/types.ts and
src/services/simulator.ts so that callers receive fully-typed objects rather
than raw dictionaries.
"""

from __future__ import annotations

from enum import Enum
from typing import Any, Literal, Union

from pydantic import BaseModel, Field

# ──────────────────────────────────────────────────────────────────────────────
# Enumerations
# ──────────────────────────────────────────────────────────────────────────────


class Network(str, Enum):
    """Stellar network identifiers accepted by the service."""

    TESTNET = "testnet"
    MAINNET = "mainnet"
    FUTURENET = "futurenet"


class StorageCategory(str, Enum):
    CONTRACT_CODE = "contractCode"
    CONTRACT_INSTANCE = "contractInstance"
    PERSISTENT_DATA = "persistentData"
    TEMPORARY_DATA = "temporaryData"


class ContractType(str, Enum):
    TOKEN = "token"
    SAC = "sac"
    UNKNOWN = "unknown"


class XdrType(str, Enum):
    """Supported XDR types for the ``/api/v1/decode`` endpoint."""

    TRANSACTION = "transaction"
    OPERATION = "operation"
    LEDGER_KEY = "ledger_key"
    AUTH_ENTRY = "auth_entry"


# ──────────────────────────────────────────────────────────────────────────────
# Sub-models
# ──────────────────────────────────────────────────────────────────────────────


class AssetInfo(BaseModel):
    """Stellar classic asset information surfaced for SAC contracts."""

    code: str
    issuer: str | None = None


class TtlInfo(BaseModel):
    """Time-to-live information for a ledger entry."""

    live_until_ledger: int | None = Field(None, alias="liveUntilLedger")
    expires_in_ledgers: int | None = Field(None, alias="expiresInLedgers")
    requires_extension: bool | None = Field(None, alias="requiresExtension")
    requires_restore: bool | None = Field(None, alias="requiresRestore")

    model_config = {"populate_by_name": True}


class TtlExtensionRecommendation(BaseModel):
    """Suggested TTL extension for entries approaching expiry."""

    extend_to: int = Field(..., alias="extendTo")
    entries: list[str]
    restore_first: bool = Field(..., alias="restoreFirst")

    model_config = {"populate_by_name": True}


class StorageStats(BaseModel):
    count: int
    estimated_size_bytes: int = Field(..., alias="estimatedSizeBytes")
    read_only: list[str] = Field(..., alias="readOnly")
    read_write: list[str] = Field(..., alias="readWrite")

    model_config = {"populate_by_name": True}


class FootprintBreakdown(BaseModel):
    contract_code: StorageStats | None = Field(None, alias="contractCode")
    contract_instance: StorageStats | None = Field(None, alias="contractInstance")
    persistent_data: StorageStats | None = Field(None, alias="persistentData")
    temporary_data: StorageStats | None = Field(None, alias="temporaryData")

    model_config = {"populate_by_name": True}


class FootprintStats(BaseModel):
    read_only_count: int = Field(..., alias="readOnlyCount")
    read_write_count: int = Field(..., alias="readWriteCount")
    total_entries: int = Field(..., alias="totalEntries")
    read_only_size_bytes: int = Field(..., alias="readOnlySizeBytes")
    read_write_size_bytes: int = Field(..., alias="readWriteSizeBytes")
    estimated_size_bytes: int = Field(..., alias="estimatedSizeBytes")
    is_sac: bool = Field(..., alias="isSAC")
    asset_info: AssetInfo | None = Field(None, alias="assetInfo")
    breakdown: FootprintBreakdown | None = None

    model_config = {"populate_by_name": True}


class FootprintEntry(BaseModel):
    """A single ledger key in a transaction footprint."""

    xdr: str
    type: str | None = None
    contract_id: str | None = Field(None, alias="contractId")
    account_id: str | None = Field(None, alias="accountId")
    durability: str | None = None
    storage_type: str | None = Field(None, alias="storageType")
    key_hash: str | None = Field(None, alias="keyHash")
    is_sac: bool | None = Field(None, alias="isSAC")
    asset_info: AssetInfo | None = Field(None, alias="assetInfo")
    ttl_info: TtlInfo | None = Field(None, alias="ttlInfo")

    model_config = {"populate_by_name": True}


class FootprintInput(BaseModel):
    """Raw footprint ledger key arrays."""

    read_only: list[str] = Field(default_factory=list, alias="readOnly")
    read_write: list[str] = Field(default_factory=list, alias="readWrite")

    model_config = {"populate_by_name": True}


class Footprint(BaseModel):
    read_only: list[FootprintEntry] = Field(default_factory=list, alias="readOnly")
    read_write: list[FootprintEntry] = Field(default_factory=list, alias="readWrite")
    breakdown: FootprintBreakdown | None = None

    model_config = {"populate_by_name": True}


class InterfaceEstimation(BaseModel):
    """Heuristic interface classification for a contract invocation."""

    name: str
    basis: str


class ContractInvocation(BaseModel):
    contract_id: str = Field(..., alias="contractId")
    is_contract_creation: bool | None = Field(None, alias="isContractCreation")
    function_name: str = Field(..., alias="functionName")
    args: list[str]
    arg_types: list[str] | None = Field(None, alias="argTypes")
    interface_estimation: InterfaceEstimation | None = Field(
        None, alias="interfaceEstimation"
    )

    model_config = {"populate_by_name": True}


class AuthorizationInvocation(BaseModel):
    """Recursive Soroban authorization invocation tree."""

    type: str
    invocation: ContractInvocation | None = None
    authorization_level: str = Field(..., alias="authorizationLevel")
    sub_invocations: list[AuthorizationInvocation] = Field(
        default_factory=list, alias="subInvocations"
    )

    model_config = {"populate_by_name": True}


class AuthEntry(BaseModel):
    contract_id: str = Field(..., alias="contractId")
    function_name: str = Field(..., alias="functionName")
    xdr: str
    authorizer: str | None = None
    credentials_type: str | None = Field(None, alias="credentialsType")
    invocation_tree: AuthorizationInvocation | None = Field(
        None, alias="invocationTree"
    )

    model_config = {"populate_by_name": True}


class SignerWeight(BaseModel):
    """Signer public key and weight from an account entry."""

    public_key: str = Field(..., alias="publicKey")
    weight: int | None = None

    model_config = {"populate_by_name": True}


class SignerThresholdReport(BaseModel):
    """Per-authorization-tree signer weight and threshold comparison."""

    invocation_xdr: str = Field(..., alias="invocationXdr")
    account_id: str = Field(..., alias="accountId")
    authorization_level: str = Field(..., alias="authorizationLevel")
    signers: list[SignerWeight] = Field(default_factory=list)
    threshold_required: int | None = Field(None, alias="thresholdRequired")
    total_weight: int | None = Field(None, alias="totalWeight")
    is_sufficient: bool | None = Field(None, alias="isSufficient")

    model_config = {"populate_by_name": True}


class ContractEvent(BaseModel):
    type: str
    contract_id: str = Field(..., alias="contractId")
    topics: list[str]
    data: str

    model_config = {"populate_by_name": True}


class SimulationCost(BaseModel):
    cpu_insns: str = Field(..., alias="cpuInsns")
    mem_bytes: str = Field(..., alias="memBytes")
    ttl_extension: TtlExtensionRecommendation | None = Field(None, alias="ttlExtension")

    model_config = {"populate_by_name": True}


class SacContract(BaseModel):
    contract_id: str = Field(..., alias="contractId")
    is_sac: bool = Field(True, alias="isSAC")
    asset_info: AssetInfo | None = Field(None, alias="assetInfo")

    model_config = {"populate_by_name": True}


# ──────────────────────────────────────────────────────────────────────────────
# Primary result types
# ──────────────────────────────────────────────────────────────────────────────


class SimulationResult(BaseModel):
    """
    Full simulation result returned by ``POST /api/v1/simulate``.

    Every field is optional because the service may omit them on failure or
    when they are not relevant to the transaction type.
    """

    success: bool
    simulated_at: str | None = Field(None, alias="simulatedAt")
    upgraded_from_v0: bool | None = Field(None, alias="upgradedFromV0")
    footprint: Footprint | None = None
    contracts: list[str] | None = None
    contract_type: ContractType | None = Field(None, alias="contractType")
    is_sac: bool | None = Field(None, alias="isSAC")
    asset_info: AssetInfo | None = Field(None, alias="assetInfo")
    sac_contracts: list[SacContract] | None = Field(None, alias="sacContracts")
    ttl: dict[str, TtlInfo] | None = None
    ttl_warnings: list[str] | None = Field(None, alias="ttlWarnings")
    optimized: bool | None = None
    raw_footprint: FootprintInput | None = Field(None, alias="rawFootprint")
    footprint_stats: FootprintStats | None = Field(None, alias="footprintStats")
    invocation: ContractInvocation | None = None
    auth_entries: list[AuthEntry] | None = Field(None, alias="authEntries")
    events: list[ContractEvent] | None = None
    cost: SimulationCost | None = None
    resource_fee: str | None = Field(None, alias="resourceFee")
    error: str | None = None
    code: str | None = None
    contract_id: str | None = Field(None, alias="contractId")
    required_signers: list[str] | None = Field(None, alias="requiredSigners")
    threshold: int | None = None
    signer_threshold_reports: list[SignerThresholdReport] | None = Field(
        None, alias="signerThresholdReports"
    )
    operations: list[SimulationResult] | None = None
    fee_bump: bool | None = Field(None, alias="feeBump")
    diagnostic_events: list[str] | None = Field(None, alias="diagnosticEvents")
    cache_hit: bool | None = Field(None, alias="cacheHit")
    type: str | None = None
    warnings: list[str] | None = None
    accepted: bool | None = None
    job_id: str | None = Field(None, alias="jobId")
    status: str | None = None

    model_config = {"populate_by_name": True}


class FeeBreakdownDetail(BaseModel):
    base_fee: str = Field(..., alias="baseFee")
    write_fee: str = Field(..., alias="writeFee")
    refundable_fee: str = Field(..., alias="refundableFee")
    other_resource_fee: str = Field(..., alias="otherResourceFee")

    model_config = {"populate_by_name": True}


class FeeEstimate(BaseModel):
    """
    Fee estimate returned by ``POST /api/v1/estimate-fee``.
    """

    base_fee: str = Field(..., alias="baseFee")
    resource_fee: str = Field(..., alias="resourceFee")
    total_fee: str = Field(..., alias="totalFee")
    fee_in_xlm: str = Field(..., alias="feeInXLM")
    operation_type: str | None = Field(None, alias="operationType")
    breakdown: FeeBreakdownDetail | None = None

    model_config = {"populate_by_name": True}


class CostBreakdownDetail(BaseModel):
    """Itemized resource fee breakdown returned by ``/api/v1/simulate/cost-breakdown``."""

    cpu_fee: str = Field(..., alias="cpuFee")
    memory_fee: str = Field(..., alias="memoryFee")
    read_fee: str = Field(..., alias="readFee")
    overhead_fee: str = Field(..., alias="overheadFee")

    model_config = {"populate_by_name": True}


class DetailedFeeBreakdown(BaseModel):
    """
    Detailed fee breakdown returned by ``GET /api/v1/simulate/cost-breakdown``.
    """

    base_fee: str = Field(..., alias="baseFee")
    resource_fee: str = Field(..., alias="resourceFee")
    inclusion_fee: str = Field(..., alias="inclusionFee")
    total_stroops: str = Field(..., alias="totalStroops")
    total_xlm: str = Field(..., alias="totalXlm")
    breakdown: CostBreakdownDetail

    model_config = {"populate_by_name": True}


class DecodeResult(BaseModel):
    """Decoded XDR result returned by ``GET /api/v1/decode``."""

    success: bool
    type: XdrType
    decoded: Any | None = None
    error: str | None = None


class FootprintDiff(BaseModel):
    """
    Result of comparing two transaction footprints via
    ``POST /api/v1/footprint/diff``.
    """

    added: FootprintInput | None = None
    removed: FootprintInput | None = None
    unchanged: FootprintInput | None = None


class SimulationJob(BaseModel):
    """Status of an async webhook simulation job."""

    job_id: str = Field(..., alias="jobId")
    webhook_url: str = Field(..., alias="webhookUrl")
    status: str
    delivery_status: str = Field(..., alias="deliveryStatus")
    created_at: str = Field(..., alias="createdAt")
    completed_at: str | None = Field(None, alias="completedAt")
    attempts: int
    max_retries: int = Field(..., alias="maxRetries")
    error_message: str | None = Field(None, alias="errorMessage")
    next_retry_at: str | None = Field(None, alias="nextRetryAt")
    result: SimulationResult | None = None

    model_config = {"populate_by_name": True}


class RetrySimulationJobResult(BaseModel):
    """Result of retrying a dead-lettered webhook simulation job."""

    job_id: str = Field(..., alias="jobId")
    status: str
    delivery_status: str = Field(..., alias="deliveryStatus")
    message: str

    model_config = {"populate_by_name": True}


class CacheInvalidationResult(BaseModel):
    """Result of flushing the entire cache via ``DELETE /api/v1/cache``."""

    message: str
    backend: str


class ContractCacheInvalidationResult(BaseModel):
    """Result of invalidating cache entries for a contract."""

    success: bool
    purged_keys_count: int = Field(..., alias="purgedKeysCount")

    model_config = {"populate_by_name": True}


class RpcEndpointStatus(BaseModel):
    """Live RPC endpoint pool stats and circuit breaker state."""

    network: str
    url: str
    requests: int
    errors: int
    total_latency_ms: int | None = Field(None, alias="totalLatencyMs")
    avg_latency_ms: float | None = Field(None, alias="avgLatencyMs")
    circuit_status: str = Field(..., alias="circuitStatus")

    model_config = {"populate_by_name": True}


class ServiceResponse(BaseModel):
    """
    Envelope wrapping all API responses:
    ``{ success: bool, data?: T, error?: string }``
    """

    success: bool
    data: Any | None = None
    error: str | None = None


class HealthStatus(BaseModel):
    """Response from ``/api/v1/health`` and ``/api/v1/health/live``."""

    model_config = {"extra": "allow"}

    status: str
    uptime: float | None = None
    timestamp: str | None = None


class ReadinessStatus(BaseModel):
    """Response from ``/api/v1/health/ready``."""

    model_config = {"extra": "allow"}

    status: str
    checks: dict[str, Any] = Field(default_factory=dict)
    timestamp: str | None = None


class BatchStreamProgressData(BaseModel):
    """Payload for ``progress`` SSE events."""

    model_config = {"extra": "allow"}

    index: int
    total: int
    status: str


class BatchStreamResultData(BaseModel):
    """Payload for ``result`` SSE events."""

    model_config = {"extra": "allow"}

    index: int
    success: bool
    result: SimulationResult | None = None
    error: str | None = None


class BatchStreamCompleteData(BaseModel):
    """Payload for ``complete`` SSE events."""

    model_config = {"extra": "allow"}

    total: int
    succeeded: int | None = None
    failed: int | None = None


class BatchStreamProgressEvent(BaseModel):
    """SSE progress event."""

    type: Literal["progress"] = "progress"
    data: BatchStreamProgressData


class BatchStreamResultEvent(BaseModel):
    """SSE result event."""

    type: Literal["result"] = "result"
    data: BatchStreamResultData


class BatchStreamCompleteEvent(BaseModel):
    """SSE complete event."""

    type: Literal["complete"] = "complete"
    data: BatchStreamCompleteData


BatchStreamEvent = Union[
    BatchStreamProgressEvent,
    BatchStreamResultEvent,
    BatchStreamCompleteEvent,
]


AuthorizationInvocation.model_rebuild()
SimulationResult.model_rebuild()

# Re-export for convenience
__all__ = [
    "AssetInfo",
    "AuthEntry",
    "AuthorizationInvocation",
    "CacheInvalidationResult",
    "ContractCacheInvalidationResult",
    "ContractEvent",
    "ContractInvocation",
    "ContractType",
    "CostBreakdownDetail",
    "DecodeResult",
    "DetailedFeeBreakdown",
    "FeeBreakdownDetail",
    "FeeEstimate",
    "Footprint",
    "FootprintBreakdown",
    "FootprintDiff",
    "FootprintEntry",
    "FootprintInput",
    "FootprintStats",
    "InterfaceEstimation",
    "Network",
    "RetrySimulationJobResult",
    "RpcEndpointStatus",
    "SacContract",
    "ServiceResponse",
    "SignerThresholdReport",
    "SignerWeight",
    "SimulationCost",
    "SimulationJob",
    "SimulationResult",
    "StorageCategory",
    "StorageStats",
    "TtlExtensionRecommendation",
    "TtlInfo",
    "XdrType",
]
