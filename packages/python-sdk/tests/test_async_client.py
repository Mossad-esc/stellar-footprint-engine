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
    DecodeResult,
    DetailedFeeBreakdown,
    FeeEstimate,
    FootprintDiff,
    SimulationResult,
    XdrType,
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
        diff = await client.diff(xdr1="AAABBB", xdr2="CCCDDD")

    assert isinstance(diff, FootprintDiff)
    assert len(diff.added.read_only) == 1


@respx.mock
async def test_async_decode_returns_decode_result():
    route = respx.get(f"{BASE}/api/v1/decode").mock(
        return_value=httpx.Response(
            200,
            json={
                "success": True,
                "type": "transaction",
                "decoded": {"_fee": 100},
            },
        )
    )

    async with AsyncStellarFootprintClient(base_url=BASE) as client:
        decoded = await client.decode(xdr="AAABBB")

    assert isinstance(decoded, DecodeResult)
    assert decoded.type is XdrType.TRANSACTION
    assert route.calls[0].request.url.params["type"] == "transaction"


@respx.mock
async def test_async_cost_breakdown_returns_detailed_fee_breakdown():
    respx.get(f"{BASE}/api/v1/simulate/cost-breakdown").mock(
        return_value=httpx.Response(
            200,
            json={
                "baseFee": "100",
                "resourceFee": "50000",
                "inclusionFee": "100",
                "totalStroops": "50100",
                "totalXlm": "0.0050100",
                "breakdown": {
                    "cpuFee": "25000",
                    "memoryFee": "15000",
                    "readFee": "5000",
                    "overheadFee": "5000",
                },
            },
        )
    )

    async with AsyncStellarFootprintClient(base_url=BASE) as client:
        breakdown = await client.cost_breakdown(
            cpu_insns="100000", mem_bytes="5000"
        )

    assert isinstance(breakdown, DetailedFeeBreakdown)
    assert breakdown.inclusion_fee == "100"
    assert breakdown.breakdown.memory_fee == "15000"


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
