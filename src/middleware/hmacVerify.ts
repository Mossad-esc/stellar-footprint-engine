import crypto from "crypto";

import { Request, Response, NextFunction } from "express";

import {
  ALLOW_CACHE_FALLBACK as CACHE_ALLOW_CACHE_FALLBACK,
  isCacheFallbackEnabled as cacheIsCacheFallbackEnabled,
  redisClient,
} from "../services/cache";
import { logger } from "../utils/logger";

/**
 * #342 — HMAC-SHA256 signature verification middleware for inbound webhook routes.
 *
 * Expects the caller to send the signature in the `X-Webhook-Signature` header
 * as `sha256=<hex-digest>`. The shared secret is read from the
 * `WEBHOOK_VERIFY_SECRET` environment variable.
 *
 * Returns 401 if the header is missing, the secret is not configured, or the
 * signature does not match.
 */
export const WEBHOOK_SIGNATURE_HEADER = "x-webhook-signature";

/**
 * #86 — Replay attack prevention.
 *
 * Signed requests must also carry a Unix timestamp (seconds) and a unique
 * nonce. Timestamps older than `MAX_TIMESTAMP_DRIFT_SECONDS` are rejected, and
 * nonces are stored in Redis with a TTL so that a replayed request is blocked.
 */
export const REQUEST_TIMESTAMP_HEADER = "x-request-timestamp";
export const REQUEST_NONCE_HEADER = "x-request-nonce";

export const MAX_TIMESTAMP_DRIFT_SECONDS = 300;
export const NONCE_TTL_SECONDS = 600;
export const NONCE_KEY_PREFIX = "nonce:";

/**
 * Nonces are interpolated into a Redis key, so bound their length and
 * charset before use. This rejects oversized keys and keys containing
 * separators or control characters that could confuse downstream tooling.
 */
export const NONCE_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * Upper bound on entries held by the in-memory nonce fallback used when
 * Redis is unavailable but cache fallback is allowed. Oldest entries are
 * evicted first once the bound is reached, after expired entries are pruned.
 */
export const MAX_MEMORY_NONCE_ENTRIES = 10_000;

const memoryNonces = new Map<string, number>();

/** Clear the in-memory nonce fallback. Intended for tests. */
export function clearMemoryNonceStore(): void {
  memoryNonces.clear();
}

/**
 * Whether the bounded in-memory nonce fallback may be used. An explicit
 * `ALLOW_CACHE_FALLBACK` env var set at request time wins; otherwise the
 * value from the cache service is used (which itself defaults to enabled
 * outside production). The cache-service exports are consulted defensively
 * because some consumers mock the cache module without them.
 */
function isCacheFallbackEnabled(): boolean {
  if (process.env.ALLOW_CACHE_FALLBACK !== undefined) {
    return process.env.ALLOW_CACHE_FALLBACK === "true";
  }
  if (typeof cacheIsCacheFallbackEnabled === "function") {
    const result: unknown = cacheIsCacheFallbackEnabled();
    if (typeof result === "boolean") return result;
  }
  if (typeof CACHE_ALLOW_CACHE_FALLBACK === "boolean") {
    return CACHE_ALLOW_CACHE_FALLBACK;
  }
  return process.env.NODE_ENV !== "production";
}

/**
 * Claim a nonce in the in-memory fallback store.
 * Returns true if the nonce was newly claimed, false if it is a replay.
 */
function claimMemoryNonce(nonce: string): boolean {
  const now = Date.now();
  // Prune expired entries so the bound reflects live nonces.
  for (const [key, expiresAt] of memoryNonces) {
    if (expiresAt <= now) memoryNonces.delete(key);
  }
  if (memoryNonces.has(nonce)) return false;
  // Evict oldest (insertion-ordered) entries to stay within the bound.
  while (memoryNonces.size >= MAX_MEMORY_NONCE_ENTRIES) {
    const oldest = memoryNonces.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    memoryNonces.delete(oldest);
  }
  memoryNonces.set(nonce, now + NONCE_TTL_SECONDS * 1000);
  return true;
}

/**
 * Verify a `t=<unix_seconds>,v1=<hex_hmac>` webhook signature header.
 */
export function verifySignature(
  payload: string,
  header: string,
  secret: string,
  toleranceSeconds: number = MAX_TIMESTAMP_DRIFT_SECONDS,
): boolean {
  if (
    typeof header !== "string" ||
    typeof payload !== "string" ||
    !header ||
    !secret
  )
    return false;
  const parts = header.split(",");
  let timestampStr: string | undefined;
  let sigHex: string | undefined;
  for (const part of parts) {
    const [k, v] = part.split("=");
    if (k === "t") timestampStr = v;
    else if (k === "v1") sigHex = v;
  }
  if (!timestampStr || !sigHex) return false;
  const timestamp = Number(timestampStr);
  if (!Number.isFinite(timestamp)) return false;
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) return false;

  const expectedHex = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${payload}`)
    .digest("hex");
  const sigBuf = Buffer.from(sigHex, "utf8");
  const expBuf = Buffer.from(expectedHex, "utf8");
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

export async function hmacVerify(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const secret = process.env.WEBHOOK_VERIFY_SECRET;

  if (!secret) {
    res.status(401).json({ error: "Webhook secret not configured" });
    return;
  }

  // Duplicate headers arrive as string[] in Node/Express. Reject any
  // non-string header value cleanly instead of letting it reach
  // Buffer.from() or Redis key interpolation, where it would throw.
  const signature = req.headers?.[WEBHOOK_SIGNATURE_HEADER] as unknown;

  if (signature === undefined || signature === "") {
    res.status(401).json({ error: "Missing webhook signature" });
    return;
  }

  if (typeof signature !== "string") {
    res.status(401).json({ error: "Invalid webhook signature" });
    return;
  }

  const timestampHeader = req.headers?.[REQUEST_TIMESTAMP_HEADER] as unknown;
  const nonce = req.headers?.[REQUEST_NONCE_HEADER] as unknown;

  if (timestampHeader === undefined || timestampHeader === "") {
    res.status(401).json({ error: "Missing x-request-timestamp header" });
    return;
  }

  if (typeof timestampHeader !== "string") {
    res.status(401).json({ error: "Invalid request timestamp" });
    return;
  }

  if (nonce === undefined || nonce === "") {
    res.status(401).json({ error: "Missing x-request-nonce header" });
    return;
  }

  if (typeof nonce !== "string") {
    res.status(401).json({ error: "Invalid x-request-nonce header" });
    return;
  }

  if (!NONCE_PATTERN.test(nonce)) {
    res.status(400).json({ error: "Invalid x-request-nonce header" });
    return;
  }

  const timestamp = Number(timestampHeader);

  if (!Number.isFinite(timestamp) || !Number.isInteger(timestamp)) {
    res.status(401).json({ error: "Invalid request timestamp" });
    return;
  }

  const nowSeconds = Math.floor(Date.now() / 1000);

  if (Math.abs(nowSeconds - timestamp) > MAX_TIMESTAMP_DRIFT_SECONDS) {
    res.status(401).json({ error: "Request timestamp expired" });
    return;
  }

  const rawBody: Buffer =
    (req as Request & { rawBody?: Buffer }).rawBody ??
    Buffer.from(JSON.stringify(req.body));

  const expected = `sha256=${crypto
    .createHmac("sha256", secret)
    .update(rawBody)
    .digest("hex")}`;

  const sigBuffer = Buffer.from(signature);
  const expBuffer = Buffer.from(expected);

  if (
    sigBuffer.length !== expBuffer.length ||
    !crypto.timingSafeEqual(sigBuffer, expBuffer)
  ) {
    res.status(401).json({ error: "Invalid webhook signature" });
    return;
  }

  try {
    const result = await redisClient.set(
      `${NONCE_KEY_PREFIX}${nonce}`,
      "1",
      "EX",
      NONCE_TTL_SECONDS,
      "NX",
    );

    if (result === null) {
      res.status(401).json({ error: "Replay detected: nonce already used" });
      return;
    }
  } catch (err) {
    // Redis may be uninitialized (REDIS_URL unset / cache never loaded) or
    // unreachable. When cache fallback is allowed, fall back to the bounded
    // in-memory TTL store instead of failing every webhook with 503.
    if (!isCacheFallbackEnabled()) {
      res.status(503).json({ error: "Unable to verify request nonce" });
      return;
    }
    logger.warn(
      { err },
      "Redis unavailable for webhook nonce verification; using bounded in-memory nonce fallback (ALLOW_CACHE_FALLBACK enabled)",
    );
    if (!claimMemoryNonce(nonce)) {
      res.status(401).json({ error: "Replay detected: nonce already used" });
      return;
    }
  }

  next();
}
