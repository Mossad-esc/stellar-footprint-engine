import crypto from "crypto";
import fs from "fs";
import path from "path";

import { Network } from "@config/stellar";
import metrics from "@middleware/metrics";
import { getCache } from "@services/cache";
import { decodeXdr, type XdrType } from "@services/decoder";
import {
  estimateFee,
  estimateFeeDetailed,
  type FeeEstimateOptions,
} from "@services/feeEstimator";
import { footprintDiff, type FootprintInput } from "@services/footprintDiff";
import { calculateFootprintStats } from "@services/footprintExtractor";
import { getNetworkStatus } from "@services/networkStatus";
import { buildRestoreTransaction } from "@services/restorer";
import {
  simulateTransaction,
  simulateDryRun as analyzeDryRun,
} from "@services/simulator";
import { validateXdr } from "@services/validator";
import {
  createJob,
  deliverWebhook,
  failJob,
  getJob,
  InvalidWebhookUrlError,
} from "@services/webhook";
import { AppError } from "@utils/AppError";
import { rpcCircuitBreaker } from "@utils/circuitBreaker";
import { validateXdrInput } from "@utils/validateXdrInput";
import { Request, Response, NextFunction } from "express";
import * as YAML from "yaml";

import { version } from "../../package.json";
import { env } from "../config/env";
import {
  NETWORKS,
  DEFAULT_NETWORK,
  ERROR_MESSAGES,
  HTTP_STATUS,
  BATCH_MAX_SIZE,
  ErrorCode,
  getErrorCodeByMessage,
} from "../constants";
import { ResponseEnvelope } from "../types";
import { validateBody, FootprintDiffBodySchema } from "./schemas";

export function supportedNetworks(_req: Request, res: Response): void {
  const networks: string[] = [];
  if (process.env.TESTNET_RPC_URL) networks.push("testnet");
  if (process.env.MAINNET_RPC_URL) networks.push("mainnet");
  if (process.env.FUTURENET_RPC_URL) networks.push("futurenet");
  res.status(HTTP_STATUS.OK).json({ networks });
}

export function health(_req: Request, res: Response): void {
  res.status(HTTP_STATUS.OK).json({
    status: "ok",
    uptime: process.uptime(),
    version,
    timestamp: new Date().toISOString(),
  });
}

export function liveness(_req: Request, res: Response): void {
  res.status(HTTP_STATUS.OK).json({
    status: "ok",
    uptime: process.uptime(),
    version,
    timestamp: new Date().toISOString(),
  });
}

export async function readiness(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const checks: Record<string, { status: string; details?: unknown }> = {};

    // Check Redis/Cache — use a unique per-probe key to avoid concurrent-probe collisions
    let cacheDegraded = false;
    try {
      const cache = getCache();
      const testKey = `__health_check__:${crypto.randomUUID()}`;
      const testValue = Date.now().toString();
      await cache.set(testKey, testValue, 5000);
      const retrieved = await cache.get<string>(testKey);
      await cache.delete(testKey);

      const cacheHealthy = retrieved === testValue;
      cacheDegraded = !cacheHealthy;
      checks.cache = {
        status: cacheHealthy ? "healthy" : "unhealthy",
        details: { backend: cache.backend },
      };
    } catch (err) {
      cacheDegraded = true;
      checks.cache = {
        status: "unhealthy",
        details: { error: (err as Error).message },
      };
    }

    // Check RPC Circuit Breaker
    const cbState = rpcCircuitBreaker.getState();
    checks.rpcCircuitBreaker = {
      status: cbState.state === "open" ? "unhealthy" : "healthy",
      details: cbState,
    };

    // Determine overall health
    const allHealthy = Object.values(checks).every(
      (check) => check.status === "healthy",
    );
    const anyDegraded =
      cacheDegraded && checks.rpcCircuitBreaker.status === "healthy";

    if (allHealthy) {
      res.status(HTTP_STATUS.OK).json({
        status: "ready",
        checks,
        timestamp: new Date().toISOString(),
      });
    } else if (anyDegraded) {
      // Cache is degraded but RPC is healthy — service is functional via fallback
      res.status(HTTP_STATUS.OK).json({
        status: "degraded",
        checks,
        timestamp: new Date().toISOString(),
      });
    } else {
      res.status(HTTP_STATUS.SERVICE_UNAVAILABLE).json({
        status: "not ready",
        checks,
        timestamp: new Date().toISOString(),
      });
    }
  } catch (err) {
    next(err);
  }
}

export async function simulate(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const { xdr, network, webhookUrl, ledgerSequence } = req.body as {
    xdr?: string;
    network?: Network;
    webhookUrl?: string;
    ledgerSequence?: number;
  };

  const xdrCheck = validateXdrInput(xdr);
  if (!xdrCheck.valid) {
    return next(new AppError(xdrCheck.error!, HTTP_STATUS.BAD_REQUEST));
  }

  const xdrValue = xdr!;

  if (
    network &&
    network !== NETWORKS.MAINNET &&
    network !== NETWORKS.TESTNET &&
    network !== NETWORKS.FUTURENET
  ) {
    return next(
      new AppError(ERROR_MESSAGES.INVALID_NETWORK, HTTP_STATUS.BAD_REQUEST),
    );
  }

  if (ledgerSequence !== undefined) {
    if (!Number.isInteger(ledgerSequence) || ledgerSequence <= 0) {
      return next(
        new AppError(
          ERROR_MESSAGES.INVALID_LEDGER_SEQUENCE,
          HTTP_STATUS.BAD_REQUEST,
        ),
      );
    }
  }

  const net: Network = (network as Network) || DEFAULT_NETWORK;

  if (webhookUrl !== undefined) {
    if (typeof webhookUrl !== "string") {
      return next(
        new AppError(
          "Webhook URL must be a valid HTTPS URL",
          HTTP_STATUS.BAD_REQUEST,
        ),
      );
    }

    let jobId: string;
    try {
      jobId = createJob(webhookUrl);
    } catch (err: unknown) {
      const message =
        err instanceof InvalidWebhookUrlError
          ? err.message
          : "Webhook URL must be a valid HTTPS URL";
      return next(new AppError(message, HTTP_STATUS.BAD_REQUEST));
    }

    metrics.incrementActiveSimulations();
    const start = Date.now();
    try {
      metrics.recordXdrBytes(Buffer.from(xdrValue, "base64").length);
    } catch {
      // ignore — never block the request for a metrics failure
    }

    void simulateTransaction(xdrValue, net, undefined, ledgerSequence)
      .then((result) => {
        const duration = (Date.now() - start) / 1000;
        metrics.recordSimulation(net, result.success);
        metrics.recordSimulationDuration(net, duration);
        return deliverWebhook(jobId, result);
      })
      .catch(() => {
        metrics.recordSimulation(net, false);
        failJob(jobId);
      })
      .finally(() => {
        metrics.decrementActiveSimulations();
      });

    res.status(HTTP_STATUS.ACCEPTED).json({
      accepted: true,
      jobId,
      status: "pending",
    });
    return;
  }

  metrics.incrementActiveSimulations();
  const start = Date.now();

  // Record XDR payload size (decoded byte length)
  try {
    metrics.recordXdrBytes(Buffer.from(xdrValue, "base64").length);
  } catch {
    // ignore — never block the request for a metrics failure
  }

  try {
    const result = await simulateTransaction(
      xdrValue,
      net,
      res.locals.abortSignal,
      ledgerSequence,
    );
    const duration = (Date.now() - start) / 1000;
    metrics.recordSimulation(net, result.success);
    metrics.recordSimulationDuration(net, duration);

    const resultWithCode = result.success
      ? result
      : {
          ...result,
          code:
            result.code ??
            getErrorCodeByMessage(
              result.error ?? ERROR_MESSAGES.UNEXPECTED_ERROR,
              HTTP_STATUS.UNPROCESSABLE_ENTITY,
            ),
        };

    res.setHeader("X-Cache", result.cacheHit ? "HIT" : "MISS");
    res
      .status(
        resultWithCode.success
          ? HTTP_STATUS.OK
          : HTTP_STATUS.UNPROCESSABLE_ENTITY,
      )
      .json(resultWithCode);
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : ERROR_MESSAGES.UNEXPECTED_ERROR;
    metrics.recordSimulation(net, false);
    next(new AppError(message, HTTP_STATUS.INTERNAL_SERVER_ERROR));
  } finally {
    metrics.decrementActiveSimulations();
  }
}

export async function simulateBatch(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const { transactions, network } = req.body as {
    transactions?: { xdr: string; ledgerSequence?: number }[];
    network?: Network;
  };

  if (!Array.isArray(transactions) || transactions.length === 0) {
    return next(
      new AppError(
        "Missing required field: transactions (must be a non-empty array)",
        HTTP_STATUS.BAD_REQUEST,
      ),
    );
  }

  if (transactions.length > BATCH_MAX_SIZE) {
    return next(
      new AppError(
        `Batch size exceeds maximum of ${BATCH_MAX_SIZE} transactions`,
        HTTP_STATUS.BAD_REQUEST,
      ),
    );
  }

  if (
    network &&
    network !== NETWORKS.MAINNET &&
    network !== NETWORKS.TESTNET &&
    network !== NETWORKS.FUTURENET
  ) {
    return next(
      new AppError(ERROR_MESSAGES.INVALID_NETWORK, HTTP_STATUS.BAD_REQUEST),
    );
  }

  const net: Network = (network as Network) || DEFAULT_NETWORK;
  const concurrency = env.BATCH_CONCURRENCY;

  metrics.incrementActiveSimulations();

  try {
    const tasks = transactions.map(({ xdr, ledgerSequence }, index) => () => {
      if (!xdr) return Promise.reject(new Error(ERROR_MESSAGES.MISSING_XDR));
      return simulateTransaction(
        xdr as string,
        net,
        res.locals.abortSignal,
        ledgerSequence,
      ).then((result) => ({ index, ...result }));
    });

    const settled: PromiseSettledResult<{
      index: number;
      success: boolean;
      cacheHit?: boolean;
    }>[] = [];
    for (let i = 0; i < tasks.length; i += concurrency) {
      const chunk = tasks.slice(i, i + concurrency).map((t) => t());
      settled.push(...(await Promise.allSettled(chunk)));
    }

    const results = settled.map((outcome, index) => {
      if (outcome.status === "fulfilled") {
        const value = outcome.value as {
          index: number;
          success: boolean;
          [key: string]: unknown;
        };
        metrics.recordSimulation(net, value.success);
        return value;
      } else {
        metrics.recordSimulation(net, false);
        const message =
          outcome.reason instanceof Error
            ? outcome.reason.message
            : ERROR_MESSAGES.UNEXPECTED_ERROR;
        return {
          index,
          success: false,
          error: message,
          code: getErrorCodeByMessage(
            message,
            HTTP_STATUS.INTERNAL_SERVER_ERROR,
          ),
        };
      }
    });

    const anyHit = results.some((r) => "cacheHit" in r && r.cacheHit);
    const allHit = results.every((r) => "cacheHit" in r && r.cacheHit);
    res.setHeader("X-Cache", allHit ? "HIT" : anyHit ? "PARTIAL" : "MISS");
    res.status(HTTP_STATUS.OK).json({ results });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : ERROR_MESSAGES.UNEXPECTED_ERROR;
    metrics.recordSimulation(net, false);
    next(new AppError(message, HTTP_STATUS.INTERNAL_SERVER_ERROR));
  } finally {
    metrics.decrementActiveSimulations();
  }
}

export async function networkStatus(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const networkParam = (req.query.network as string) || DEFAULT_NETWORK;

  if (networkParam === "all") {
    try {
      const configured: Network[] = [];
      if (process.env.TESTNET_RPC_URL)
        configured.push(NETWORKS.TESTNET as Network);
      if (process.env.MAINNET_RPC_URL)
        configured.push(NETWORKS.MAINNET as Network);
      if (process.env.FUTURENET_RPC_URL)
        configured.push(NETWORKS.FUTURENET as Network);

      const entries = await Promise.all(
        configured.map(async (net) => {
          try {
            const status = await getNetworkStatus(net);
            return [net, status] as const;
          } catch (err) {
            return [
              net,
              {
                error:
                  err instanceof Error
                    ? err.message
                    : ERROR_MESSAGES.UNEXPECTED_ERROR,
              },
            ] as const;
          }
        }),
      );

      const data = Object.fromEntries(entries);
      res.status(HTTP_STATUS.OK).json({ success: true, data });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : ERROR_MESSAGES.UNEXPECTED_ERROR;
      next(new AppError(message, HTTP_STATUS.INTERNAL_SERVER_ERROR));
    }
    return;
  }

  const network = networkParam as Network;

  if (
    network !== NETWORKS.MAINNET &&
    network !== NETWORKS.TESTNET &&
    network !== NETWORKS.FUTURENET
  ) {
    return next(
      new AppError(ERROR_MESSAGES.INVALID_NETWORK, HTTP_STATUS.BAD_REQUEST),
    );
  }

  try {
    const status = await getNetworkStatus(network);
    const response: ResponseEnvelope = { success: true, data: status };
    res.status(HTTP_STATUS.OK).json(response);
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : ERROR_MESSAGES.UNEXPECTED_ERROR;
    next(new AppError(message, HTTP_STATUS.INTERNAL_SERVER_ERROR));
  }
}

export async function footprintDiffController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!validateBody(FootprintDiffBodySchema, req, res)) return;

  const { before, after } = req.body;

  try {
    const diff = footprintDiff(before, after);
    if (req.query.format === "markdown") {
      res
        .status(HTTP_STATUS.OK)
        .type("text/markdown")
        .send(formatDiffAsMarkdown(diff));
      return;
    }
    const response: ResponseEnvelope = {
      success: true,
      data: diff,
    };
    res.status(HTTP_STATUS.OK).json(response);
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : ERROR_MESSAGES.UNEXPECTED_ERROR;
    next(new AppError(message, HTTP_STATUS.INTERNAL_SERVER_ERROR));
  }
}

export async function validate(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const { xdr, network } = req.body as {
    xdr?: string;
    network?: string;
  };

  if (!xdr || typeof xdr !== "string" || xdr.trim() === "") {
    return next(
      new AppError(ERROR_MESSAGES.MISSING_XDR, HTTP_STATUS.BAD_REQUEST),
    );
  }

  if (
    network &&
    network !== NETWORKS.MAINNET &&
    network !== NETWORKS.TESTNET &&
    network !== NETWORKS.FUTURENET
  ) {
    return next(
      new AppError(ERROR_MESSAGES.INVALID_NETWORK, HTTP_STATUS.BAD_REQUEST),
    );
  }

  const net: Network = (network as Network) || DEFAULT_NETWORK;

  try {
    const result = validateXdr(xdr, net);
    const response: ResponseEnvelope = {
      success: true,
      data: {
        ...result,
        network: net,
      },
    };
    res.status(HTTP_STATUS.OK).json(response);
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : ERROR_MESSAGES.UNEXPECTED_ERROR;
    next(new AppError(message, HTTP_STATUS.INTERNAL_SERVER_ERROR));
  }
}

export async function restore(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const { xdr, network } = req.body as { xdr?: string; network?: string };

  const xdrCheck = validateXdrInput(xdr);
  if (!xdrCheck.valid) {
    return next(new AppError(xdrCheck.error!, HTTP_STATUS.BAD_REQUEST));
  }

  if (
    network &&
    network !== NETWORKS.MAINNET &&
    network !== NETWORKS.TESTNET &&
    network !== NETWORKS.FUTURENET
  ) {
    return next(
      new AppError(ERROR_MESSAGES.INVALID_NETWORK, HTTP_STATUS.BAD_REQUEST),
    );
  }

  const net: Network = (network as Network) || DEFAULT_NETWORK;

  try {
    const result = await buildRestoreTransaction(xdr!, net);
    const response: ResponseEnvelope = { success: true, data: result };
    res.status(HTTP_STATUS.OK).json(response);
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : ERROR_MESSAGES.UNEXPECTED_ERROR;
    next(new AppError(message, HTTP_STATUS.INTERNAL_SERVER_ERROR));
  }
}

export async function invalidateCache(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const cache = getCache();
    await cache.flush();
    res
      .status(HTTP_STATUS.OK)
      .json({ message: "Cache invalidated", backend: cache.backend });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : ERROR_MESSAGES.UNEXPECTED_ERROR;
    next(new AppError(message, HTTP_STATUS.INTERNAL_SERVER_ERROR));
  }
}

export async function estimateFeeController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const {
    cpuInsns,
    memBytes,
    network,
    operationType,
    footprint,
    xdr,
    extendTo,
  } = req.body as {
    cpuInsns?: string;
    memBytes?: string;
    network?: Network;
  } & FeeEstimateOptions;

  if (
    operationType !== undefined &&
    !["invoke", "restore", "extend"].includes(operationType)
  ) {
    return next(
      new AppError(
        "operationType must be invoke, restore or extend",
        HTTP_STATUS.BAD_REQUEST,
      ),
    );
  }
  const maintenance = operationType === "restore" || operationType === "extend";
  if (!maintenance && (!cpuInsns || !memBytes)) {
    return next(
      new AppError(
        "Missing required fields: cpuInsns and memBytes",
        HTTP_STATUS.BAD_REQUEST,
      ),
    );
  }
  if (
    [cpuInsns, memBytes].some(
      (value) =>
        value !== undefined &&
        (typeof value !== "string" || !/^\d+$/.test(value)),
    )
  ) {
    return next(
      new AppError(
        "cpuInsns and memBytes must be non-negative integer strings",
        HTTP_STATUS.BAD_REQUEST,
      ),
    );
  }
  if (
    network &&
    ![NETWORKS.MAINNET, NETWORKS.TESTNET, NETWORKS.FUTURENET].includes(network)
  ) {
    return next(
      new AppError(ERROR_MESSAGES.INVALID_NETWORK, HTTP_STATUS.BAD_REQUEST),
    );
  }
  const net: Network = network || DEFAULT_NETWORK;
  if (maintenance && !xdr && !footprint) {
    return next(
      new AppError(
        "Restoration and extension estimates require xdr or footprint",
        HTTP_STATUS.BAD_REQUEST,
      ),
    );
  }
  if (
    extendTo !== undefined &&
    (!Number.isInteger(extendTo) || extendTo < 0 || extendTo > 0xffffffff)
  ) {
    return next(
      new AppError(
        "extendTo must be an unsigned 32-bit integer",
        HTTP_STATUS.BAD_REQUEST,
      ),
    );
  }
  if (operationType === "extend" && !xdr && extendTo === undefined) {
    return next(
      new AppError(
        "Extension estimates require extendTo",
        HTTP_STATUS.BAD_REQUEST,
      ),
    );
  }
  if (footprint) {
    try {
      if (
        !Array.isArray(footprint.readOnly) ||
        !Array.isArray(footprint.readWrite) ||
        [...footprint.readOnly, ...footprint.readWrite].some(
          (key) => typeof key !== "string",
        )
      )
        throw new Error("Invalid footprint");
      calculateFootprintStats(footprint.readOnly, footprint.readWrite);
      if (
        maintenance &&
        (operationType === "restore"
          ? footprint.readOnly.length > 0
          : footprint.readWrite.length > 0)
      ) {
        throw new Error(
          "Restoration requires only readWrite keys; extension requires only readOnly keys",
        );
      }
    } catch {
      return next(
        new AppError(
          "Invalid footprint for selected operation",
          HTTP_STATUS.BAD_REQUEST,
        ),
      );
    }
  }
  if (xdr !== undefined) {
    const check = validateXdrInput(xdr);
    if (!check.valid)
      return next(
        new AppError(check.error ?? "Invalid XDR", HTTP_STATUS.BAD_REQUEST),
      );
    if (maintenance) {
      try {
        const parsed = StellarSdk.TransactionBuilder.fromXDR(
          xdr,
          NETWORK_PASSPHRASES[net],
        );
        const inner =
          parsed instanceof StellarSdk.FeeBumpTransaction
            ? parsed.innerTransaction
            : parsed;
        const expected =
          operationType === "restore"
            ? "restoreFootprint"
            : "extendFootprintTtl";
        if (
          inner.operations.length !== 1 ||
          inner.operations[0].type !== expected
        )
          throw new Error("Mismatched operation");
      } catch {
        return next(
          new AppError(
            "XDR must contain exactly one operation matching operationType",
            HTTP_STATUS.BAD_REQUEST,
          ),
        );
      }
    }
  }
  try {
    const options: FeeEstimateOptions = {
      operationType,
      footprint,
      xdr,
      extendTo,
    };
    const result = await estimateFee(
      cpuInsns ?? "0",
      memBytes ?? "0",
      net,
      options,
    );
    res.status(HTTP_STATUS.OK).json(result);
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : ERROR_MESSAGES.UNEXPECTED_ERROR;
    next(new AppError(message, HTTP_STATUS.INTERNAL_SERVER_ERROR));
  }
}

export function decode(req: Request, res: Response, next: NextFunction): void {
  const { xdr, type = "transaction" } = req.query as {
    xdr?: string;
    type?: string;
  };

  const xdrCheck = validateXdrInput(xdr);
  if (!xdrCheck.valid) {
    return next(new AppError(xdrCheck.error!, HTTP_STATUS.BAD_REQUEST));
  }

  const validTypes: XdrType[] = [
    "transaction",
    "operation",
    "ledger_key",
    "auth_entry",
  ];
  if (!validTypes.includes(type as XdrType)) {
    return next(
      new AppError(
        `Invalid type. Supported types: ${validTypes.join(", ")}`,
        HTTP_STATUS.BAD_REQUEST,
      ),
    );
  }

  const result = decodeXdr(xdr!, type as XdrType);

  if (!result.success) {
    return next(
      new AppError(
        result.error ?? "Failed to decode XDR",
        HTTP_STATUS.BAD_REQUEST,
      ),
    );
  }

  res.status(HTTP_STATUS.OK).json(result);
}

export async function costBreakdownController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const { cpuInsns, memBytes, network } = req.query as {
    cpuInsns?: string;
    memBytes?: string;
    network?: string;
  };

  if (!cpuInsns || !memBytes) {
    return next(
      new AppError(
        "Missing required query parameters: cpuInsns and memBytes",
        HTTP_STATUS.BAD_REQUEST,
      ),
    );
  }

  if (!/^\d+$/.test(cpuInsns) || !/^\d+$/.test(memBytes)) {
    return next(
      new AppError(
        "cpuInsns and memBytes must be non-negative integer strings",
        HTTP_STATUS.BAD_REQUEST,
      ),
    );
  }

  if (
    network &&
    network !== NETWORKS.MAINNET &&
    network !== NETWORKS.TESTNET &&
    network !== NETWORKS.FUTURENET
  ) {
    return next(
      new AppError(ERROR_MESSAGES.INVALID_NETWORK, HTTP_STATUS.BAD_REQUEST),
    );
  }

  const net: Network = (network as Network) || DEFAULT_NETWORK;

  try {
    const result = await estimateFeeDetailed(cpuInsns, memBytes, net);
    res.status(HTTP_STATUS.OK).json(result);
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : ERROR_MESSAGES.UNEXPECTED_ERROR;
    next(new AppError(message, HTTP_STATUS.INTERNAL_SERVER_ERROR));
  }
}

// ---------------------------------------------------------------------------
// Issue #294 — Memoized OpenAPI spec: 0 fs reads after first load in production;
// re-read only when mtime changes in non-production environments.
// ---------------------------------------------------------------------------

let _openApiCache: { json: unknown; mtime: number } | null = null;
const _openApiSpecPath = path.join(__dirname, "..", "..", "openapi.yaml");

export function openApiSpec(_req: Request, res: Response): void {
  if (!fs.existsSync(_openApiSpecPath)) {
    res.status(404).json({
      success: false,
      error: "OpenAPI spec not found",
      code: ErrorCode.OPENAPI_SPEC_NOT_FOUND,
    });
    return;
  }

  if (env.NODE_ENV === "production") {
    // In production: cache forever after first load — no further fs reads.
    if (!_openApiCache) {
      const raw = fs.readFileSync(_openApiSpecPath, "utf8");
      _openApiCache = { json: YAML.parse(raw), mtime: 0 };
    }
  } else {
    // In non-production: invalidate when the file's mtime changes.
    const mtime = fs.statSync(_openApiSpecPath).mtimeMs;
    if (!_openApiCache || _openApiCache.mtime !== mtime) {
      const raw = fs.readFileSync(_openApiSpecPath, "utf8");
      _openApiCache = { json: YAML.parse(raw), mtime };
    }
  }

  res.json(_openApiCache.json);
}

// ---------------------------------------------------------------------------
// #333 — Dry-run: parse XDR locally, no RPC call
// ---------------------------------------------------------------------------

export function simulateDryRun(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const { xdr, network } = req.body as { xdr?: string; network?: string };

  const xdrCheck = validateXdrInput(xdr);
  if (!xdrCheck.valid) {
    return next(new AppError(xdrCheck.error!, HTTP_STATUS.BAD_REQUEST));
  }

  const net = (network as Network) || DEFAULT_NETWORK;
  if (![NETWORKS.TESTNET, NETWORKS.MAINNET, NETWORKS.FUTURENET].includes(net)) {
    return next(
      new AppError(ERROR_MESSAGES.INVALID_NETWORK, HTTP_STATUS.BAD_REQUEST),
    );
  }
  try {
    res.status(HTTP_STATUS.OK).json(analyzeDryRun(xdr!, net));
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to parse XDR";
    next(new AppError(message, HTTP_STATUS.BAD_REQUEST));
  }
}

// ---------------------------------------------------------------------------
// #331 — Simulation history per IP (in-memory, last 100, with TTL)
// ---------------------------------------------------------------------------

export interface HistoryEntry {
  timestamp: string;
  network: string;
  success: boolean;
  readOnlyCount: number;
  readWriteCount: number;
}

const HISTORY_MAX = 100;
const HISTORY_TTL_MS = 24 * 60 * 60 * 1000; // 24 h

// ip -> array of entries (newest last)
const historyStore = new Map<
  string,
  { entry: HistoryEntry; expiresAt: number }[]
>();

export function recordHistory(ip: string, entry: HistoryEntry): void {
  let list = historyStore.get(ip) ?? [];
  // Evict expired
  const now = Date.now();
  list = list.filter((e) => e.expiresAt > now);
  list.push({ entry, expiresAt: now + HISTORY_TTL_MS });
  if (list.length > HISTORY_MAX) list.shift();
  historyStore.set(ip, list);
}

export function getSimulateHistory(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  try {
    const ip =
      (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() ||
      req.socket.remoteAddress ||
      "unknown";

    const limitParam = parseInt((req.query.limit as string) || "10", 10);
    const limit =
      isNaN(limitParam) || limitParam < 1
        ? 10
        : Math.min(limitParam, HISTORY_MAX);

    const now = Date.now();
    const raw = (historyStore.get(ip) ?? []).filter((e) => e.expiresAt > now);
    const entries = raw
      .map((e) => e.entry)
      .reverse()
      .slice(0, limit);

    res.status(HTTP_STATUS.OK).json({
      ip,
      total: raw.length,
      limit,
      results: entries,
    });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : ERROR_MESSAGES.UNEXPECTED_ERROR;
    next(new AppError(message, HTTP_STATUS.INTERNAL_SERVER_ERROR));
  }
}

export function getSimulationJob(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const { jobId } = req.params as { jobId?: string };

  if (!jobId) {
    return next(new AppError("Webhook job not found", HTTP_STATUS.NOT_FOUND));
  }

  const job = getJob(jobId);
  if (!job) {
    return next(new AppError("Webhook job not found", HTTP_STATUS.NOT_FOUND));
  }

  // Redact query parameters and userinfo from webhookUrl before returning.
  let safeWebhookUrl: string = job.webhookUrl;
  try {
    const parsed = new URL(job.webhookUrl);
    // Remove credentials
    parsed.username = "";
    parsed.password = "";
    // Replace query string with a placeholder if present
    if (parsed.search) {
      parsed.search = "?[redacted]";
    }
    safeWebhookUrl = parsed.toString();
  } catch {
    // If URL parsing fails, omit the value entirely
    safeWebhookUrl = "[redacted]";
  }

  const response: ResponseEnvelope = {
    success: true,
    data: { ...job, webhookUrl: safeWebhookUrl },
  };
  res.status(HTTP_STATUS.OK).json(response);
}

export async function retrySimulationJob(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const { jobId } = req.params as { jobId?: string };

  if (!jobId) {
    return next(new AppError("Webhook job not found", HTTP_STATUS.NOT_FOUND));
  }

  const job = getJob(jobId);
  if (!job) {
    return next(new AppError("Webhook job not found", HTTP_STATUS.NOT_FOUND));
  }

  if (job.status !== "failed") {
    return next(
      new AppError("Only failed jobs can be retried", HTTP_STATUS.BAD_REQUEST),
    );
  }

  // Reset to pending so the caller knows a retry was accepted
  job.status = "pending";
  job.completedAt = undefined;

  res.status(HTTP_STATUS.ACCEPTED).json({
    accepted: true,
    jobId: job.jobId,
    status: "pending",
  });
}
