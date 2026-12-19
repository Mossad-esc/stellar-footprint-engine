"""
Unit tests for AsyncStellarFootprintClient.

All HTTP calls are intercepted with respx so no live service is required.
pytest-asyncio's auto mode is configured in pyproject.toml so coroutine tests
run without additional decorators.
"""

import json

import httpx
import pytest
import respx

from stellar_footprint import (
    AsyncStellarFootprintClient,
    DecodeResult,
    DetailedFeeBreakdown,
    Network,
    XdrType,
)
from stellar_footprint.exceptions import ServiceError, StellarFootprintError
from stellar_footprint.models import FeeEstimate, FootprintDiff, SimulationResult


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

DETAILED_FEE_BREAKDOWN_RESPONSE = {
    "baseFee": "100",
    "resourceFee": "4900",
    "inclusionFee": "100",
    "totalStroops": "5000",
    "totalXlm": "0.0005000",
    "breakdown": {
        "cpuFee": "2500",
        "memoryFee": "1200",
        "readFee": "700",
        "overheadFee": "500",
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

DECODE_RESPONSE = {
    "success": True,
    "type": "transaction",
    "decoded": {"tx": {"fee": 100}},
}


@respx.mock
@pytest.mark.parametrize(
    "base_url",
    [
        "http://localhost:3000",
        "http://localhost:3000/",
        "http://localhost:3000/api/v1",
        "http://localhost:3000/api/v1/",
    ],
)
async def test_async_base_url_normalization(base_url):
    route = respx.post("http://localhost:3000/api/v1/simulate").mock(
        return_value=httpx.Response(200, json=SIMULATE_RESPONSE)
    )

    async with AsyncStellarFootprintClient(base_url=base_url) as client:
        result = await client.simulate(xdr="AAABBB")

    assert route.called
    assert result.success is True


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

    async with AsyncStellarFootprintClient(base_url=BASE, retries=0) as client:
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
async def test_async_estimate_fee_restore_and_extend():
    route = respx.post(f"{BASE}/api/v1/estimate-fee").mock(
        return_value=httpx.Response(200, json=FEE_RESPONSE)
    )

    async with AsyncStellarFootprintClient(base_url=BASE) as client:
        await client.estimate_fee(
            operation_type="restore",
            footprint={"readOnly": [], "readWrite": ["KEY1"]},
        )
        await client.estimate_fee(
            operation_type="extend",
            xdr="EXTEND_XDR",
            extend_to=600000,
        )

    restore_body = json.loads(route.calls[0].request.content)
    assert restore_body == {
        "network": "testnet",
        "operationType": "restore",
        "footprint": {"readOnly": [], "readWrite": ["KEY1"]},
    }

    extend_body = json.loads(route.calls[1].request.content)
    assert extend_body == {
        "network": "testnet",
        "operationType": "extend",
        "xdr": "EXTEND_XDR",
        "extendTo": 600000,
    }


@respx.mock
async def test_async_cost_breakdown():
    route = respx.get(f"{BASE}/api/v1/simulate/cost-breakdown").mock(
        return_value=httpx.Response(200, json=DETAILED_FEE_BREAKDOWN_RESPONSE)
    )

    async with AsyncStellarFootprintClient(base_url=BASE) as client:
        breakdown = await client.cost_breakdown(cpu_insns="1000000", mem_bytes="204800")

    assert isinstance(breakdown, DetailedFeeBreakdown)
    assert breakdown.total_stroops == "5000"
    assert breakdown.total_xlm == "0.0005000"
    assert breakdown.breakdown.cpu_fee == "2500"
    assert route.calls[0].request.url.params["cpuInsns"] == "1000000"


@respx.mock
async def test_async_decode_defaults_to_transaction():
    route = respx.get(f"{BASE}/api/v1/decode").mock(
        return_value=httpx.Response(200, json=DECODE_RESPONSE)
    )

    async with AsyncStellarFootprintClient(base_url=BASE) as client:
        decoded = await client.decode(xdr="AAABBB")

    assert isinstance(decoded, DecodeResult)
    assert decoded.success is True
    assert decoded.type == XdrType.TRANSACTION
    assert route.calls[0].request.url.params["type"] == "transaction"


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
async def test_async_api_key_and_idempotency_key_forwarded():
    route = respx.post(f"{BASE}/api/v1/simulate").mock(
        return_value=httpx.Response(200, json=SIMULATE_RESPONSE)
    )

    async with AsyncStellarFootprintClient(base_url=BASE, api_key="async-key") as client:
        await client.simulate(xdr="AAABBB", idempotency_key="async-idem-1")

    assert route.called
    request = route.calls[0].request
    assert request.headers.get("x-api-key") == "async-key"
    assert request.headers.get("Idempotency-Key") == "async-idem-1"


@respx.mock
async def test_async_retries_on_503_and_succeeds(monkeypatch):
    sleeps = []

    async def fake_sleep(seconds):
        sleeps.append(seconds)

    monkeypatch.setattr("stellar_footprint.async_client.asyncio.sleep", fake_sleep)

    route = respx.post(f"{BASE}/api/v1/simulate").mock(
        side_effect=[
            httpx.Response(503, json={"error": "Service unavailable"}),
            httpx.Response(503, json={"error": "Service unavailable"}),
            httpx.Response(200, json=SIMULATE_RESPONSE),
        ]
    )

    async with AsyncStellarFootprintClient(base_url=BASE, retries=2, retry_delay=0.25) as client:
        result = await client.simulate(xdr="AAABBB")

    assert result.success is True
    assert route.call_count == 3
    assert len(sleeps) == 2


@respx.mock
async def test_async_honors_retry_after_on_429(monkeypatch):
    sleeps = []

    async def fake_sleep(seconds):
        sleeps.append(seconds)

    monkeypatch.setattr("stellar_footprint.async_client.asyncio.sleep", fake_sleep)

    route = respx.post(f"{BASE}/api/v1/simulate").mock(
        side_effect=[
            httpx.Response(429, headers={"Retry-After": "2"}, json={"error": "Rate limited"}),
            httpx.Response(200, json=SIMULATE_RESPONSE),
        ]
    )

    async with AsyncStellarFootprintClient(base_url=BASE, retries=2, retry_delay=0.25) as client:
        result = await client.simulate(xdr="AAABBB")

    assert result.success is True
    assert route.call_count == 2
    assert sleeps == [2.0]


@respx.mock
async def test_async_no_retry_on_non_429_4xx(monkeypatch):
    sleeps = []

    async def fake_sleep(seconds):
        sleeps.append(seconds)

    monkeypatch.setattr("stellar_footprint.async_client.asyncio.sleep", fake_sleep)

    route = respx.post(f"{BASE}/api/v1/simulate").mock(
        return_value=httpx.Response(404, json={"success": False, "error": "Not found"})
    )

    async with AsyncStellarFootprintClient(base_url=BASE, retries=2, retry_delay=0.25) as client:
        with pytest.raises(ServiceError) as exc_info:
            await client.simulate(xdr="MISSING")

    assert exc_info.value.status_code == 404
    assert route.call_count == 1
    assert sleeps == []


@respx.mock
async def test_async_health_raises_service_error_on_503(monkeypatch):
    async def fake_sleep(_):
        return None

    monkeypatch.setattr("stellar_footprint.async_client.asyncio.sleep", fake_sleep)

    route = respx.get(f"{BASE}/api/v1/health").mock(
        return_value=httpx.Response(503, json={"error": "Unhealthy"})
    )

    async with AsyncStellarFootprintClient(base_url=BASE, retries=1, retry_delay=0.0) as client:
        with pytest.raises(ServiceError) as exc_info:
            await client.health()

    assert exc_info.value.status_code == 503
    assert route.call_count == 2
