"""
Unit tests for AsyncStellarFootprintClient.

All HTTP calls are intercepted with respx so no live service is required.
pytest-asyncio's auto mode is configured in pyproject.toml so coroutine tests
run without additional decorators.
"""

import asyncio
import json

import pytest
import respx
import httpx

from stellar_footprint import (
    AsyncStellarFootprintClient,
    AsyncStellarFootprintWsClient,
    BatchStreamCompleteEvent,
    BatchStreamProgressEvent,
    BatchStreamResultEvent,
    FootprintInput,
    Network,
)
from stellar_footprint.exceptions import ServiceError, StellarFootprintError
from stellar_footprint.models import SimulationResult, FeeEstimate, FootprintDiff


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
            "readOnly": ["CCCC"],
            "readWrite": [],
        },
        "removed": {"readOnly": ["AAAA"], "readWrite": []},
        "unchanged": {"readOnly": [], "readWrite": ["BBBB"]},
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
    route = respx.post(f"{BASE}/api/v1/footprint/diff").mock(
        return_value=httpx.Response(200, json=DIFF_RESPONSE)
    )

    before = FootprintInput(read_only=["AAAA"], read_write=["BBBB"])
    after = FootprintInput(read_only=["CCCC"], read_write=["BBBB"])

    async with AsyncStellarFootprintClient(base_url=BASE) as client:
        diff = await client.diff(before=before, after=after)

    assert route.called
    assert json.loads(route.calls[0].request.content) == {
        "before": {"readOnly": ["AAAA"], "readWrite": ["BBBB"]},
        "after": {"readOnly": ["CCCC"], "readWrite": ["BBBB"]},
    }
    assert isinstance(diff, FootprintDiff)
    assert diff.added.read_only == ["CCCC"]


@respx.mock
async def test_async_diff_markdown():
    respx.post(f"{BASE}/api/v1/footprint/diff?format=markdown").mock(
        return_value=httpx.Response(200, text="# Diff\n- AAAA")
    )

    before = FootprintInput(read_only=["AAAA"], read_write=[])
    after = FootprintInput(read_only=[], read_write=[])

    async with AsyncStellarFootprintClient(base_url=BASE) as client:
        md = await client.diff(before=before, after=after, format="markdown")

    assert isinstance(md, str)
    assert "# Diff" in md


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
async def test_async_simulate_batch_stream():
    chunks = [
        b": ping\n\n",
        b'event: progress\ndata: {"index": 0, "total": 1, "status": "simulating"}\n\n',
        b'event: result\ndata: {"index": 0, "success": true, "footprint": null, "cost": null}\n\n',
        b'event: complete\ndata: {"total": 1, "message": "Done"}\n\n',
    ]

    class AsyncChunkedStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            for chunk in chunks:
                yield chunk

    respx.get(f"{BASE}/api/v1/simulate/batch/stream").mock(
        return_value=httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            stream=AsyncChunkedStream(),
        )
    )

    async with AsyncStellarFootprintClient(base_url=BASE) as client:
        events = [e async for e in client.simulate_batch_stream(["XDR1"])]

    assert len(events) == 3
    assert isinstance(events[0], BatchStreamProgressEvent)
    assert isinstance(events[1], BatchStreamResultEvent)
    assert isinstance(events[2], BatchStreamCompleteEvent)


async def test_async_ws_subscribe_simulate_correlation_and_close():
    class FakeWs:
        def __init__(self):
            self.sent = []
            self.closed = False
            self._incoming = asyncio.Queue()

        async def send(self, data: str):
            msg = json.loads(data)
            self.sent.append(msg)
            if msg["action"] == "subscribe":
                await self._incoming.put(
                    json.dumps({"type": "subscribed", "channel": msg["channel"]})
                )
            elif msg["action"] == "simulate":
                await self._incoming.put(
                    json.dumps(
                        {
                            "type": "simulation_result",
                            "id": msg["id"],
                            "success": True,
                            "resourceFee": "1234",
                        }
                    )
                )

        async def close(self):
            self.closed = True
            await self._incoming.put(None)

        def __aiter__(self):
            return self

        async def __anext__(self):
            item = await self._incoming.get()
            if item is None:
                raise StopAsyncIteration
            return item

    fake_ws = FakeWs()

    async def fake_connect(url, **kwargs):
        assert url == "ws://localhost:3000/ws"
        assert kwargs["additional_headers"]["x-api-key"] == "ws-key"
        return fake_ws

    async with AsyncStellarFootprintWsClient(
        url="http://localhost:3000",
        api_key="ws-key",
        reconnect=False,
        connect_fn=fake_connect,
    ) as ws:
        await ws.subscribe("network_status")
        res = await ws.simulate("AAA_XDR", network=Network.TESTNET)
        assert res.success is True
        assert res.resource_fee == "1234"

    assert fake_ws.closed is True
