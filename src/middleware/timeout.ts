import { Request, Response, NextFunction } from "express";

import { ErrorCode } from "../constants";

const TIMEOUT_MS = parseInt(process.env.SIMULATE_TIMEOUT_MS ?? "30000", 10);

// SSE (streaming) routes must not be subject to the global request timeout
// because they legitimately run longer than SIMULATE_TIMEOUT_MS. Any route
// whose response type is text/event-stream is exempt.
const SSE_PATH_RE = /\/simulate\/batch\/stream/;

export function timeoutMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  // Exempt SSE batch-stream endpoint from the global 30 s abort
  if (SSE_PATH_RE.test(req.path)) {
    return next();
  }

  const controller = new AbortController();
  res.locals.abortSignal = controller.signal;

  const timer = setTimeout(() => {
    controller.abort();
    if (!res.headersSent) {
      res.set("Retry-After", String(Math.ceil(TIMEOUT_MS / 1000)));
      res.status(504).json({
        success: false,
        error: "Request timed out",
        code: ErrorCode.REQUEST_TIMEOUT,
      });
    }
  }, TIMEOUT_MS);

  req.on("close", () => controller.abort());
  res.on("finish", () => clearTimeout(timer));
  next();
}
