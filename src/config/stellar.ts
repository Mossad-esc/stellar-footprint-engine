import * as StellarSdk from "@stellar/stellar-sdk";

import type { Network } from "../types";

export type { Network };

export function parseRpcHeaders(raw?: string): Record<string, string> {
  if (!raw) return {};
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) out[String(k)] = String(v);
      return out;
    }
  } catch {
    // fall through to formatted pairs
  }
  const out: Record<string, string> = {};
  for (const pair of trimmed.split(/[,;\n]/)) {
    const idx = pair.indexOf("=");
    if (idx > 0) {
      const key = pair.slice(0, idx).trim();
      const val = pair.slice(idx + 1).trim();
      if (key) out[key] = val;
    } else {
      const colon = pair.indexOf(":");
      if (colon > 0) {
        const key = pair.slice(0, colon).trim();
        const val = pair.slice(colon + 1).trim();
        if (key) out[key] = val;
      }
    }
  }
  return out;
}

export function getRpcHeaders(): Record<string, string> {
  return parseRpcHeaders(process.env.STELLAR_RPC_HEADERS);
}

export function isValidNetwork(value: unknown): value is Network {
  return value === "testnet" || value === "mainnet" || value === "futurenet";
}

interface NetworkConfig {
  rpcUrl: string;
  rpcUrls: string[];
  networkPassphrase: string;
  secretKey: string;
}

/**
 * Parse a raw RPC URL setting into a de-duplicated list of endpoints.
 * Supports comma-separated (and whitespace/semicolon/newline separated) values.
 */
export function parseRpcUrls(raw?: string): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,;\s]+/)) {
    const url = part.trim();
    if (!url) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

function resolveRpcUrls(network: Network): string[] {
  const perNetwork = parseRpcUrls(
    process.env[`${network.toUpperCase()}_RPC_URL`],
  );
  if (perNetwork.length > 0) return perNetwork;
  // STELLAR_RPC_URL is strictly a fallback — never appended to another
  // network's explicit pool (issue #275).
  return parseRpcUrls(process.env.STELLAR_RPC_URL);
}

export function getNetworkConfig(network: Network = "testnet"): NetworkConfig {
  const configs: Record<Network, Omit<NetworkConfig, "rpcUrls">> = {
    mainnet: {
      rpcUrl: process.env.MAINNET_RPC_URL || "",
      networkPassphrase: StellarSdk.Networks.PUBLIC,
      secretKey: process.env.MAINNET_SECRET_KEY || "",
    },
    testnet: {
      rpcUrl: process.env.TESTNET_RPC_URL || "",
      networkPassphrase: StellarSdk.Networks.TESTNET,
      secretKey: process.env.TESTNET_SECRET_KEY || "",
    },
    futurenet: {
      rpcUrl: process.env.FUTURENET_RPC_URL || "",
      networkPassphrase: StellarSdk.Networks.FUTURENET,
      secretKey: process.env.FUTURENET_SECRET_KEY || "",
    },
  };

  const config = configs[network];
  const rpcUrls = resolveRpcUrls(network);
  if (rpcUrls.length === 0) {
    throw new Error(`RPC URL not configured for network: ${network}`);
  }
  return { ...config, rpcUrl: rpcUrls[0], rpcUrls };
}

const NETWORK_PASSPHRASES: Record<Network, string> = {
  mainnet: StellarSdk.Networks.PUBLIC,
  testnet: StellarSdk.Networks.TESTNET,
  futurenet: StellarSdk.Networks.FUTURENET,
};

export function getNetworkPassphrase(network: Network = "testnet"): string {
  const passphrase = NETWORK_PASSPHRASES[network];
  if (!passphrase) {
    throw new Error(`Invalid network: ${network}`);
  }
  return passphrase;
}

interface PoolEntry {
  server: StellarSdk.rpc.Server;
  url: string;
  allowHttp: boolean;
  headersHash: string;
  createdAt: number;
}

// Bounded per-URL server pool (issue #275).
const serverPool = new Map<string, PoolEntry>();
const MAX_POOL_SIZE = 100;

function buildHeadersHash(headers: Record<string, string>): string {
  return JSON.stringify(headers);
}

function buildServer(url: string): StellarSdk.rpc.Server {
  const allowHttp = process.env.ALLOW_HTTP === "true";
  const headers = getRpcHeaders();
  return new StellarSdk.rpc.Server(url, { allowHttp, headers } as never);
}

function getRpcPoolTtlMs(): number {
  const parsed = parseInt(process.env.RPC_POOL_TTL_MS || "300000", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 300000;
}

/**
 * Return a cached Server instance for the given URL, creating one if needed.
 * Keyed by (url, allowHttp, headersHash) so config changes invalidate the cache.
 */
export function getRpcServerByUrl(url: string): StellarSdk.rpc.Server {
  const allowHttp = process.env.ALLOW_HTTP === "true";
  const headers = getRpcHeaders();
  const headersHash = buildHeadersHash(headers);
  const key = `${url}|${allowHttp}|${headersHash}`;
  const now = Date.now();
  const ttl = getRpcPoolTtlMs();

  const existing = serverPool.get(key);
  if (existing && now - existing.createdAt < ttl) {
    return existing.server;
  }

  // Evict oldest if at capacity.
  if (serverPool.size >= MAX_POOL_SIZE) {
    let oldestKey: string | undefined;
    let oldestTime = Infinity;
    for (const [k, v] of serverPool) {
      if (v.createdAt < oldestTime) {
        oldestTime = v.createdAt;
        oldestKey = k;
      }
    }
    if (oldestKey) serverPool.delete(oldestKey);
  }

  const server = new StellarSdk.rpc.Server(url, {
    allowHttp,
    headers,
  } as never);
  serverPool.set(key, { server, url, allowHttp, headersHash, createdAt: now });
  return server;
}

export function clearRpcPool(): void {
  serverPool.clear();
  networkPool.clear();
}

// Network-level pool (kept for backward compat).
interface NetworkPoolEntry {
  servers: StellarSdk.rpc.Server[];
  urls: string[];
  createdAt: number;
}

const networkPool = new Map<Network, NetworkPoolEntry>();

export function getRpcServers(
  network: Network = "testnet",
): StellarSdk.rpc.Server[] {
  const rpcPoolTtlMs = getRpcPoolTtlMs();
  const now = Date.now();
  const { rpcUrls } = getNetworkConfig(network);
  const entry = networkPool.get(network);

  const sameUrls =
    entry &&
    entry.urls.length === rpcUrls.length &&
    entry.urls.every((u, i) => u === rpcUrls[i]);

  if (entry && sameUrls && now - entry.createdAt < rpcPoolTtlMs) {
    return entry.servers;
  }

  const servers = rpcUrls.map((url) => getRpcServerByUrl(url));
  networkPool.set(network, { servers, urls: [...rpcUrls], createdAt: now });
  return servers;
}

export function getRpcServer(
  network: Network | string = "testnet",
): StellarSdk.rpc.Server {
  if (typeof network === "string" && /^https?:\/\//i.test(network)) {
    return buildServer(network);
  }
  return getRpcServers(network as Network)[0];
}
