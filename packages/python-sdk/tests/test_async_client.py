"""
Unit tests for AsyncStellarFootprintClient.

All HTTP calls are intercepted with respx so no live service is required.
pytest-asyncio's auto mode is configured in pyproject.toml so coroutine tests
run without additional decorators.
"""

import pytest
import respx
import httpx

from stellar_footprint import AsyncStellarFootprintClient, Network
from stellar_footprint.exceptions import ServiceError, StellarFootprintError
from stellar_footprint.models import (
    BatchSimulateResult,
    ContractTtlResult,
    DecodeBatchItem,
    DecodeBatchResult,
    DependentBatchResult,
    DependentTx,
    DryRunResult,
    FeeEstimate,
    FootprintDiff,
    HealthStatus,
    NetworkStatusResult,
    ReadinessStatus,
    RestoreResult,
    SimulateHistoryResult,
    SimulationResult,
    SupportedNetworksResult,
    ValidateResult,
)


BASE = "http://localhost:3000"

SIMULATE_RESPONSE = {
    "success": True,
    "data": {
        "success": True,
        "simulatedAt": "2026-11-21T14:00:00.000Z",
        "footprint": {
            "readOnly": [{"xdr": "AAAA", "type": "ContractCode", "contractId": "abc123"}],
            "readWrite": [{"xdr": "BBBB", "type": "ContractData", "contractId": "abc123"}],
        },
        "footprintStats": {
            "readOnlyCount": 1,
            "readWriteCount": 1,
            "totalEntries": 2,
            "readOnlySizeBytes": 44,
            "readWriteSizeBytes": 44,
            "estimatedSizeBytes": 88,
            "isSAC": False,
        },
        "cost": {"cpuInsns": "1000000", "memBytes": "204800"},
        "resourceFee": "5000",
        "contracts": ["abc123"],
    },
}

FEE_RESPONSE = {
    "success": True,
    "data": {
        "baseFee": "100",
        "resourceFee": "4900",
        "totalFee": "5000",
        "feeInXLM": "0.0005000",
        "breakdown": {
            "baseFee": "100",
            "writeFee": "2000",
            "refundableFee": "1000",
            "otherResourceFee": "1900",
        },
    },
}

DIFF_RESPONSE = {
    "success": True,
    "data": {
        "added": {
            "readOnly": [{"xdr": "CCCC", "type": "ContractCode"}],
            "readWrite": [],
        },
        "removed": {"readOnly": [], "readWrite": []},
        "moved": {"toReadOnly": [], "toReadWrite": []},
        "unchanged": {"readOnly": [], "readWrite": []},
    },
}


@respx.mock
async def test_async_simulate_returns_simulation_result():
    respx.post(f"{BASE}/api/v1/simulate").mock(
        return_value=httpx.Response(200, json=SIMULATE_RESPONSE)
    )

    async with AsyncStellarFootprintClient(base_url=BASE) as client:
        result = await client.simulate(xdr="AAABBB", network=Network.TESTNET)

    assert isinstance(result, SimulationResult)
    assert result.success is True
    assert result.cost.cpu_insns == "1000000"
    assert result.footprint_stats.total_entries == 2


@respx.mock
async def test_async_simulate_raises_service_error():
    respx.post(f"{BASE}/api/v1/simulate").mock(
        return_value=httpx.Response(400, json={"success": False, "error": "Bad XDR"})
    )

    async with AsyncStellarFootprintClient(base_url=BASE) as client:
        with pytest.raises(ServiceError) as exc_info:
            await client.simulate(xdr="BAD")

    assert "Bad XDR" in str(exc_info.value)


@respx.mock
async def test_async_simulate_raises_on_connection_error():
    respx.post(f"{BASE}/api/v1/simulate").mock(
        side_effect=httpx.ConnectError("refused")
    )

    async with AsyncStellarFootprintClient(base_url=BASE) as client:
        with pytest.raises(StellarFootprintError):
            await client.simulate(xdr="AAABBB")


@respx.mock
async def test_async_estimate_fee():
    respx.post(f"{BASE}/api/v1/estimate-fee").mock(
        return_value=httpx.Response(200, json=FEE_RESPONSE)
    )

    async with AsyncStellarFootprintClient(base_url=BASE) as client:
        fee = await client.estimate_fee(cpu_insns="1000000", mem_bytes="204800")

    assert isinstance(fee, FeeEstimate)
    assert fee.total_fee == "5000"


@respx.mock
async def test_async_diff():
    respx.post(f"{BASE}/api/v1/footprint/diff").mock(
        return_value=httpx.Response(200, json=DIFF_RESPONSE)
    )

    async with AsyncStellarFootprintClient(base_url=BASE) as client:
        diff = await client.diff(
            before={"readOnly": [], "readWrite": []},
            after={"readOnly": ["CCCC"], "readWrite": []},
        )

    assert isinstance(diff, FootprintDiff)
    assert len(diff.added.read_only) == 1


@respx.mock
async def test_async_api_key_forwarded():
    route = respx.post(f"{BASE}/api/v1/simulate").mock(
        return_value=httpx.Response(200, json=SIMULATE_RESPONSE)
    )

    async with AsyncStellarFootprintClient(base_url=BASE, api_key="async-key") as client:
        await client.simulate(xdr="AAABBB")

    assert route.called
    request = route.calls[0].request
    assert request.headers.get("x-api-key") == "async-key"


@respx.mock
async def test_async_rest_endpoints_parity():
    cid = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM"
    respx.post(f"{BASE}/api/v1/validate").mock(
        return_value=httpx.Response(
            200,
            json={"success": True, "data": {"valid": True, "errors": [], "warnings": [], "network": "testnet"}},
        )
    )
    respx.post(f"{BASE}/api/v1/restore").mock(
        return_value=httpx.Response(
            200, json={"success": True, "data": {"needsRestore": False}}
        )
    )
    respx.post(f"{BASE}/api/v1/simulate/dry-run").mock(
        return_value=httpx.Response(
            200,
            json={
                "dryRun": True,
                "network": "testnet",
                "sourceAccount": "GABC",
                "sequence": "1",
                "operationCount": 1,
                "operations": [],
            },
        )
    )
    respx.get(f"{BASE}/api/v1/contract/{cid}/ttl").mock(
        return_value=httpx.Response(
            200,
            json={
                "success": True,
                "data": {
                    "contractId": cid,
                    "network": "testnet",
                    "liveUntilLedger": 500000,
                    "remainingLedgers": 1000,
                    "estimatedExpirationDate": None,
                    "currentLedger": 499000,
                },
            },
        )
    )
    respx.post(f"{BASE}/api/v1/decode/batch").mock(
        return_value=httpx.Response(
            200, json={"success": True, "results": [{"success": True, "decoded": {}}]}
        )
    )
    respx.get(f"{BASE}/api/v1/network/status").mock(
        return_value=httpx.Response(
            200,
            json={
                "success": True,
                "data": {"ledger": 10, "baseFee": "100", "networkPassphrase": "test", "rpcLatencyMs": 5},
            },
        )
    )
    respx.get(f"{BASE}/api/v1/simulate/supported-networks").mock(
        return_value=httpx.Response(200, json={"success": True, "networks": ["testnet"]})
    )
    respx.get(f"{BASE}/api/v1/simulate/history").mock(
        return_value=httpx.Response(
            200, json={"page": 1, "limit": 20, "total": 0, "hasMore": False, "data": []}
        )
    )
    respx.get(f"{BASE}/api/v1/health/live").mock(
        return_value=httpx.Response(
            200, json={"status": "ok", "uptime": 1.0, "version": "1.0.0", "timestamp": "2026-12-19T00:00:00Z"}
        )
    )
    respx.get(f"{BASE}/api/v1/health/ready").mock(
        return_value=httpx.Response(
            200, json={"status": "ready", "checks": {}, "timestamp": "2026-12-19T00:00:00Z"}
        )
    )
    respx.post(f"{BASE}/api/v1/simulate/batch").mock(
        return_value=httpx.Response(200, json={"results": [{"index": 0, "success": True}]})
    )
    respx.post(f"{BASE}/api/v1/simulate/batch/dag").mock(
        return_value=httpx.Response(
            200,
            json={
                "success": True,
                "data": {
                    "success": True,
                    "results": [{"index": 0, "tier": 0, "success": True}],
                    "executionTrace": [{"tier": 0, "indices": [0]}],
                },
            },
        )
    )

    async with AsyncStellarFootprintClient(base_url=BASE) as client:
        assert isinstance(await client.validate("AAAA"), ValidateResult)
        assert isinstance(await client.restore("AAAA"), RestoreResult)
        assert isinstance(await client.simulate_dry_run("AAAA"), DryRunResult)
        assert isinstance(await client.get_contract_ttl(cid), ContractTtlResult)
        assert isinstance(await client.decode_batch([DecodeBatchItem(xdr="AAAA")]), DecodeBatchResult)
        assert isinstance(await client.network_status(), NetworkStatusResult)
        assert isinstance(await client.supported_networks(), SupportedNetworksResult)
        assert isinstance(await client.simulate_history(), SimulateHistoryResult)
        assert isinstance(await client.health_live(), HealthStatus)
        assert isinstance(await client.health_ready(), ReadinessStatus)
        assert isinstance(await client.simulate_batch(["AAAA"]), BatchSimulateResult)
        assert isinstance(await client.simulate_batch_dag([DependentTx(xdr="AAAA")]), DependentBatchResult)
