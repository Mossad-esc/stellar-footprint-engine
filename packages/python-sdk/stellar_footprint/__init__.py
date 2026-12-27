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
    CacheInvalidationResult,
    ContractCacheInvalidationResult,
    ContractEvent,
    ContractInvocation,
    ContractType,
    CostBreakdownDetail,
    DecodeResult,
    DetailedFeeBreakdown,
    FeeBreakdownDetail,
    FeeEstimate,
    Footprint,
    FootprintBreakdown,
    FootprintDiff,
    FootprintEntry,
    FootprintInput,
    FootprintStats,
    InterfaceEstimation,
    Network,
    RetrySimulationJobResult,
    RpcEndpointStatus,
    SacContract,
    SignerThresholdReport,
    SignerWeight,
    SimulationCost,
    SimulationJob,
    SimulationResult,
    StorageCategory,
    StorageStats,
    TtlExtensionRecommendation,
    TtlInfo,
    XdrType,
)
from .webhook import verify_webhook_signature, verifyWebhookSignature

__version__ = "1.0.0"

__all__ = [
    "AssetInfo",
    "AsyncStellarFootprintClient",
    "AsyncStellarFootprintWsClient",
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
    # Models
    "Network",
    "RetrySimulationJobResult",
    "RpcEndpointStatus",
    "SacContract",
    "ServiceError",
    "SignerThresholdReport",
    "SignerWeight",
    "SimulationCost",
    "SimulationJob",
    "SimulationResult",
    # Clients
    "StellarFootprintClient",
    # Exceptions
    "StellarFootprintError",
    "StellarFootprintWsClient",
    "StorageCategory",
    "StorageStats",
    "TtlExtensionRecommendation",
    "TtlInfo",
    "XdrType",
    "verifyWebhookSignature",
    # Webhook helpers
    "verify_webhook_signature",
]
