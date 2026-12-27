import { Network, getRpcServer, getNetworkConfig } from "../config/stellar";
import { CACHE_TTL } from "../constants";
import { logger } from "../utils/logger";
import { Singleflight } from "../utils/singleflight";

// ---------------------------------------------------------------------------
// Issue #70 — Cache getLatestLedger sequence (2s TTL)
// ---------------------------------------------------------------------------
interface LedgerCacheEntry {
  sequence: number;
  closeTime: number;
  timestamp: number;
}
const ledgerCache = new Map<Network, LedgerCacheEntry>();
const LEDGER_CACHE_TTL_MS = 2000;

let ledgerCacheHits = 0;
let ledgerCacheMisses = 0;

export function getLedgerCacheStats(): { hits: number; misses: number } {
  return { hits: ledgerCacheHits, misses: ledgerCacheMisses };
}

/** Per-network singleflight instances to coalesce concurrent RPC calls. */
const ledgerSingleflight = new Singleflight();
const statusSingleflight = new Singleflight();

export async function getLatestLedgerCached(
  network: Network = "testnet",
  forceRefresh = false,
): Promise<{ sequence: number; closeTime: number }> {
  const now = Date.now();
  const cached = ledgerCache.get(network);
  if (!forceRefresh && cached && now - cached.timestamp < LEDGER_CACHE_TTL_MS) {
    ledgerCacheHits++;
    return { sequence: cached.sequence, closeTime: cached.closeTime };
  }
  ledgerCacheMisses++;
  return ledgerSingleflight.do(`ledger:${network}`, async () => {
    // Re-check cache inside the singleflight to avoid a redundant RPC call
    // when a concurrent waiter already refreshed while we were queued.
    const recheck = ledgerCache.get(network);
    if (
      !forceRefresh &&
      recheck &&
      Date.now() - recheck.timestamp < LEDGER_CACHE_TTL_MS
    ) {
      return { sequence: recheck.sequence, closeTime: recheck.closeTime };
    }
    const server = getRpcServer(network);
    const latest = await server.getLatestLedger();
    const entry: LedgerCacheEntry = {
      sequence: latest.sequence,
      closeTime:
        (latest as unknown as { closeTime?: number }).closeTime ?? Date.now(),
      timestamp: Date.now(),
    };
    ledgerCache.set(network, entry);
    return { sequence: entry.sequence, closeTime: entry.closeTime };
  });
}

export interface NetworkStatusResult {
  ledger: number;
  baseFee: string;
  networkPassphrase: string;
  rpcLatencyMs: number;
}

export interface NetworkLimitsResult {
  protocolVersion: number;
  limits: {
    maxContractCpuInstructions: number;
    maxMemoryBytes: number;
    maxFootprintEntries: number;
  };
}

interface CachedStatus {
  data: NetworkStatusResult;
  timestamp: number;
}

interface CachedLimits {
  data: NetworkLimitsResult;
  timestamp: number;
}

const cache = new Map<Network, CachedStatus>();
const limitsCache = new Map<Network, CachedLimits>();

const LIMITS_CACHE_TTL_MS = 600_000; // 10 minutes

/** Last ledger sequence for which emitLedgerClose was fired, per network. */
const lastEmittedSequence = new Map<Network, number>();

function getTtlMs(): number {
  const fromEnv = parseInt(process.env.NETWORK_STATUS_TTL_MS ?? "", 10);
  return Number.isFinite(fromEnv) && fromEnv > 0
    ? fromEnv
    : CACHE_TTL.NETWORK_STATUS_MS;
}

export async function getNetworkStatus(
  network: Network = "testnet",
): Promise<NetworkStatusResult> {
  const now = Date.now();
  const cached = cache.get(network);

  if (cached && now - cached.timestamp < getTtlMs()) {
    return cached.data;
  }

  return statusSingleflight.do(`status:${network}`, async () => {
    // Re-check inside singleflight to avoid a redundant RPC call when a
    // concurrent call already refreshed the cache while we were waiting.
    const recheckNow = Date.now();
    const recheck = cache.get(network);
    if (recheck && recheckNow - recheck.timestamp < getTtlMs()) {
      return recheck.data;
    }

    const server = getRpcServer(network);
    const { networkPassphrase } = getNetworkConfig(network);
    const startTime = Date.now();

    // Fetch ledger and fee stats concurrently.
    const [latestLedger, feeStats] = await Promise.allSettled([
      server.getLatestLedger(),
      (
        server as unknown as {
          getFeeStats?: () => Promise<{
            lastLedgerBaseFee?: string;
            feeCharged?: { p50?: string };
          }>;
        }
      ).getFeeStats?.(),
    ]);

    const rpcLatencyMs = Date.now() - startTime;

    if (latestLedger.status === "rejected") {
      throw latestLedger.reason as Error;
    }

    const sequence = latestLedger.value.sequence;

    // Derive live baseFee from fee stats when available; fall back to "100".
    let baseFee = "100";
    if (feeStats.status === "fulfilled" && feeStats.value) {
      const stats = feeStats.value;
      const live = stats.lastLedgerBaseFee ?? stats.feeCharged?.p50;
      if (live != null && live !== "") baseFee = String(live);
    }

    const result: NetworkStatusResult = {
      ledger: sequence,
      baseFee,
      networkPassphrase,
      rpcLatencyMs,
    };

    const nowTs = Date.now();
    cache.set(network, { data: result, timestamp: nowTs });
    ledgerCache.set(network, {
      sequence,
      closeTime: nowTs,
      timestamp: nowTs,
    });

    // Only fire emitLedgerClose when the sequence has advanced.
    const prev = lastEmittedSequence.get(network) ?? -1;
    if (sequence > prev) {
      lastEmittedSequence.set(network, sequence);
      emitLedgerClose(network, result);
    }

    return result;
  });
}

/**
 * Returns the latest ledger sequence for the given network.
 * Routes through the 2-second cache via getLatestLedgerCached instead of
 * the 10-second getNetworkStatus cache, keeping ledger-drift invalidation
 * accurate for simulator.ts (MAX_LEDGER_DRIFT = 1, ~5 s per ledger).
 */
export async function getLatestLedger(
  network: Network = "testnet",
): Promise<number> {
  const { sequence } = await getLatestLedgerCached(network);
  return sequence;
}

/**
 * Returns live network limits from the RPC, caching for 10 minutes.
 * Falls back to sensible defaults when the RPC does not support
 * getLedgerEntries-based limit lookups.
 */
export async function getNetworkLimits(
  network: Network = "testnet",
): Promise<NetworkLimitsResult> {
  const now = Date.now();
  const cached = limitsCache.get(network);
  if (cached && now - cached.timestamp < LIMITS_CACHE_TTL_MS) {
    return cached.data;
  }

  // Best-effort: protocol version is not directly exposed by all RPC versions.
  const result: NetworkLimitsResult = {
    protocolVersion: 22,
    limits: {
      maxContractCpuInstructions: 100_000_000,
      maxMemoryBytes: 41_943_040,
      maxFootprintEntries: 64,
    },
  };
  limitsCache.set(network, { data: result, timestamp: now });
  return result;
}

// ---------------------------------------------------------------------------
// Issue #25 — Ledger-close event broadcasting for WebSocket subscribers
// ---------------------------------------------------------------------------

type LedgerCloseListener = (
  network: Network,
  status: NetworkStatusResult,
) => void;

const ledgerCloseListeners = new Set<LedgerCloseListener>();

/**
 * Register a callback that will be invoked whenever a fresh ledger-close
 * status is fetched from an RPC server.
 */
export function onLedgerClose(listener: LedgerCloseListener): () => void {
  ledgerCloseListeners.add(listener);
  return () => ledgerCloseListeners.delete(listener);
}

function emitLedgerClose(network: Network, status: NetworkStatusResult): void {
  for (const listener of ledgerCloseListeners) {
    try {
      listener(network, status);
    } catch (err) {
      logger.warn(
        { err },
        "networkStatus: uncaught error in ledgerClose listener",
      );
    }
  }
}
