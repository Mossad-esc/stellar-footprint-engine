"""
Unit tests for StellarFootprintClient (synchronous).

All HTTP calls are intercepted with respx so no live service is required.
"""

import hashlib
import hmac
import json
import time

import httpx
import pytest
import respx

from stellar_footprint import (
    CacheInvalidationResult,
    ContractCacheInvalidationResult,
    FootprintInput,
    Network,
    RetrySimulationJobResult,
    RpcEndpointStatus,
    SimulationJob,
    StellarFootprintClient,
    verify_webhook_signature,
)
from stellar_footprint.exceptions import ServiceError, StellarFootprintError
from stellar_footprint.models import FeeEstimate, FootprintDiff, SimulationResult


BASE = "http://localhost:3000"

# ─────────────────────────────────────────────────────────────────────────────
# Real backend fixtures
# ─────────────────────────────────────────────────────────────────────────────

SIMULATE_RESPONSE = {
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
    "rawFootprint": {
        "readOnly": ["AAAA"],
        "readWrite": ["BBBB"],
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
}

FEE_RESPONSE = {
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
}

DIFF_RESPONSE = {
    "success": True,
    "data": {
        "added": {"readOnly": ["CCCC"], "readWrite": []},
        "removed": {"readOnly": [], "readWrite": []},
        "unchanged": {"readOnly": ["AAAA"], "readWrite": ["BBBB"]},
    },
}

DECODE_RESPONSE = {
    "success": True,
    "type": "transaction",
    "decoded": {"tx": {"fee": 100}},
}

JOB_RESPONSE = {
    "success": True,
    "data": {
        "jobId": "job-123",
        "webhookUrl": "https://example.com/webhook",
        "status": "delivered",
        "deliveryStatus": "delivered",
        "createdAt": "2026-11-21T14:00:00.000Z",
        "completedAt": "2026-11-21T14:00:02.000Z",
        "attempts": 1,
        "maxRetries": 3,
    },
}

RETRY_JOB_RESPONSE = {
    "success": True,
    "data": {
        "jobId": "job-123",
        "status": "pending",
        "deliveryStatus": "pending",
        "message": "Webhook redelivery scheduled",
    },
}

RPC_STATUS_RESPONSE = {
    "success": True,
    "data": [
        {
            "network": "testnet",
            "url": "https://soroban-testnet.stellar.org",
            "requests": 42,
            "errors": 1,
            "totalLatencyMs": 1200,
            "circuitStatus": "CLOSED",
        }
    ],
}


# ─────────────────────────────────────────────────────────────────────────────
# simulate
# ─────────────────────────────────────────────────────────────────────────────


@respx.mock
def test_simulate_returns_simulation_result():
    route = respx.post(f"{BASE}/api/v1/simulate").mock(
        return_value=httpx.Response(200, json=SIMULATE_RESPONSE)
    )

    with StellarFootprintClient(base_url=BASE) as client:
        result = client.simulate(xdr="AAABBB", network=Network.TESTNET)

    assert route.called
    sent = json.loads(route.calls[0].request.content)
    assert sent == {"xdr": "AAABBB", "network": "testnet"}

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
    route = respx.post(f"{BASE}/api/v1/estimate-fee").mock(
        return_value=httpx.Response(200, json=FEE_RESPONSE)
    )

    with StellarFootprintClient(base_url=BASE) as client:
        fee = client.estimate_fee(cpu_insns="1000000", mem_bytes="204800")

    assert route.called
    sent = json.loads(route.calls[0].request.content)
    assert sent == {
        "cpuInsns": "1000000",
        "memBytes": "204800",
        "network": "testnet",
    }

    assert isinstance(fee, FeeEstimate)
    assert fee.total_fee == "5000"
    assert fee.fee_in_xlm == "0.0005000"
    assert fee.breakdown is not None
    assert fee.breakdown.write_fee == "2000"


# ─────────────────────────────────────────────────────────────────────────────
# diff
# ─────────────────────────────────────────────────────────────────────────────


@respx.mock
def test_diff_returns_footprint_diff():
    route = respx.post(f"{BASE}/api/v1/footprint/diff").mock(
        return_value=httpx.Response(200, json=DIFF_RESPONSE)
    )

    before = FootprintInput(read_only=["AAAA"], read_write=["BBBB"])
    after = FootprintInput(read_only=["AAAA", "CCCC"], read_write=["BBBB"])

    with StellarFootprintClient(base_url=BASE) as client:
        diff = client.diff(before=before, after=after)

    assert route.called
    sent = json.loads(route.calls[0].request.content)
    assert sent == {
        "before": {"readOnly": ["AAAA"], "readWrite": ["BBBB"]},
        "after": {"readOnly": ["AAAA", "CCCC"], "readWrite": ["BBBB"]},
    }

    assert isinstance(diff, FootprintDiff)
    assert diff.added is not None
    assert diff.added.read_only == ["CCCC"]


# ─────────────────────────────────────────────────────────────────────────────
# decode
# ─────────────────────────────────────────────────────────────────────────────


@respx.mock
def test_decode_returns_dict():
    route = respx.get(f"{BASE}/api/v1/decode").mock(
        return_value=httpx.Response(200, json=DECODE_RESPONSE)
    )

    with StellarFootprintClient(base_url=BASE) as client:
        decoded = client.decode(xdr="AAABBB")

    assert route.called
    assert route.calls[0].request.url.params["xdr"] == "AAABBB"
    assert route.calls[0].request.url.params["type"] == "transaction"

    assert isinstance(decoded, dict)
    assert decoded["type"] == "transaction"
    assert decoded["decoded"]["tx"]["fee"] == 100


# ─────────────────────────────────────────────────────────────────────────────
# Headers, Admin, Webhook Jobs, and Signature Verification (#355)
# ─────────────────────────────────────────────────────────────────────────────


@respx.mock
def test_api_key_and_correlation_headers_forwarded():
    route = respx.post(f"{BASE}/api/v1/simulate").mock(
        return_value=httpx.Response(200, json=SIMULATE_RESPONSE)
    )

    with StellarFootprintClient(
        base_url=BASE,
        api_key="secret-key",
        request_id="req-default",
        locale="fr-FR",
    ) as client:
        client.simulate(xdr="AAABBB", request_id="req-override")

    assert route.called
    headers = route.calls[0].request.headers
    assert headers.get("x-api-key") == "secret-key"
    assert headers.get("x-request-id") == "req-override"
    assert headers.get("accept-language") == "fr-FR"


@respx.mock
def test_admin_endpoints_send_admin_and_bearer_headers():
    flush_route = respx.delete(f"{BASE}/api/v1/cache").mock(
        return_value=httpx.Response(
            200, json={"message": "Cache invalidated", "backend": "memory"}
        )
    )
    contract_route = respx.delete(f"{BASE}/api/v1/cache/contract/CABC123").mock(
        return_value=httpx.Response(
            200, json={"success": True, "purgedKeysCount": 4}
        )
    )
    rpc_route = respx.get(f"{BASE}/api/v1/rpc/status").mock(
        return_value=httpx.Response(200, json=RPC_STATUS_RESPONSE)
    )

    with StellarFootprintClient(base_url=BASE, admin_key="admin-secret") as client:
        flush_res = client.invalidate_cache()
        contract_res = client.invalidate_contract_cache("CABC123")
        rpc_res = client.get_rpc_status()

    assert isinstance(flush_res, CacheInvalidationResult)
    assert flush_res.backend == "memory"
    assert isinstance(contract_res, ContractCacheInvalidationResult)
    assert contract_res.purged_keys_count == 4
    assert len(rpc_res) == 1
    assert isinstance(rpc_res[0], RpcEndpointStatus)
    assert rpc_res[0].circuit_status == "CLOSED"

    for route in (flush_route, contract_route, rpc_route):
        assert route.called
        headers = route.calls[0].request.headers
        assert headers.get("x-admin-key") == "admin-secret"
        assert headers.get("authorization") == "Bearer admin-secret"


@respx.mock
def test_webhook_job_status_and_retry():
    job_route = respx.get(f"{BASE}/api/v1/simulate/jobs/job-123").mock(
        return_value=httpx.Response(200, json=JOB_RESPONSE)
    )
    retry_route = respx.post(f"{BASE}/api/v1/simulate/jobs/job-123/retry").mock(
        return_value=httpx.Response(200, json=RETRY_JOB_RESPONSE)
    )

    with StellarFootprintClient(base_url=BASE) as client:
        job = client.get_simulation_job("job-123")
        retried = client.retry_simulation_job("job-123")

    assert job_route.called
    assert isinstance(job, SimulationJob)
    assert job.job_id == "job-123"
    assert job.delivery_status == "delivered"

    assert retry_route.called
    assert isinstance(retried, RetrySimulationJobResult)
    assert retried.status == "pending"


def test_verify_webhook_signature():
    secret = "whsec_test_secret"
    payload = '{"jobId":"job-123","status":"completed"}'
    now = int(time.time())
    sig = hmac.new(
        secret.encode("utf-8"),
        f"{now}.{payload}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    header = f"t={now},v1={sig}"

    assert verify_webhook_signature(payload, header, secret) is True
    assert verify_webhook_signature(payload, f"t={now},v1={'0' * 64}", secret) is False
    assert verify_webhook_signature(payload, "malformed", secret) is False

    expired_ts = now - 600
    expired_sig = hmac.new(
        secret.encode("utf-8"),
        f"{expired_ts}.{payload}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    assert (
        verify_webhook_signature(
            payload, f"t={expired_ts},v1={expired_sig}", secret, tolerance_seconds=300
        )
        is False
    )
