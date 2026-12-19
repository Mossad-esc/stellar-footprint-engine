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
from typing import Any, Dict, Iterator, List, Literal, Optional, Union

import httpx

from ._sse import SseFrameParser
from .exceptions import StellarFootprintError, ServiceError
from .models import (
    BatchStreamEvent,
    FeeEstimate,
    Footprint,
    FootprintDiff,
    FootprintInput,
    FootprintKeys,
    Network,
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

    def simulate_batch_stream(
        self,
        xdrs: List[str],
        network: Optional[Network] = None,
    ) -> Iterator[BatchStreamEvent]:
        """
        Stream batch simulation progress and results via Server-Sent Events
        (``GET /api/v1/simulate/batch/stream``).
        """
        params: Dict[str, str] = {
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

    def decode(self, xdr: str, xdr_type: str = "TransactionEnvelope") -> Any:
        """
        Decode an XDR string to a human-readable Python dict.

        Parameters
        ----------
        xdr:      Base64-encoded XDR string.
        xdr_type: XDR type hint (e.g. ``"TransactionEnvelope"``, ``"LedgerKey"``).
        """
        params = {"xdr": xdr, "type": xdr_type}
        return self._get("/api/v1/decode", params)

    def diff(
        self,
        before: Union[str, FootprintInput, Dict[str, List[str]]],
        after: Union[str, FootprintInput, Dict[str, List[str]]],
        network: Optional[Network] = None,
        format: Literal["json", "markdown"] = "json",
    ) -> Union[FootprintDiff, str]:
        """
        Compare two footprints (either :class:`FootprintInput` / dict objects
        or transaction XDR strings, which are simulated first to extract their
        footprints).
        """
        payload: Dict[str, Any] = {
            "before": self._resolve_footprint_input(before, network),
            "after": self._resolve_footprint_input(after, network),
        }
        path = (
            "/api/v1/footprint/diff?format=markdown"
            if format == "markdown"
            else "/api/v1/footprint/diff"
        )
        if format == "markdown":
            try:
                resp = self._client.post(path, json=payload)
            except httpx.RequestError as exc:
                raise StellarFootprintError(f"HTTP request failed: {exc}") from exc
            if resp.status_code >= 400:
                self._unwrap(resp)
            return resp.text

        data = self._post(path, payload)
        return FootprintDiff.model_validate(data)

    def _resolve_footprint_input(
        self,
        value: Union[str, FootprintKeys, Dict[str, List[str]]],
        network: Optional[Network] = None,
    ) -> Dict[str, List[str]]:
        if isinstance(value, FootprintKeys):
            return {"readOnly": value.read_only, "readWrite": value.read_write}
        if isinstance(value, dict):
            return {
                "readOnly": list(value.get("readOnly") or value.get("read_only") or []),
                "readWrite": list(value.get("readWrite") or value.get("read_write") or []),
            }

        sim = self.simulate(value, network=network)
        if sim.raw_footprint is not None:
            return {
                "readOnly": sim.raw_footprint.read_only,
                "readWrite": sim.raw_footprint.read_write,
            }
        if sim.footprint is not None:
            return {
                "readOnly": [entry.xdr for entry in sim.footprint.read_only],
                "readWrite": [entry.xdr for entry in sim.footprint.read_write],
            }
        raise StellarFootprintError(
            sim.error or "Unable to extract footprint from transaction XDR"
        )

    def health(self) -> Dict[str, Any]:
        """Return the service health status."""
        resp = self._client.get("/api/v1/health")
        resp.raise_for_status()
        return resp.json()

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
        if isinstance(body, dict) and "data" in body:
            if not body.get("success", True):
                raise ServiceError(
                    body.get("error") or "Service returned success=false",
                    status_code=resp.status_code,
                    body=body,
                )
            return body["data"]

        return body
