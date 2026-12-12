"""Internal helpers shared by the synchronous and asynchronous clients."""

from __future__ import annotations


def normalize_base_url(url: str) -> str:
    """Strip a trailing ``/`` and an optional ``/api/v1`` suffix from *url*.

    Every request path in this SDK is absolute (for example
    ``/api/v1/simulate``), so a base URL that already ends in ``/api/v1`` (the
    TypeScript SDK default) would otherwise produce
    ``/api/v1/api/v1/simulate``.
    """
    normalized = url.rstrip("/")
    if normalized.endswith("/api/v1"):
        normalized = normalized[: -len("/api/v1")]
    normalized = normalized.rstrip("/")
    return normalized or "/"
