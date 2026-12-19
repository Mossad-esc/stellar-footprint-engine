"""
Synchronous HTTP client for the Stellar Footprint Engine service.

Usage::

    from stellar_footprint import StellarFootprintClient, Network

    client = StellarFootprintClient(
        base_url="http://localhost:3000",
        api_key="your-api-key",   # optional
        network=Network.TESTNET,
    )

    result = client.simulate(xdr="AAA...")
    print(result.cost.cpu_insns)

    fee = client.estimate_fee(cpu_insns="1000000", mem_bytes="204800")
    print(fee.fee_in_xlm)
"""

from __future__ import annotations

import os
from typing import Any, Dict, List, Optional, Sequence, Union

import httpx

from .exceptions import StellarFootprintError, ServiceError
from .models import (
    BatchSimulateResult,
    BatchTransactionInput,
    ContractTtlResult,
    DecodeBatchItem,
    DecodeBatchResult,
    DependentBatchResult,
    DependentTx,
    DryRunResult,
    FeeEstimate,
    FootprintDiff,
    FootprintInput,
    HealthStatus,
    Network,
    NetworkStatusResult,
    ReadinessStatus,
    RestoreResult,
    SimulateHistoryResult,
    SimulationResult,
    SupportedNetworksResult,
    ValidateResult,
)


class StellarFootprintClient:
    """
    Thread-safe synchronous client.  A single ``httpx.Client`` is reused across
    calls; call :meth:`close` (or use the client as a context manager) when done.

    Parameters
    ----------
    base_url:
        Base URL of the running Stellar Footprint Engine service.
        Defaults to the ``SFE_BASE_URL`` environment variable or
        ``http://localhost:3000``.
    api_key:
        Value forwarded as the ``x-api-key`` request header.
        Defaults to the ``SFE_API_KEY`` environment variable if set.
    network:
        Default Stellar network for requests that accept a network parameter.
        Defaults to ``Network.TESTNET``.
    timeout:
        Per-request timeout in seconds (default 30).
    """

    def __init__(
        self,
        base_url: Optional[str] = None,
        api_key: Optional[str] = None,
        network: Network = Network.TESTNET,
        timeout: float = 30.0,
    ) -> None:
        self._base_url = (
            base_url
            or os.environ.get("SFE_BASE_URL", "http://localhost:3000")
        ).rstrip("/")
        self._api_key = api_key or os.environ.get("SFE_API_KEY")
        self.network = network
        self._client = httpx.Client(
            base_url=self._base_url,
            timeout=timeout,
            headers=self._build_headers(),
        )

    # ──────────────────────────────────────────────────────────────────────────
    # Context manager
    # ──────────────────────────────────────────────────────────────────────────

    def __enter__(self) -> "StellarFootprintClient":
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()

    def close(self) -> None:
        """Release the underlying connection pool."""
        self._client.close()

    # ──────────────────────────────────────────────────────────────────────────
    # Public API
    # ──────────────────────────────────────────────────────────────────────────

    def simulate(
        self,
        xdr: str,
        network: Optional[Network] = None,
    ) -> SimulationResult:
        """
        Simulate a Soroban transaction XDR.

        Parameters
        ----------
        xdr:    Base64-encoded Soroban transaction XDR envelope.
        network: Network override (defaults to the client's ``network``).

        Returns
        -------
        :class:`~stellar_footprint.models.SimulationResult`
        """
        payload: Dict[str, Any] = {
            "xdr": xdr,
            "network": (network or self.network).value,
        }
        data = self._post("/api/v1/simulate", payload)
        return SimulationResult.model_validate(data)

    def estimate_fee(
        self,
        cpu_insns: str,
        mem_bytes: str,
        network: Optional[Network] = None,
        operation_type: Optional[str] = None,
    ) -> FeeEstimate:
        """
        Request a fee estimate from the service given known resource costs.

        Parameters
        ----------
        cpu_insns:      CPU instruction count as a decimal string.
        mem_bytes:      Memory byte count as a decimal string.
        network:        Network override.
        operation_type: ``"invoke"``, ``"restore"``, or ``"extend"``.
        """
        payload: Dict[str, Any] = {
            "cpuInsns": cpu_insns,
            "memBytes": mem_bytes,
            "network": (network or self.network).value,
        }
        if operation_type:
            payload["operationType"] = operation_type
        data = self._post("/api/v1/estimate-fee", payload)
        return FeeEstimate.model_validate(data)

    def cost_breakdown(
        self,
        cpu_insns: str,
        mem_bytes: str,
        network: Optional[Network] = None,
    ) -> FeeEstimate:
        """
        Fetch the detailed fee/cost breakdown via the GET endpoint.
        """
        net = (network or self.network).value
        params = {
            "cpuInsns": cpu_insns,
            "memBytes": mem_bytes,
            "network": net,
        }
        data = self._get("/api/v1/simulate/cost-breakdown", params)
        return FeeEstimate.model_validate(data)

    def decode(self, xdr: str, xdr_type: str = "transaction") -> Any:
        """
        Decode an XDR string to a human-readable Python dict.

        Parameters
        ----------
        xdr:      Base64-encoded XDR string.
        xdr_type: XDR type hint (``"transaction"``, ``"operation"``, ``"ledger_key"``, ``"auth_entry"``).
        """
        params = {"xdr": xdr, "type": xdr_type}
        return self._get("/api/v1/decode", params)

    def diff(
        self,
        before: Union[FootprintInput, Dict[str, List[str]], str],
        after: Union[FootprintInput, Dict[str, List[str]], str],
        network: Optional[Network] = None,
        output_format: Optional[str] = None,
    ) -> FootprintDiff:
        """
        Compare two footprints (FootprintInput/dict or transaction XDR strings).
        """
        before_fp = self._resolve_footprint_input(before, network)
        after_fp = self._resolve_footprint_input(after, network)
        path = "/api/v1/footprint/diff"
        if output_format == "markdown":
            path = f"{path}?format=markdown"
        payload: Dict[str, Any] = {"before": before_fp, "after": after_fp}
        data = self._post(path, payload)
        return FootprintDiff.model_validate(data)

    def validate(
        self,
        xdr: str,
        network: Optional[Network] = None,
    ) -> ValidateResult:
        """Validate transaction XDR without simulating via RPC."""
        payload: Dict[str, Any] = {
            "xdr": xdr,
            "network": (network or self.network).value,
        }
        data = self._post("/api/v1/validate", payload)
        return ValidateResult.model_validate(data)

    def restore(
        self,
        xdr: str,
        network: Optional[Network] = None,
    ) -> RestoreResult:
        """Build a restoration transaction if archived state restoration is needed."""
        payload: Dict[str, Any] = {
            "xdr": xdr,
            "network": (network or self.network).value,
        }
        data = self._post("/api/v1/restore", payload)
        return RestoreResult.model_validate(data)

    def simulate_dry_run(
        self,
        xdr: str,
        network: Optional[Network] = None,
    ) -> DryRunResult:
        """Parse transaction XDR locally and return metadata without calling RPC."""
        payload: Dict[str, Any] = {
            "xdr": xdr,
            "network": (network or self.network).value,
        }
        data = self._post("/api/v1/simulate/dry-run", payload)
        return DryRunResult.model_validate(data)

    def get_contract_ttl(
        self,
        contract_id: str,
        network: Optional[Network] = None,
    ) -> ContractTtlResult:
        """Fetch TTL information for a Soroban contract instance."""
        params: Dict[str, str] = {"network": (network or self.network).value}
        data = self._get(f"/api/v1/contract/{contract_id}/ttl", params)
        return ContractTtlResult.model_validate(data)

    def decode_batch(
        self,
        items: Sequence[Union[DecodeBatchItem, Dict[str, Any]]],
    ) -> DecodeBatchResult:
        """Decode multiple XDR strings in a single batch request."""
        serialized = [
            item.model_dump(exclude_none=True)
            if isinstance(item, DecodeBatchItem)
            else item
            for item in items
        ]
        data = self._post("/api/v1/decode/batch", {"items": serialized})
        return DecodeBatchResult.model_validate(data)

    def network_status(
        self,
        network: Optional[Union[Network, str]] = None,
    ) -> Union[NetworkStatusResult, Dict[str, Any]]:
        """Get current network status (or all networks when network='all')."""
        net = (
            network.value
            if isinstance(network, Network)
            else (network or self.network.value)
        )
        data = self._get("/api/v1/network/status", {"network": net})
        if net == "all":
            return data
        return NetworkStatusResult.model_validate(data)

    def supported_networks(self) -> SupportedNetworksResult:
        """List networks with configured RPC URLs."""
        data = self._get("/api/v1/simulate/supported-networks", {})
        return SupportedNetworksResult.model_validate(data)

    def simulate_history(
        self,
        limit: Optional[int] = None,
        offset: Optional[int] = None,
        status: Optional[str] = None,
    ) -> SimulateHistoryResult:
        """Fetch recent simulation history for the caller's IP."""
        params: Dict[str, str] = {}
        if limit is not None:
            params["limit"] = str(limit)
        if offset is not None:
            params["offset"] = str(offset)
        if status is not None:
            params["status"] = status
        data = self._get("/api/v1/simulate/history", params)
        return SimulateHistoryResult.model_validate(data)

    def simulate_batch(
        self,
        transactions: Sequence[Union[str, BatchTransactionInput, Dict[str, Any]]],
        network: Optional[Network] = None,
    ) -> BatchSimulateResult:
        """Simulate multiple Soroban transactions in a single batch request."""
        txs = [
            {"xdr": tx}
            if isinstance(tx, str)
            else (
                tx.model_dump(by_alias=True, exclude_none=True)
                if isinstance(tx, BatchTransactionInput)
                else tx
            )
            for tx in transactions
        ]
        payload: Dict[str, Any] = {
            "transactions": txs,
            "network": (network or self.network).value,
        }
        data = self._post("/api/v1/simulate/batch", payload)
        return BatchSimulateResult.model_validate(data)

    def simulate_batch_dag(
        self,
        transactions: Sequence[Union[DependentTx, Dict[str, Any]]],
        network: Optional[Network] = None,
    ) -> DependentBatchResult:
        """Simulate a dependency graph (DAG) of transactions in topological tiers."""
        txs = [
            tx.model_dump(by_alias=True, exclude_none=True)
            if isinstance(tx, DependentTx)
            else tx
            for tx in transactions
        ]
        payload: Dict[str, Any] = {
            "transactions": txs,
            "network": (network or self.network).value,
        }
        data = self._post("/api/v1/simulate/batch/dag", payload)
        return DependentBatchResult.model_validate(data)

    def health(self) -> Dict[str, Any]:
        """Return the service health status."""
        resp = self._client.get("/api/v1/health")
        resp.raise_for_status()
        return resp.json()

    def health_live(self) -> HealthStatus:
        """Kubernetes liveness probe."""
        data = self._get("/api/v1/health/live", {})
        return HealthStatus.model_validate(data)

    def health_ready(self) -> ReadinessStatus:
        """Kubernetes readiness probe."""
        data = self._get("/api/v1/health/ready", {})
        return ReadinessStatus.model_validate(data)

    def rpc_status(self) -> Dict[str, Any]:
        """Get live RPC pool stats and circuit breaker state."""
        return self._get("/api/v1/rpc/status", {})

    def get_simulation_job(self, job_id: str) -> Dict[str, Any]:
        """Inspect an async webhook simulation job by ID."""
        return self._get(f"/api/v1/simulate/jobs/{job_id}", {})

    def retry_simulation_job(self, job_id: str) -> Dict[str, Any]:
        """Manually redeliver a dead-lettered webhook simulation job."""
        return self._post(f"/api/v1/simulate/jobs/{job_id}/retry", {})

    def invalidate_cache(self) -> Dict[str, Any]:
        """Flush all cache entries."""
        return self._delete("/api/v1/cache")

    def invalidate_contract_cache(self, contract_id: str) -> Dict[str, Any]:
        """Invalidate cache entries for a specific contract ID."""
        return self._delete(f"/api/v1/cache/contract/{contract_id}")

    def rpc_gateway(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        """Send a JSON-RPC 2.0 request to the RPC gateway."""
        return self._post("/api/v1/rpc", payload)

    def openapi_spec(self) -> Dict[str, Any]:
        """Fetch the raw OpenAPI specification as JSON."""
        return self._get("/api/v1/openapi.json", {})

    # ──────────────────────────────────────────────────────────────────────────
    # Internal helpers
    # ──────────────────────────────────────────────────────────────────────────

    def _build_headers(self) -> Dict[str, str]:
        headers: Dict[str, str] = {"Content-Type": "application/json"}
        if self._api_key:
            headers["x-api-key"] = self._api_key
        return headers

    def _post(self, path: str, payload: Dict[str, Any]) -> Any:
        try:
            resp = self._client.post(path, json=payload)
        except httpx.RequestError as exc:
            raise StellarFootprintError(f"HTTP request failed: {exc}") from exc
        return self._unwrap(resp)

    def _get(self, path: str, params: Dict[str, str]) -> Any:
        try:
            resp = self._client.get(path, params=params)
        except httpx.RequestError as exc:
            raise StellarFootprintError(f"HTTP request failed: {exc}") from exc
        return self._unwrap(resp)

    def _resolve_footprint_input(
        self,
        value: Union[FootprintInput, Dict[str, List[str]], str],
        network: Optional[Network],
    ) -> Dict[str, List[str]]:
        if isinstance(value, FootprintInput):
            return value.model_dump(by_alias=True)
        if isinstance(value, dict):
            return value
        sim = self.simulate(value, network=network)
        if sim.footprint is None:
            raise StellarFootprintError("Unable to extract footprint from transaction XDR")
        return {
            "readOnly": [e.xdr for e in sim.footprint.read_only],
            "readWrite": [e.xdr for e in sim.footprint.read_write],
        }

    def _delete(self, path: str) -> Any:
        try:
            resp = self._client.delete(path)
        except httpx.RequestError as exc:
            raise StellarFootprintError(f"HTTP request failed: {exc}") from exc
        return self._unwrap(resp)

    @staticmethod
    def _unwrap(resp: httpx.Response) -> Any:
        try:
            body = resp.json()
        except Exception as exc:
            raise StellarFootprintError(
                f"Non-JSON response ({resp.status_code}): {resp.text[:200]}"
            ) from exc

        if resp.status_code >= 400:
            error_msg = (
                body.get("error")
                or body.get("message")
                or f"HTTP {resp.status_code}"
            ) if isinstance(body, dict) else f"HTTP {resp.status_code}"
            raise ServiceError(error_msg, status_code=resp.status_code, body=body)

        # Unwrap the ResponseEnvelope { success, data, error }
        if isinstance(body, dict) and "success" in body and "data" in body:
            if not body.get("success", True):
                raise ServiceError(
                    body.get("error") or "Service returned success=false",
                    status_code=resp.status_code,
                    body=body,
                )
            return body["data"]

        return body
