"""
Unit tests for StellarFootprintClient (synchronous).

All HTTP calls are intercepted with respx so no live service is required.
"""

import pytest
import respx
import httpx

from stellar_footprint import StellarFootprintClient, Network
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
def test_diff_returns_footprint_diff():
    route = respx.post(f"{BASE}/api/v1/footprint/diff").mock(
        return_value=httpx.Response(200, json=DIFF_RESPONSE)
    )

    with StellarFootprintClient(base_url=BASE) as client:
        diff = client.diff(
            before={"readOnly": [], "readWrite": []},
            after={"readOnly": ["CCCC"], "readWrite": []},
        )

    assert route.called
    assert isinstance(diff, FootprintDiff)
    assert diff.added is not None
    assert len(diff.added.read_only) == 1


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
# New REST endpoints (#336)
# ─────────────────────────────────────────────────────────────────────────────


@respx.mock
def test_validate():
    route = respx.post(f"{BASE}/api/v1/validate").mock(
        return_value=httpx.Response(
            200,
            json={
                "success": True,
                "data": {"valid": True, "errors": [], "warnings": [], "network": "testnet"},
            },
        )
    )
    with StellarFootprintClient(base_url=BASE) as client:
        res = client.validate("AAAA", network=Network.TESTNET)
    assert route.called
    assert isinstance(res, ValidateResult)
    assert res.valid is True


@respx.mock
def test_restore():
    route = respx.post(f"{BASE}/api/v1/restore").mock(
        return_value=httpx.Response(
            200,
            json={
                "success": True,
                "data": {"needsRestore": True, "restoreXdr": "RRRR", "fee": "1000"},
            },
        )
    )
    with StellarFootprintClient(base_url=BASE) as client:
        res = client.restore("AAAA", network=Network.MAINNET)
    assert route.called
    assert isinstance(res, RestoreResult)
    assert res.needs_restore is True
    assert res.restore_xdr == "RRRR"


@respx.mock
def test_simulate_dry_run():
    route = respx.post(f"{BASE}/api/v1/simulate/dry-run").mock(
        return_value=httpx.Response(
            200,
            json={
                "dryRun": True,
                "network": "testnet",
                "sourceAccount": "GABC",
                "sequence": "1",
                "operationCount": 1,
                "operations": [{"type": "invokeHostFunction", "source": None}],
            },
        )
    )
    with StellarFootprintClient(base_url=BASE) as client:
        res = client.simulate_dry_run("AAAA")
    assert route.called
    assert isinstance(res, DryRunResult)
    assert res.dry_run is True
    assert res.operation_count == 1


@respx.mock
def test_get_contract_ttl():
    cid = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM"
    route = respx.get(f"{BASE}/api/v1/contract/{cid}/ttl").mock(
        return_value=httpx.Response(
            200,
            json={
                "success": True,
                "data": {
                    "contractId": cid,
                    "network": "testnet",
                    "liveUntilLedger": 500000,
                    "remainingLedgers": 1000,
                    "estimatedExpirationDate": "2026-12-20T00:00:00.000Z",
                    "currentLedger": 499000,
                },
            },
        )
    )
    with StellarFootprintClient(base_url=BASE) as client:
        res = client.get_contract_ttl(cid, network=Network.TESTNET)
    assert route.called
    assert route.calls[0].request.url.params["network"] == "testnet"
    assert isinstance(res, ContractTtlResult)
    assert res.live_until_ledger == 500000


@respx.mock
def test_decode_batch():
    route = respx.post(f"{BASE}/api/v1/decode/batch").mock(
        return_value=httpx.Response(
            200,
            json={
                "success": True,
                "results": [{"id": "1", "success": True, "decoded": {"fee": 100}}],
            },
        )
    )
    with StellarFootprintClient(base_url=BASE) as client:
        res = client.decode_batch([DecodeBatchItem(id="1", xdr="AAAA")])
    assert route.called
    assert isinstance(res, DecodeBatchResult)
    assert len(res.results) == 1


@respx.mock
def test_network_status_and_supported_networks():
    status_route = respx.get(f"{BASE}/api/v1/network/status").mock(
        return_value=httpx.Response(
            200,
            json={
                "success": True,
                "data": {
                    "ledger": 12345,
                    "baseFee": "100",
                    "networkPassphrase": "Test SDF Network ; September 2015",
                    "rpcLatencyMs": 20,
                },
            },
        )
    )
    nets_route = respx.get(f"{BASE}/api/v1/simulate/supported-networks").mock(
        return_value=httpx.Response(
            200, json={"success": True, "networks": ["testnet", "mainnet"]}
        )
    )
    with StellarFootprintClient(base_url=BASE) as client:
        st = client.network_status(Network.TESTNET)
        nets = client.supported_networks()
    assert status_route.called
    assert isinstance(st, NetworkStatusResult)
    assert st.ledger == 12345
    assert nets_route.called
    assert isinstance(nets, SupportedNetworksResult)
    assert nets.networks == ["testnet", "mainnet"]


@respx.mock
def test_simulate_history():
    route = respx.get(f"{BASE}/api/v1/simulate/history").mock(
        return_value=httpx.Response(
            200,
            json={
                "page": 1,
                "limit": 10,
                "total": 1,
                "hasMore": False,
                "data": [
                    {
                        "timestamp": "2026-12-19T00:00:00.000Z",
                        "network": "testnet",
                        "success": True,
                        "readOnlyCount": 1,
                        "readWriteCount": 2,
                    }
                ],
            },
        )
    )
    with StellarFootprintClient(base_url=BASE) as client:
        hist = client.simulate_history(limit=10, offset=0, status="success")
    assert route.called
    assert route.calls[0].request.url.params["limit"] == "10"
    assert isinstance(hist, SimulateHistoryResult)
    assert hist.total == 1
    assert len(hist.data) == 1


@respx.mock
def test_health_live_and_ready():
    live_route = respx.get(f"{BASE}/api/v1/health/live").mock(
        return_value=httpx.Response(
            200,
            json={"status": "ok", "uptime": 12.3, "version": "1.0.0", "timestamp": "2026-12-19T00:00:00Z"},
        )
    )
    ready_route = respx.get(f"{BASE}/api/v1/health/ready").mock(
        return_value=httpx.Response(
            200,
            json={"status": "ready", "checks": {"cache": {"status": "healthy"}}, "timestamp": "2026-12-19T00:00:00Z"},
        )
    )
    with StellarFootprintClient(base_url=BASE) as client:
        live = client.health_live()
        ready = client.health_ready()
    assert live_route.called and isinstance(live, HealthStatus)
    assert ready_route.called and isinstance(ready, ReadinessStatus)


@respx.mock
def test_simulate_batch_and_dag():
    batch_route = respx.post(f"{BASE}/api/v1/simulate/batch").mock(
        return_value=httpx.Response(
            200, json={"results": [{"index": 0, "success": True}]}
        )
    )
    dag_route = respx.post(f"{BASE}/api/v1/simulate/batch/dag").mock(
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
    with StellarFootprintClient(base_url=BASE) as client:
        b_res = client.simulate_batch(["AAAA"])
        d_res = client.simulate_batch_dag([DependentTx(xdr="AAAA")])
    assert batch_route.called and isinstance(b_res, BatchSimulateResult)
    assert dag_route.called and isinstance(d_res, DependentBatchResult)
    assert d_res.execution_trace[0].tier == 0


@respx.mock
def test_remaining_endpoints():
    respx.get(f"{BASE}/api/v1/rpc/status").mock(return_value=httpx.Response(200, json={"success": True}))
    respx.get(f"{BASE}/api/v1/simulate/jobs/j1").mock(return_value=httpx.Response(200, json={"jobId": "j1"}))
    respx.post(f"{BASE}/api/v1/simulate/jobs/j1/retry").mock(return_value=httpx.Response(200, json={"jobId": "j1"}))
    respx.delete(f"{BASE}/api/v1/cache").mock(return_value=httpx.Response(200, json={"success": True}))
    respx.delete(f"{BASE}/api/v1/cache/contract/C1").mock(return_value=httpx.Response(200, json={"success": True}))
    respx.post(f"{BASE}/api/v1/rpc").mock(return_value=httpx.Response(200, json={"jsonrpc": "2.0", "id": 1}))
    respx.get(f"{BASE}/api/v1/openapi.json").mock(return_value=httpx.Response(200, json={"openapi": "3.0.0"}))

    with StellarFootprintClient(base_url=BASE) as client:
        assert client.rpc_status()["success"] is True
        assert client.get_simulation_job("j1")["jobId"] == "j1"
        assert client.retry_simulation_job("j1")["jobId"] == "j1"
        assert client.invalidate_cache()["success"] is True
        assert client.invalidate_contract_cache("C1")["success"] is True
        assert client.rpc_gateway({"jsonrpc": "2.0", "id": 1, "method": "getHealth"})["id"] == 1
        assert client.openapi_spec()["openapi"] == "3.0.0"
