import { Request, Response, NextFunction } from "express";
import rateLimit from "express-rate-limit";

import { ErrorCode } from "../constants";

const RATE_LIMIT_MAX = parseInt(process.env.RATE_LIMIT_MAX || "60", 10);
const RATE_LIMIT_WINDOW_MS = parseInt(
  process.env.RATE_LIMIT_WINDOW_MS || "60000",
  10,
);

export const simulateRateLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: RATE_LIMIT_MAX,
  standardHeaders: true, // sets RateLimit-* headers (draft-7 standard)
  legacyHeaders: true, // sets X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset
  handler: (req, res) => {
    const retryAfter = Math.ceil(RATE_LIMIT_WINDOW_MS / 1000);
    // X-RateLimit-Reset is set by legacyHeaders but express-rate-limit uses epoch seconds;
    // Retry-After is the number of seconds until the window resets.
    res.setHeader("Retry-After", retryAfter);
    res.status(429).json({
      success: false,
      error: "Too Many Requests",
      code: ErrorCode.RATE_LIMIT_EXCEEDED,
      message: `Rate limit exceeded. Try again in ${retryAfter} seconds.`,
      retryAfter,
    });
  },
});

export const decodeRateLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: true,
  handler: (req, res) => {
    const retryAfter = Math.ceil(RATE_LIMIT_WINDOW_MS / 1000);
    res.setHeader("Retry-After", retryAfter);
    res.status(429).json({
      success: false,
      error: "Too Many Requests",
      code: ErrorCode.RATE_LIMIT_EXCEEDED,
      message: `Rate limit exceeded. Try again in ${retryAfter} seconds.`,
      retryAfter,
    });
  },
});

export const feeRateLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: true,
  handler: (req, res) => {
    const retryAfter = Math.ceil(RATE_LIMIT_WINDOW_MS / 1000);
    res.setHeader("Retry-After", retryAfter);
    res.status(429).json({
      success: false,
      error: "Too Many Requests",
      code: ErrorCode.RATE_LIMIT_EXCEEDED,
      message: `Rate limit exceeded. Try again in ${retryAfter} seconds.`,
      retryAfter,
    });
  },
});

// Issue #292 — rate limiter for the webhook job retry route (10 retries per minute per IP)
const RETRY_RATE_LIMIT_MAX = 10;

export const retryRateLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: RETRY_RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: true,
  handler: (_req, res) => {
    const retryAfter = Math.ceil(RATE_LIMIT_WINDOW_MS / 1000);
    res.setHeader("Retry-After", retryAfter);
    res.status(429).json({
      success: false,
      error: "Too Many Requests",
      code: ErrorCode.RATE_LIMIT_EXCEEDED,
      message: `Rate limit exceeded. Try again in ${retryAfter} seconds.`,
      retryAfter,
    });
  },
});

/**
 * requireScope — middleware that checks for a required API scope header.
 * Expects `X-Api-Scope` to contain the given scope value.
 * Sends 403 Forbidden if the header is absent or does not match.
 */
export function requireScope(scope: string) {
  return (_req: Request, res: Response, next: NextFunction): void => {
    const header = _req.headers["x-api-scope"];
    if (!header || header !== scope) {
      res.status(403).json({
        success: false,
        error: "Forbidden",
        message: `Required API scope '${scope}' is missing or invalid.`,
      });
      return;
    }
    next();
  };
}
