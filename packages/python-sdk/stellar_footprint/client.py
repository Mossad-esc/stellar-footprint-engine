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

import json
import os
from collections.abc import Iterator
from typing import Any, cast

import httpx
from typing_extensions import Self

from ._base import (
    DEFAULT_RETRIES,
    DEFAULT_RETRY_DELAY,
    build_estimate_fee_payload,
    build_headers,
    normalize_base_url,
)
from ._sse import SseFrameParser
from .exceptions import ServiceError, StellarFootprintError
from .models import (
    BatchStreamEvent,
    CacheInvalidationResult,
    ContractCacheInvalidationResult,
    DecodeResult,
    DetailedFeeBreakdown,
    FeeEstimate,
    Footprint,
    FootprintDiff,
    FootprintInput,
    HealthStatus,
    Network,
    ReadinessStatus,
    RetrySimulationJobResult,
    RpcEndpointStatus,
    SimulationJob,
    SimulationResult,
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
    retries:
        Maximum number of retry attempts on transient failures (429, 5xx,
        network/connection errors). Defaults to ``2``.
    retry_delay:
        Base delay in seconds for exponential backoff (default ``0.25``).
    """

    def __init__(
        self,
        base_url: str | None = None,
        api_key: str | None = None,
        network: Network = Network.TESTNET,
        timeout: float = 30.0,
        retries: int = DEFAULT_RETRIES,
        retry_delay: float = DEFAULT_RETRY_DELAY,
        etag_cache: bool = True,
        admin_key: str | None = None,
        bearer_token: str | None = None,
        request_id: str | None = None,
        locale: str | None = None,
    ) -> None:
        self._base_url = normalize_base_url(base_url)
        self._api_key = api_key or os.environ.get("SFE_API_KEY")
        self._admin_key = admin_key or os.environ.get("SFE_ADMIN_KEY")
        self._bearer_token = bearer_token
        self._request_id = request_id
        self._locale = locale
        self._retries = retries
        self._retry_delay = retry_delay
        self.network = network
        self._etag_cache: dict[str, dict[str, Any]] | None = (
            {} if etag_cache else None
        )
        self._client = httpx.Client(
            base_url=self._base_url,
            timeout=timeout,
            headers=build_headers(self._api_key),
        )

    # ──────────────────────────────────────────────────────────────────────────
    # Context manager
    # ──────────────────────────────────────────────────────────────────────────

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *_: object) -> None:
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
        network: Network | None = None,
        webhook_url: str | None = None,
        ledger_sequence: int | None = None,
        request_id: str | None = None,
        locale: str | None = None,
    ) -> SimulationResult:
        """
        Simulate a Soroban transaction XDR.

        Parameters
        ----------
        xdr:             Base64-encoded Soroban transaction XDR envelope.
        network:         Network override (defaults to the client's ``network``).
        webhook_url:     Optional HTTPS webhook URL for async simulation delivery.
        ledger_sequence: Optional ledger sequence override.
        """
        payload: dict[str, Any] = {
            "xdr": xdr,
            "network": (network or self.network).value,
        }
        if webhook_url is not None:
            payload["webhookUrl"] = webhook_url
        if ledger_sequence is not None:
            payload["ledgerSequence"] = ledger_sequence
        data = self._post(
            "/api/v1/simulate",
            payload,
            headers=self._request_headers(request_id=request_id, locale=locale),
        )
        return SimulationResult.model_validate(data)

    def simulate_batch_stream(
        self,
        xdrs: list[str],
        network: Network | None = None,
    ) -> Iterator[BatchStreamEvent]:
        """
        Stream batch simulation progress and results via Server-Sent Events
        (``GET /api/v1/simulate/batch/stream``).
        """
        params: dict[str, str] = {
            "xdrs": json.dumps(xdrs),
            "network": (network or self.network).value,
        }
        parser = SseFrameParser()
        try:
            with self._client.stream(
                "GET",
                "/api/v1/simulate/batch/stream",
                params=params,
                headers={"Accept": "text/event-stream"},
            ) as resp:
                if resp.status_code >= 400:
                    resp.read()
                    self._unwrap(resp)
                for chunk in resp.iter_text():
                    for event in parser.feed(chunk):
                        yield event
                for event in parser.flush():
                    yield event
        except httpx.RequestError as exc:
            raise StellarFootprintError(f"HTTP request failed: {exc}") from exc

    def estimate_fee(
        self,
        cpu_insns: str | None = None,
        mem_bytes: str | None = None,
        network: Network | None = None,
        operation_type: str | None = None,
        footprint: Footprint | dict[str, Any] | None = None,
        xdr: str | None = None,
        extend_to: int | None = None,
        idempotency_key: str | None = None,
        request_id: str | None = None,
        locale: str | None = None,
    ) -> FeeEstimate:
        """
        Request a fee estimate from the service.

        Parameters
        ----------
        cpu_insns:       CPU instruction count as a decimal string (required for ``"invoke"``).
        mem_bytes:       Memory byte count as a decimal string (required for ``"invoke"``).
        network:         Network override.
        operation_type:  ``"invoke"``, ``"restore"``, or ``"extend"``.
        footprint:       Footprint object or ``{"readOnly": [...], "readWrite": [...]}``
                         for ``"restore"`` / ``"extend"`` estimates.
        xdr:             Base64-encoded XDR for ``"restore"`` / ``"extend"`` estimates.
        extend_to:       Target ledger sequence for ``"extend"`` estimates.
        idempotency_key: Optional ``Idempotency-Key`` header value.
        """
        payload = build_estimate_fee_payload(
            network=network or self.network,
            cpu_insns=cpu_insns,
            mem_bytes=mem_bytes,
            operation_type=operation_type,
            footprint=footprint,
            xdr=xdr,
            extend_to=extend_to,
        )
        headers = self._request_headers(request_id=request_id, locale=locale)
        if idempotency_key:
            headers = {**(headers or {}), "Idempotency-Key": idempotency_key}
        data = self._post(
            "/api/v1/estimate-fee",
            payload,
            headers=headers,
        )
        return FeeEstimate.model_validate(data)

    def cost_breakdown(
        self,
        cpu_insns: str,
        mem_bytes: str,
        network: Network | None = None,
        request_id: str | None = None,
        locale: str | None = None,
    ) -> DetailedFeeBreakdown:
        """
        Fetch the detailed fee/cost breakdown via the GET endpoint.
        """
        net = (network or self.network).value
        params = {
            "cpuInsns": cpu_insns,
            "memBytes": mem_bytes,
            "network": net,
        }
        data = self._get(
            "/api/v1/simulate/cost-breakdown",
            params,
            headers=self._request_headers(request_id=request_id, locale=locale),
        )
        return DetailedFeeBreakdown.model_validate(data)

    def decode(
        self,
        xdr: str,
        xdr_type: str = "transaction",
        request_id: str | None = None,
        locale: str | None = None,
    ) -> DecodeResult:
        """
        Decode an XDR string to a typed :class:`~stellar_footprint.models.DecodeResult`.

        Parameters
        ----------
        xdr:      Base64-encoded XDR string.
        xdr_type: XDR type hint (``"transaction"``, ``"operation"``, ``"ledger_key"``, ``"auth_entry"``).
        """
        params = {"xdr": xdr, "type": xdr_type}
        data = self._get(
            "/api/v1/decode",
            params,
            headers=self._request_headers(request_id=request_id, locale=locale),
        )
        return DecodeResult.model_validate(data)

    def diff(
        self,
        before: str | FootprintInput | dict[str, list[str]],
        after: str | FootprintInput | dict[str, list[str]],
        network: Network | None = None,
        request_id: str | None = None,
        locale: str | None = None,
    ) -> FootprintDiff:
        """
        Compare two footprints (either ``FootprintInput``/dicts or transaction XDR strings).
        """
        before_fp = self._resolve_footprint_input(
            before, network=network, request_id=request_id, locale=locale
        )
        after_fp = self._resolve_footprint_input(
            after, network=network, request_id=request_id, locale=locale
        )
        payload: dict[str, Any] = {
            "before": before_fp,
            "after": after_fp,
        }
        data = self._post(
            "/api/v1/footprint/diff",
            payload,
            headers=self._request_headers(request_id=request_id, locale=locale),
        )
        return FootprintDiff.model_validate(data)

    def get_simulation_job(
        self,
        job_id: str,
        request_id: str | None = None,
        locale: str | None = None,
    ) -> SimulationJob:
        """Fetch the status of an async webhook simulation job."""
        data = self._get(
            f"/api/v1/simulate/jobs/{job_id}",
            headers=self._request_headers(request_id=request_id, locale=locale),
        )
        return SimulationJob.model_validate(data)

    def retry_simulation_job(
        self,
        job_id: str,
        request_id: str | None = None,
        locale: str | None = None,
    ) -> RetrySimulationJobResult:
        """Manually redeliver a dead-lettered webhook simulation job."""
        data = self._post(
            f"/api/v1/simulate/jobs/{job_id}/retry",
            headers=self._request_headers(request_id=request_id, locale=locale),
        )
        return RetrySimulationJobResult.model_validate(data)

    def invalidate_cache(
        self,
        request_id: str | None = None,
        locale: str | None = None,
    ) -> CacheInvalidationResult:
        """Flush all cache entries (admin endpoint)."""
        data = self._delete(
            "/api/v1/cache",
            headers=self._request_headers(request_id=request_id, locale=locale),
        )
        return CacheInvalidationResult.model_validate(data)

    def invalidate_contract_cache(
        self,
        contract_id: str,
        request_id: str | None = None,
        locale: str | None = None,
    ) -> ContractCacheInvalidationResult:
        """Invalidate cache entries for a specific contract ID (admin endpoint)."""
        data = self._delete(
            f"/api/v1/cache/contract/{contract_id}",
            headers=self._request_headers(request_id=request_id, locale=locale),
        )
        return ContractCacheInvalidationResult.model_validate(data)

    def get_rpc_status(
        self,
        request_id: str | None = None,
        locale: str | None = None,
    ) -> list[RpcEndpointStatus]:
        """Fetch live RPC pool statistics and circuit breaker states (admin endpoint)."""
        data = self._get(
            "/api/v1/rpc/status",
            headers=self._request_headers(request_id=request_id, locale=locale),
        )
        if isinstance(data, list):
            return [RpcEndpointStatus.model_validate(item) for item in data]
        return []

    def health(self) -> dict[str, Any]:
        """Return the service health status."""
        resp = self._client.get("/api/v1/health")
        resp.raise_for_status()
        return cast(dict[str, Any], resp.json())

    def health_live(self) -> HealthStatus:
        """Kubernetes liveness probe."""
        data = self._get("/api/v1/health/live", {})
        return HealthStatus.model_validate(data)

    def health_ready(self) -> ReadinessStatus:
        """Kubernetes readiness probe."""
        data = self._get("/api/v1/health/ready", {})
        return ReadinessStatus.model_validate(data)

    def rpc_status(self) -> dict[str, Any]:
        """Get live RPC pool stats and circuit breaker state."""
        return cast(dict[str, Any], self._get("/api/v1/rpc/status", {}))

    def rpc_gateway(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Send a JSON-RPC 2.0 request to the RPC gateway."""
        return cast(dict[str, Any], self._post("/api/v1/rpc", payload))

    def openapi_spec(self) -> dict[str, Any]:
        """Fetch the raw OpenAPI specification as JSON."""
        return cast(dict[str, Any], self._get("/api/v1/openapi.json", {}))

    # ──────────────────────────────────────────────────────────────────────────
    # Internal helpers
    # ──────────────────────────────────────────────────────────────────────────

    def _resolve_footprint_input(
        self,
        value: str | FootprintInput | dict[str, list[str]],
        network: Network | None = None,
        request_id: str | None = None,
        locale: str | None = None,
    ) -> dict[str, list[str]]:
        if isinstance(value, FootprintInput):
            return {"readOnly": value.read_only, "readWrite": value.read_write}
        if isinstance(value, dict):
            return {
                "readOnly": value.get("readOnly", value.get("read_only", [])),
                "readWrite": value.get("readWrite", value.get("read_write", [])),
            }
        sim = self.simulate(
            value, network=network, request_id=request_id, locale=locale
        )
        if sim.raw_footprint is not None:
            return {
                "readOnly": sim.raw_footprint.read_only,
                "readWrite": sim.raw_footprint.read_write,
            }
        if sim.footprint is not None:
            return {
                "readOnly": [e.xdr for e in sim.footprint.read_only],
                "readWrite": [e.xdr for e in sim.footprint.read_write],
            }
        raise StellarFootprintError(
            sim.error or "Unable to extract footprint from transaction XDR"
        )

    def _build_headers(self) -> dict[str, str]:
        headers: dict[str, str] = {"Content-Type": "application/json"}
        if self._api_key:
            headers["x-api-key"] = self._api_key
        if self._admin_key:
            headers["x-admin-key"] = self._admin_key
        bearer = self._bearer_token or self._admin_key
        if bearer:
            headers["authorization"] = f"Bearer {bearer}"
        if self._request_id:
            headers["x-request-id"] = self._request_id
        if self._locale:
            headers["accept-language"] = self._locale
        return headers

    def _request_headers(
        self,
        request_id: str | None = None,
        locale: str | None = None,
    ) -> dict[str, str]:
        headers: dict[str, str] = {}
        rid = request_id or self._request_id
        loc = locale or self._locale
        if rid:
            headers["x-request-id"] = rid
        if loc:
            headers["accept-language"] = loc
        return headers

    def _post(
        self,
        path: str,
        payload: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> Any:
        body = payload or {}
        cache_key = (
            f"POST:{path}:{json.dumps(body, sort_keys=True)}"
            if self._etag_cache is not None
            else None
        )
        cached = (
            self._etag_cache.get(cache_key)
            if self._etag_cache is not None and cache_key is not None
            else None
        )
        req_headers: dict[str, str] = {}
        if headers:
            req_headers.update(headers)
        if cached:
            req_headers["If-None-Match"] = cached["etag"]
        try:
            resp = self._client.post(
                path, json=body, headers=req_headers or None
            )
        except httpx.RequestError as exc:
            raise StellarFootprintError(f"HTTP request failed: {exc}") from exc
        result = self._unwrap(resp, cached=cached)
        self._store_etag(cache_key, resp, result)
        return result

    def _get(
        self,
        path: str,
        params: dict[str, str] | None = None,
        headers: dict[str, str] | None = None,
    ) -> Any:
        query = params or {}
        cache_key = (
            f"GET:{path}:{json.dumps(query, sort_keys=True)}"
            if self._etag_cache is not None
            else None
        )
        cached = (
            self._etag_cache.get(cache_key)
            if self._etag_cache is not None and cache_key is not None
            else None
        )
        req_headers: dict[str, str] = {}
        if headers:
            req_headers.update(headers)
        if cached:
            req_headers["If-None-Match"] = cached["etag"]
        try:
            resp = self._client.get(
                path, params=query, headers=req_headers or None
            )
        except httpx.RequestError as exc:
            raise StellarFootprintError(f"HTTP request failed: {exc}") from exc
        result = self._unwrap(resp, cached=cached)
        self._store_etag(cache_key, resp, result)
        return result

    def _store_etag(
        self,
        cache_key: str | None,
        resp: httpx.Response,
        result: Any,
    ) -> None:
        if self._etag_cache is None or cache_key is None:
            return
        if resp.status_code == 200:
            etag = resp.headers.get("etag")
            if etag:
                self._etag_cache[cache_key] = {"etag": etag, "data": result}

    def _delete(
        self,
        path: str,
        headers: dict[str, str] | None = None,
    ) -> Any:
        try:
            resp = self._client.delete(path, headers=headers or None)
        except httpx.RequestError as exc:
            raise StellarFootprintError(f"HTTP request failed: {exc}") from exc
        return self._unwrap(resp)

    @staticmethod
    def _unwrap(
        resp: httpx.Response,
        cached: dict[str, Any] | None = None,
    ) -> Any:
        if resp.status_code == 304:
            if cached is not None:
                return cached["data"]
            raise StellarFootprintError(
                "Received 304 Not Modified with no cached response"
            )

        try:
            body = resp.json()
        except Exception as exc:
            raise StellarFootprintError(
                f"Non-JSON response ({resp.status_code}): {resp.text[:200]}"
            ) from exc

        if resp.status_code >= 400:
            error_msg = (
                (
                    body.get("error")
                    or body.get("detail")
                    or body.get("title")
                    or body.get("message")
                    or f"HTTP {resp.status_code}"
                )
                if isinstance(body, dict)
                else f"HTTP {resp.status_code}"
            )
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
