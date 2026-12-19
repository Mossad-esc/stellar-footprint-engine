"""
Pydantic data models for the Stellar Footprint Engine Python SDK.

These models mirror the TypeScript interfaces defined in src/types.ts and
src/services/simulator.ts so that callers receive fully-typed objects rather
than raw dictionaries.
"""

from __future__ import annotations

from enum import Enum
from typing import Any, Dict, List, Optional, Union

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
    issuer: Optional[str] = None


class TtlInfo(BaseModel):
    """Time-to-live information for a ledger entry."""

    live_until_ledger: Optional[int] = Field(None, alias="liveUntilLedger")
    expires_in_ledgers: Optional[int] = Field(None, alias="expiresInLedgers")
    requires_extension: Optional[bool] = Field(None, alias="requiresExtension")
    requires_restore: Optional[bool] = Field(None, alias="requiresRestore")

    model_config = {"populate_by_name": True}


class TtlExtensionRecommendation(BaseModel):
    """Suggested TTL extension for entries approaching expiry."""

    extend_to: int = Field(..., alias="extendTo")
    entries: List[str]
    restore_first: bool = Field(..., alias="restoreFirst")

    model_config = {"populate_by_name": True}


class StorageStats(BaseModel):
    count: int
    estimated_size_bytes: int = Field(..., alias="estimatedSizeBytes")
    read_only: List[str] = Field(..., alias="readOnly")
    read_write: List[str] = Field(..., alias="readWrite")

    model_config = {"populate_by_name": True}


class FootprintBreakdown(BaseModel):
    contract_code: Optional[StorageStats] = Field(None, alias="contractCode")
    contract_instance: Optional[StorageStats] = Field(None, alias="contractInstance")
    persistent_data: Optional[StorageStats] = Field(None, alias="persistentData")
    temporary_data: Optional[StorageStats] = Field(None, alias="temporaryData")

    model_config = {"populate_by_name": True}


class FootprintStats(BaseModel):
    read_only_count: int = Field(..., alias="readOnlyCount")
    read_write_count: int = Field(..., alias="readWriteCount")
    total_entries: int = Field(..., alias="totalEntries")
    read_only_size_bytes: int = Field(..., alias="readOnlySizeBytes")
    read_write_size_bytes: int = Field(..., alias="readWriteSizeBytes")
    estimated_size_bytes: int = Field(..., alias="estimatedSizeBytes")
    is_sac: bool = Field(..., alias="isSAC")
    asset_info: Optional[AssetInfo] = Field(None, alias="assetInfo")
    breakdown: Optional[FootprintBreakdown] = None

    model_config = {"populate_by_name": True}


class FootprintEntry(BaseModel):
    """A single ledger key in a transaction footprint."""

    xdr: str
    type: Optional[str] = None
    contract_id: Optional[str] = Field(None, alias="contractId")
    ttl_info: Optional[TtlInfo] = Field(None, alias="ttlInfo")

    model_config = {"populate_by_name": True}


class Footprint(BaseModel):
    read_only: List[FootprintEntry] = Field(default_factory=list, alias="readOnly")
    read_write: List[FootprintEntry] = Field(default_factory=list, alias="readWrite")
    breakdown: Optional[FootprintBreakdown] = None

    model_config = {"populate_by_name": True}


class ContractInvocation(BaseModel):
    contract_id: str = Field(..., alias="contractId")
    is_contract_creation: Optional[bool] = Field(None, alias="isContractCreation")
    function_name: str = Field(..., alias="functionName")
    args: List[str]
    arg_types: Optional[List[str]] = Field(None, alias="argTypes")

    model_config = {"populate_by_name": True}


class AuthEntry(BaseModel):
    contract_id: str = Field(..., alias="contractId")
    function_name: str = Field(..., alias="functionName")
    xdr: str
    authorizer: Optional[str] = None
    credentials_type: Optional[str] = Field(None, alias="credentialsType")

    model_config = {"populate_by_name": True}


class ContractEvent(BaseModel):
    type: str
    contract_id: str = Field(..., alias="contractId")
    topics: List[str]
    data: str

    model_config = {"populate_by_name": True}


class SimulationCost(BaseModel):
    cpu_insns: str = Field(..., alias="cpuInsns")
    mem_bytes: str = Field(..., alias="memBytes")
    ttl_extension: Optional[TtlExtensionRecommendation] = Field(None, alias="ttlExtension")

    model_config = {"populate_by_name": True}


class SacContract(BaseModel):
    contract_id: str = Field(..., alias="contractId")
    is_sac: bool = Field(True, alias="isSAC")
    asset_info: Optional[AssetInfo] = Field(None, alias="assetInfo")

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
    simulated_at: Optional[str] = Field(None, alias="simulatedAt")
    footprint: Optional[Footprint] = None
    contracts: Optional[List[str]] = None
    contract_type: Optional[ContractType] = Field(None, alias="contractType")
    is_sac: Optional[bool] = Field(None, alias="isSAC")
    asset_info: Optional[AssetInfo] = Field(None, alias="assetInfo")
    sac_contracts: Optional[List[SacContract]] = Field(None, alias="sacContracts")
    ttl: Optional[Dict[str, TtlInfo]] = None
    ttl_warnings: Optional[List[str]] = Field(None, alias="ttlWarnings")
    optimized: Optional[bool] = None
    footprint_stats: Optional[FootprintStats] = Field(None, alias="footprintStats")
    invocation: Optional[ContractInvocation] = None
    auth_entries: Optional[List[AuthEntry]] = Field(None, alias="authEntries")
    events: Optional[List[ContractEvent]] = None
    cost: Optional[SimulationCost] = None
    resource_fee: Optional[str] = Field(None, alias="resourceFee")
    error: Optional[str] = None
    contract_id: Optional[str] = Field(None, alias="contractId")
    required_signers: Optional[List[str]] = Field(None, alias="requiredSigners")
    threshold: Optional[int] = None
    cache_hit: Optional[bool] = Field(None, alias="cacheHit")
    warnings: Optional[List[str]] = None

    model_config = {"populate_by_name": True}


class FeeBreakdownDetail(BaseModel):
    base_fee: str = Field(..., alias="baseFee")
    write_fee: str = Field(..., alias="writeFee")
    refundable_fee: str = Field(..., alias="refundableFee")
    other_resource_fee: str = Field(..., alias="otherResourceFee")

    model_config = {"populate_by_name": True}


class FeeEstimate(BaseModel):
    """
    Fee estimate returned by ``POST /api/v1/estimate-fee`` or the
    ``GET /api/v1/simulate/cost-breakdown`` endpoint.
    """

    base_fee: str = Field(..., alias="baseFee")
    resource_fee: str = Field(..., alias="resourceFee")
    total_fee: str = Field(..., alias="totalFee")
    fee_in_xlm: str = Field(..., alias="feeInXLM")
    operation_type: Optional[str] = Field(None, alias="operationType")
    breakdown: Optional[FeeBreakdownDetail] = None

    model_config = {"populate_by_name": True}


class FootprintInput(BaseModel):
    read_only: List[str] = Field(default_factory=list, alias="readOnly")
    read_write: List[str] = Field(default_factory=list, alias="readWrite")

    model_config = {"populate_by_name": True}


class FootprintDiff(BaseModel):
    """
    Result of comparing two transaction footprints via
    ``POST /api/v1/footprint/diff``.
    """

    added: Optional[Union[Footprint, FootprintInput]] = None
    removed: Optional[Union[Footprint, FootprintInput]] = None
    moved: Optional[Dict[str, List[FootprintEntry]]] = None
    unchanged: Optional[Union[Footprint, FootprintInput]] = None


class ValidateResult(BaseModel):
    valid: bool
    errors: List[str] = Field(default_factory=list)
    warnings: List[str] = Field(default_factory=list)
    network: str


class RestoreResult(BaseModel):
    needs_restore: bool = Field(..., alias="needsRestore")
    restore_xdr: Optional[str] = Field(None, alias="restoreXdr")
    fee: Optional[str] = None
    resource_fee: Optional[str] = Field(None, alias="resourceFee")

    model_config = {"populate_by_name": True}


class DryRunOperation(BaseModel):
    type: str
    source: Optional[str] = None
    invocation: Optional[ContractInvocation] = None
    auth_entries: Optional[List[AuthEntry]] = Field(None, alias="authEntries")
    required_signers: Optional[List[str]] = Field(None, alias="requiredSigners")

    model_config = {"populate_by_name": True}


class DryRunResult(BaseModel):
    dry_run: bool = Field(..., alias="dryRun")
    network: str
    source_account: str = Field(..., alias="sourceAccount")
    sequence: str
    operation_count: int = Field(..., alias="operationCount")
    operations: List[DryRunOperation] = Field(default_factory=list)

    model_config = {"populate_by_name": True}


class ContractTtlResult(BaseModel):
    contract_id: str = Field(..., alias="contractId")
    network: str
    live_until_ledger: int = Field(..., alias="liveUntilLedger")
    remaining_ledgers: int = Field(..., alias="remainingLedgers")
    estimated_expiration_date: Optional[str] = Field(None, alias="estimatedExpirationDate")
    current_ledger: int = Field(..., alias="currentLedger")

    model_config = {"populate_by_name": True}


class DecodeBatchItem(BaseModel):
    id: Optional[str] = None
    xdr: str
    type: str = "transaction"


class DecodeBatchItemResult(BaseModel):
    id: Optional[str] = None
    success: bool
    decoded: Optional[Any] = None
    error: Optional[str] = None


class DecodeBatchResult(BaseModel):
    success: bool
    results: List[DecodeBatchItemResult] = Field(default_factory=list)


class NetworkStatusResult(BaseModel):
    ledger: int
    base_fee: str = Field(..., alias="baseFee")
    network_passphrase: str = Field(..., alias="networkPassphrase")
    rpc_latency_ms: int = Field(..., alias="rpcLatencyMs")

    model_config = {"populate_by_name": True}


class SupportedNetworksResult(BaseModel):
    success: bool
    networks: List[str] = Field(default_factory=list)


class SimulateHistoryEntry(BaseModel):
    timestamp: str
    network: str
    success: bool
    read_only_count: int = Field(..., alias="readOnlyCount")
    read_write_count: int = Field(..., alias="readWriteCount")

    model_config = {"populate_by_name": True}


class SimulateHistoryResult(BaseModel):
    page: int
    limit: int
    total: int
    has_more: bool = Field(..., alias="hasMore")
    data: List[SimulateHistoryEntry] = Field(default_factory=list)

    model_config = {"populate_by_name": True}


class HealthStatus(BaseModel):
    status: str
    uptime: float
    version: str
    timestamp: str


class ReadinessCheck(BaseModel):
    status: str
    details: Optional[Any] = None


class ReadinessStatus(BaseModel):
    status: str
    checks: Dict[str, ReadinessCheck] = Field(default_factory=dict)
    timestamp: str


class BatchTransactionInput(BaseModel):
    xdr: str
    ledger_sequence: Optional[int] = Field(None, alias="ledgerSequence")

    model_config = {"populate_by_name": True}


class BatchSimulateItem(SimulationResult):
    index: int


class BatchSimulateResult(BaseModel):
    results: List[BatchSimulateItem] = Field(default_factory=list)


class DependentTx(BaseModel):
    xdr: str
    depends_on: Optional[List[int]] = Field(None, alias="dependsOn")
    ledger_sequence: Optional[int] = Field(None, alias="ledgerSequence")

    model_config = {"populate_by_name": True}


class DependentBatchItem(SimulationResult):
    index: int
    tier: int


class DependentBatchExecutionTier(BaseModel):
    tier: int
    indices: List[int] = Field(default_factory=list)


class DependentBatchResult(BaseModel):
    success: bool
    results: List[DependentBatchItem] = Field(default_factory=list)
    execution_trace: List[DependentBatchExecutionTier] = Field(
        default_factory=list, alias="executionTrace"
    )
    error: Optional[str] = None

    model_config = {"populate_by_name": True}


class ServiceResponse(BaseModel):
    """
    Envelope wrapping all API responses:
    ``{ success: bool, data?: T, error?: string }``
    """

    success: bool
    data: Optional[Any] = None
    error: Optional[str] = None


# Re-export for convenience
__all__ = [
    "Network",
    "StorageCategory",
    "ContractType",
    "XdrType",
    "AssetInfo",
    "TtlInfo",
    "TtlExtensionRecommendation",
    "StorageStats",
    "FootprintBreakdown",
    "FootprintStats",
    "FootprintEntry",
    "Footprint",
    "FootprintInput",
    "ContractInvocation",
    "AuthEntry",
    "ContractEvent",
    "SimulationCost",
    "SacContract",
    "SimulationResult",
    "FeeBreakdownDetail",
    "FeeEstimate",
    "FootprintDiff",
    "ValidateResult",
    "RestoreResult",
    "DryRunOperation",
    "DryRunResult",
    "ContractTtlResult",
    "DecodeBatchItem",
    "DecodeBatchItemResult",
    "DecodeBatchResult",
    "NetworkStatusResult",
    "SupportedNetworksResult",
    "SimulateHistoryEntry",
    "SimulateHistoryResult",
    "HealthStatus",
    "ReadinessCheck",
    "ReadinessStatus",
    "BatchTransactionInput",
    "BatchSimulateItem",
    "BatchSimulateResult",
    "DependentTx",
    "DependentBatchItem",
    "DependentBatchExecutionTier",
    "DependentBatchResult",
    "ServiceResponse",
]
