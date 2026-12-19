"""
Unit tests for StellarFootprintClient (synchronous).

All HTTP calls are intercepted with respx so no live service is required.
"""

import json

import pytest
import respx
import httpx

from stellar_footprint import (
    BatchStreamCompleteEvent,
    BatchStreamProgressEvent,
    BatchStreamResultEvent,
    FootprintInput,
    Network,
    StellarFootprintClient,
    StellarFootprintWsClient,
)
from stellar_footprint.exceptions import ServiceError, StellarFootprintError
from stellar_footprint.models import SimulationResult, FeeEstimate, FootprintDiff


BASE = "http://localhost:3000"

# ─────────────────────────────────────────────────────────────────────────────
# Fixtures
# ─────────────────────────────────────────────────────────────────────────────

SIMULATE_RESPONSE = {
    "success": True,
    "data": {
        "success": True,
        "simulatedAt": "2026-11-21T14:00:00.000Z",
        "footprint": {
            "readOnly": [
                {"xdr": "AAAA", "type": "ContractCode", "contractId": "abc123"},
            ],
            "readWrite": [
                {"xdr": "BBBB", "type": "ContractData", "contractId": "abc123"},
            ],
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
        "cost": {
            "cpuInsns": "1000000",
            "memBytes": "204800",
        },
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
        "operationType": "invoke",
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

DECODE_RESPONSE = {
    "success": True,
    "data": {"type": "TransactionEnvelope", "tx": {"fee": 100}},
}


# ─────────────────────────────────────────────────────────────────────────────
# simulate
# ─────────────────────────────────────────────────────────────────────────────


@respx.mock
def test_simulate_returns_simulation_result():
    respx.post(f"{BASE}/api/v1/simulate").mock(
        return_value=httpx.Response(200, json=SIMULATE_RESPONSE)
    )

    with StellarFootprintClient(base_url=BASE) as client:
        result = client.simulate(xdr="AAABBB", network=Network.TESTNET)

    assert isinstance(result, SimulationResult)
    assert result.success is True
    assert result.cost is not None
    assert result.cost.cpu_insns == "1000000"
    assert result.footprint_stats is not None
    assert result.footprint_stats.total_entries == 2


@respx.mock
def test_simulate_raises_service_error_on_failure():
    respx.post(f"{BASE}/api/v1/simulate").mock(
        return_value=httpx.Response(400, json={"success": False, "error": "Invalid XDR"})
    )

    with StellarFootprintClient(base_url=BASE) as client:
        with pytest.raises(ServiceError) as exc_info:
            client.simulate(xdr="BAD")

    assert "Invalid XDR" in str(exc_info.value)


@respx.mock
def test_simulate_raises_on_connection_error():
    respx.post(f"{BASE}/api/v1/simulate").mock(
        side_effect=httpx.ConnectError("connection refused")
    )

    with StellarFootprintClient(base_url=BASE) as client:
        with pytest.raises(StellarFootprintError):
            client.simulate(xdr="AAABBB")


# ─────────────────────────────────────────────────────────────────────────────
# estimate_fee
# ─────────────────────────────────────────────────────────────────────────────


@respx.mock
def test_estimate_fee_returns_fee_estimate():
    respx.post(f"{BASE}/api/v1/estimate-fee").mock(
        return_value=httpx.Response(200, json=FEE_RESPONSE)
    )

    with StellarFootprintClient(base_url=BASE) as client:
        fee = client.estimate_fee(cpu_insns="1000000", mem_bytes="204800")

    assert isinstance(fee, FeeEstimate)
    assert fee.total_fee == "5000"
    assert fee.fee_in_xlm == "0.0005000"
    assert fee.breakdown is not None
    assert fee.breakdown.write_fee == "2000"


# ─────────────────────────────────────────────────────────────────────────────
# diff
# ─────────────────────────────────────────────────────────────────────────────


@respx.mock
def test_diff_returns_footprint_diff_with_footprint_input():
    route = respx.post(f"{BASE}/api/v1/footprint/diff").mock(
        return_value=httpx.Response(200, json=DIFF_RESPONSE)
    )

    before = FootprintInput(read_only=["AAAA"], read_write=["BBBB"])
    after = FootprintInput(read_only=["CCCC"], read_write=["BBBB"])

    with StellarFootprintClient(base_url=BASE) as client:
        diff = client.diff(before=before, after=after)

    assert route.called
    sent_payload = json.loads(route.calls[0].request.content)
    assert sent_payload == {
        "before": {"readOnly": ["AAAA"], "readWrite": ["BBBB"]},
        "after": {"readOnly": ["CCCC"], "readWrite": ["BBBB"]},
    }
    assert isinstance(diff, FootprintDiff)
    assert diff.added.read_only == ["CCCC"]
    assert diff.removed.read_only == ["AAAA"]
    assert diff.unchanged.read_write == ["BBBB"]


@respx.mock
def test_diff_with_xdrs_and_markdown_format():
    sim_route = respx.post(f"{BASE}/api/v1/simulate").mock(
        return_value=httpx.Response(200, json=SIMULATE_RESPONSE)
    )
    diff_route = respx.post(f"{BASE}/api/v1/footprint/diff?format=markdown").mock(
        return_value=httpx.Response(
            200,
            text="# Footprint Diff\n\nNo changes",
            headers={"content-type": "text/markdown"},
        )
    )

    with StellarFootprintClient(base_url=BASE) as client:
        md = client.diff(before="XDR_1", after="XDR_2", format="markdown")

    assert sim_route.call_count == 2
    assert diff_route.called
    assert isinstance(md, str)
    assert "# Footprint Diff" in md


# ─────────────────────────────────────────────────────────────────────────────
# decode
# ─────────────────────────────────────────────────────────────────────────────


@respx.mock
def test_decode_returns_dict():
    respx.get(f"{BASE}/api/v1/decode").mock(
        return_value=httpx.Response(200, json=DECODE_RESPONSE)
    )

    with StellarFootprintClient(base_url=BASE) as client:
        decoded = client.decode(xdr="AAABBB")

    assert isinstance(decoded, dict)
    assert decoded["type"] == "TransactionEnvelope"


# ─────────────────────────────────────────────────────────────────────────────
# API-key forwarding
# ─────────────────────────────────────────────────────────────────────────────


@respx.mock
def test_api_key_forwarded_in_header():
    route = respx.post(f"{BASE}/api/v1/simulate").mock(
        return_value=httpx.Response(200, json=SIMULATE_RESPONSE)
    )

    with StellarFootprintClient(base_url=BASE, api_key="secret-key") as client:
        client.simulate(xdr="AAABBB")

    assert route.called
    request = route.calls[0].request
    assert request.headers.get("x-api-key") == "secret-key"


# ─────────────────────────────────────────────────────────────────────────────
# simulate_batch_stream (SSE)
# ─────────────────────────────────────────────────────────────────────────────


@respx.mock
def test_simulate_batch_stream_parses_chunked_sse_and_ignores_ping():
    chunks = [
        b": ping\n\nevent: prog",
        b'ress\ndata: {"index": 0, "total": 1, "status": "simulating"}\n\n',
        b': ping\n\nevent: result\ndata: {"index": 0, "success": true, "footprint": null, "cost": null}\n\n',
        b'event: complete\ndata: {"total": 1, "message": "Batch simulation finished"}\n\n',
    ]

    class ChunkedStream(httpx.SyncByteStream):
        def __iter__(self):
            for chunk in chunks:
                yield chunk

    respx.get(f"{BASE}/api/v1/simulate/batch/stream").mock(
        return_value=httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            stream=ChunkedStream(),
        )
    )

    with StellarFootprintClient(base_url=BASE) as client:
        events = list(client.simulate_batch_stream(["XDR1"]))

    assert len(events) == 3
    assert isinstance(events[0], BatchStreamProgressEvent)
    assert events[0].data.index == 0
    assert isinstance(events[1], BatchStreamResultEvent)
    assert events[1].data.success is True
    assert isinstance(events[2], BatchStreamCompleteEvent)
    assert events[2].data.total == 1
