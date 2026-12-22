import { createHmac, randomUUID } from "crypto";
import { lookup } from "dns/promises";

import { SimulateResult } from "./simulator";

export interface WebhookJob {
  jobId: string;
  webhookUrl: string;
  status: "pending" | "delivered" | "failed";
  createdAt: string;
  completedAt?: string;
  attempts: number;
}

export class InvalidWebhookUrlError extends Error {
  constructor(url: string) {
    super(`Webhook URL must use HTTPS: ${url}`);
    this.name = "InvalidWebhookUrlError";
  }
}

const WEBHOOK_FETCH_TIMEOUT_MS = 10_000;

// Blocked IP ranges for SSRF protection: loopback, RFC-1918, link-local,
// CGNAT, IPv6 ULA, and IPv6 link-local.
const BLOCKED_IPV4_PREFIXES = [
  "127.",
  "10.",
  "172.16.",
  "172.17.",
  "172.18.",
  "172.19.",
  "172.20.",
  "172.21.",
  "172.22.",
  "172.23.",
  "172.24.",
  "172.25.",
  "172.26.",
  "172.27.",
  "172.28.",
  "172.29.",
  "172.30.",
  "172.31.",
  "192.168.",
  "169.254.",
  "100.64.",
  "100.65.",
  "100.66.",
  "100.67.",
  "100.68.",
  "100.69.",
  "100.70.",
  "100.71.",
  "100.72.",
  "100.73.",
  "100.74.",
  "100.75.",
  "100.76.",
  "100.77.",
  "100.78.",
  "100.79.",
  "100.80.",
  "100.81.",
  "100.82.",
  "100.83.",
  "100.84.",
  "100.85.",
  "100.86.",
  "100.87.",
  "100.88.",
  "100.89.",
  "100.90.",
  "100.91.",
  "100.92.",
  "100.93.",
  "100.94.",
  "100.95.",
  "100.96.",
  "100.97.",
  "100.98.",
  "100.99.",
  "100.100.",
  "100.101.",
  "100.102.",
  "100.103.",
  "100.104.",
  "100.105.",
  "100.106.",
  "100.107.",
  "100.108.",
  "100.109.",
  "100.110.",
  "100.111.",
  "100.112.",
  "100.113.",
  "100.114.",
  "100.115.",
  "100.116.",
  "100.117.",
  "100.118.",
  "100.119.",
  "100.120.",
  "100.121.",
  "100.122.",
  "100.123.",
  "100.124.",
  "100.125.",
  "100.126.",
  "100.127.",
];

const BLOCKED_IPV6_PREFIXES = ["::1", "fc00:", "fd00:", "fe80:"];

function isBlockedIp(ip: string): boolean {
  if (BLOCKED_IPV6_PREFIXES.some((prefix) => ip.startsWith(prefix))) {
    return true;
  }
  return BLOCKED_IPV4_PREFIXES.some((prefix) => ip.startsWith(prefix));
}

async function resolveHostname(hostname: string): Promise<string[]> {
  try {
    const result = await lookup(hostname, { all: true });
    const addresses = Array.isArray(result) ? result : [result];
    return addresses.map((a) => a.address);
  } catch {
    return [];
  }
}

function isValidHttpsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      !!parsed.hostname &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

async function isAllowedWebhookUrl(url: string): Promise<boolean> {
  if (!isValidHttpsUrl(url)) {
    return false;
  }
  const parsed = new URL(url);
  const ips = await resolveHostname(parsed.hostname);
  if (ips.length === 0) {
    return false;
  }
  return !ips.some((ip) => isBlockedIp(ip));
}

const MAX_WEBHOOK_JOBS = 1000;
const jobs = new Map<string, WebhookJob>();
const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function clearPendingTimer(jobId: string): void {
  const timer = pendingTimers.get(jobId);
  if (timer) {
    clearTimeout(timer);
    pendingTimers.delete(jobId);
  }
}

export function createJob(webhookUrl: string): string {
  if (!isValidHttpsUrl(webhookUrl)) {
    throw new InvalidWebhookUrlError(webhookUrl);
  }

  if (jobs.size >= MAX_WEBHOOK_JOBS) {
    const oldestKey = jobs.keys().next().value;
    if (oldestKey) {
      clearPendingTimer(oldestKey);
      jobs.delete(oldestKey);
    }
  }

  const jobId = randomUUID();
  jobs.set(jobId, {
    jobId,
    webhookUrl,
    status: "pending",
    createdAt: new Date().toISOString(),
    attempts: 0,
  });
  return jobId;
}

export function getJob(jobId: string): WebhookJob | undefined {
  return jobs.get(jobId);
}

export function failJob(jobId: string): void {
  const job = jobs.get(jobId);
  if (!job) return;
  job.status = "failed";
  job.completedAt = new Date().toISOString();
  clearPendingTimer(jobId);
}

/**
 * Sign a payload with HMAC-SHA256 using WEBHOOK_SECRET env var.
 * Returns hex digest, or empty string if no secret is configured.
 */
function signPayload(payload: string): string {
  const secret = process.env.WEBHOOK_SECRET;
  if (!secret) return "";
  return createHmac("sha256", secret).update(payload).digest("hex");
}

/**
 * Deliver a webhook with HMAC-SHA256 signature header and up to `retries` attempts.
 * Recomputes timestamp and HMAC signature on each attempt. Enforces a 10s
 * fetch timeout per attempt.
 */
export async function deliverWebhook(
  jobId: string,
  result: SimulateResult,
  retries = 3,
): Promise<void> {
  const job = jobs.get(jobId);
  if (!job) return;

  // SSRF protection: block loopback, RFC-1918, link-local, CGNAT, and IPv6
  // ULA/link-local addresses at delivery time.
  if (!(await isAllowedWebhookUrl(job.webhookUrl))) {
    job.status = "failed";
    job.completedAt = new Date().toISOString();
    return;
  }

  for (let attempt = 1; attempt <= retries; attempt++) {
    job.attempts = attempt;

    // Recompute payload, timestamp, and signature on every attempt so retries
    // carry fresh timestamps outside strict receiver replay windows.
    const payload = JSON.stringify({ jobId, ...result });
    const signature = signPayload(payload);

    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (signature) {
        headers["X-Webhook-Signature"] = `sha256=${signature}`;
      }

      const res = await fetch(job.webhookUrl, {
        method: "POST",
        headers,
        body: payload,
        signal: AbortSignal.timeout(WEBHOOK_FETCH_TIMEOUT_MS),
      });

      if (res.ok) {
        job.status = "delivered";
        job.completedAt = new Date().toISOString();
        return;
      }
    } catch {
      // retry on network errors or timeouts
    }
  }

  job.status = "failed";
  job.completedAt = new Date().toISOString();
}
