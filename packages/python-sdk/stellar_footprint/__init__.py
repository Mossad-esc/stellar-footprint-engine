"""
stellar-footprint — Python SDK for the Stellar Footprint Engine service.

Quick start
-----------

Synchronous::

    from stellar_footprint import StellarFootprintClient, Network

    with StellarFootprintClient(base_url="http://localhost:3000") as client:
        result = client.simulate(xdr="<your XDR>", network=Network.TESTNET)
        print(result.cost)

Asynchronous::

    import asyncio
    from stellar_footprint import AsyncStellarFootprintClient, Network

    async def main():
        async with AsyncStellarFootprintClient() as client:
            result = await client.simulate(xdr="<your XDR>")
            print(result.footprint_stats)

    asyncio.run(main())
"""

from .async_client import AsyncStellarFootprintClient
from .client import StellarFootprintClient
from .exceptions import ServiceError, StellarFootprintError
from .models import (
    AssetInfo,
    AuthEntry,
    BatchSimulateItem,
    BatchSimulateResult,
    BatchTransactionInput,
    ContractEvent,
    ContractInvocation,
    ContractTtlResult,
    ContractType,
    DecodeBatchItem,
    DecodeBatchItemResult,
    DecodeBatchResult,
    DependentBatchExecutionTier,
    DependentBatchItem,
    DependentBatchResult,
    DependentTx,
    DryRunOperation,
    DryRunResult,
    FeeBreakdownDetail,
    FeeEstimate,
    Footprint,
    FootprintBreakdown,
    FootprintDiff,
    FootprintEntry,
    FootprintInput,
    FootprintStats,
    HealthStatus,
    Network,
    NetworkStatusResult,
    ReadinessCheck,
    ReadinessStatus,
    RestoreResult,
    SacContract,
    SimulateHistoryEntry,
    SimulateHistoryResult,
    SimulationCost,
    SimulationResult,
    StorageCategory,
    StorageStats,
    SupportedNetworksResult,
    TtlExtensionRecommendation,
    TtlInfo,
    ValidateResult,
    XdrType,
)

__version__ = "1.0.0"

__all__ = [
    # Clients
    "StellarFootprintClient",
    "AsyncStellarFootprintClient",
    # Exceptions
    "StellarFootprintError",
    "ServiceError",
    # Models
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
]
