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
import time
from typing import Any, Dict, Optional, Union

import httpx

from ._base import (
    DEFAULT_RETRIES,
    DEFAULT_RETRY_DELAY,
    build_cost_breakdown_params,
    build_decode_params,
    build_diff_payload,
    build_estimate_fee_payload,
    build_headers,
    build_simulate_payload,
    compute_retry_delay,
    is_retryable_status,
    normalize_base_url,
    unwrap_response,
)
from .exceptions import StellarFootprintError
from .models import (
    DecodeResult,
    DetailedFeeBreakdown,
    FeeEstimate,
    Footprint,
    FootprintDiff,
    Network,
    SimulationResult,
    XdrType,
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
        base_url: Optional[str] = None,
        api_key: Optional[str] = None,
        network: Network = Network.TESTNET,
        timeout: float = 30.0,
        retries: int = DEFAULT_RETRIES,
        retry_delay: float = DEFAULT_RETRY_DELAY,
    ) -> None:
        self._base_url = normalize_base_url(base_url)
        self._api_key = api_key or os.environ.get("SFE_API_KEY")
        self.network = network
        self._retries = max(0, retries)
        self._retry_delay = max(0.0, retry_delay)
        self._client = httpx.Client(
            base_url=self._base_url,
            timeout=timeout,
            headers=build_headers(self._api_key),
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
        idempotency_key: Optional[str] = None,
    ) -> SimulationResult:
        """
        Simulate a Soroban transaction XDR.

        Parameters
        ----------
        xdr:             Base64-encoded Soroban transaction XDR envelope.
        network:         Network override (defaults to the client's ``network``).
        idempotency_key: Optional ``Idempotency-Key`` header value.

        Returns
        -------
        :class:`~stellar_footprint.models.SimulationResult`
        """
        payload = build_simulate_payload(xdr, network or self.network)
        data = self._post("/api/v1/simulate", payload, idempotency_key=idempotency_key)
        return SimulationResult.model_validate(data)

    def estimate_fee(
        self,
        cpu_insns: Optional[str] = None,
        mem_bytes: Optional[str] = None,
        network: Optional[Network] = None,
        operation_type: Optional[str] = None,
        footprint: Optional[Union[Footprint, Dict[str, Any]]] = None,
        xdr: Optional[str] = None,
        extend_to: Optional[int] = None,
        idempotency_key: Optional[str] = None,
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
        data = self._post("/api/v1/estimate-fee", payload, idempotency_key=idempotency_key)
        return FeeEstimate.model_validate(data)

    def cost_breakdown(
        self,
        cpu_insns: str,
        mem_bytes: str,
        network: Optional[Network] = None,
    ) -> DetailedFeeBreakdown:
        """
        Fetch the detailed fee/cost breakdown via the GET endpoint.
        """
        params = build_cost_breakdown_params(
            cpu_insns=cpu_insns,
            mem_bytes=mem_bytes,
            network=network or self.network,
        )
        data = self._get("/api/v1/simulate/cost-breakdown", params)
        return DetailedFeeBreakdown.model_validate(data)

    def decode(
        self,
        xdr: str,
        xdr_type: Union[XdrType, str] = XdrType.TRANSACTION,
    ) -> DecodeResult:
        """
        Decode an XDR string to a typed :class:`~stellar_footprint.models.DecodeResult`.

        Parameters
        ----------
        xdr:      Base64-encoded XDR string.
        xdr_type: XDR type (``XdrType.TRANSACTION``, ``XdrType.OPERATION``,
                  ``XdrType.LEDGER_KEY``, or ``XdrType.AUTH_ENTRY``).
        """
        params = build_decode_params(xdr, xdr_type)
        data = self._get("/api/v1/decode", params)
        return DecodeResult.model_validate(data)

    def diff(
        self,
        xdr1: str,
        xdr2: str,
        network: Optional[Network] = None,
        idempotency_key: Optional[str] = None,
    ) -> FootprintDiff:
        """
        Compare the footprints of two transaction XDR strings.
        """
        payload = build_diff_payload(xdr1, xdr2, network or self.network)
        data = self._post("/api/v1/footprint/diff", payload, idempotency_key=idempotency_key)
        return FootprintDiff.model_validate(data)

    def health(self) -> Dict[str, Any]:
        """Return the service health status."""
        return self._get("/api/v1/health")  # type: ignore[no-any-return]

    # ──────────────────────────────────────────────────────────────────────────
    # Internal helpers
    # ──────────────────────────────────────────────────────────────────────────

    def _post(
        self,
        path: str,
        payload: Dict[str, Any],
        idempotency_key: Optional[str] = None,
    ) -> Any:
        return self._request(
            "POST",
            path,
            json=payload,
            idempotency_key=idempotency_key,
        )

    def _get(
        self,
        path: str,
        params: Optional[Dict[str, str]] = None,
    ) -> Any:
        return self._request("GET", path, params=params)

    def _request(
        self,
        method: str,
        path: str,
        *,
        json: Optional[Dict[str, Any]] = None,
        params: Optional[Dict[str, str]] = None,
        idempotency_key: Optional[str] = None,
    ) -> Any:
        headers = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        for attempt in range(self._retries + 1):
            try:
                resp = self._client.request(
                    method,
                    path,
                    json=json,
                    params=params,
                    headers=headers,
                )
            except httpx.RequestError as exc:
                if attempt >= self._retries:
                    raise StellarFootprintError(f"HTTP request failed: {exc}") from exc
                time.sleep(compute_retry_delay(attempt, self._retry_delay))
                continue

            if is_retryable_status(resp.status_code) and attempt < self._retries:
                time.sleep(compute_retry_delay(attempt, self._retry_delay, resp))
                continue

            return unwrap_response(resp)

        raise StellarFootprintError("HTTP request failed after retries")
