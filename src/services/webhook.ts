import { createHmac, randomUUID } from "crypto";
import { lookup } from "dns/promises";

import { SimulateResult } from "./simulator";

export interface WebhookJob {
  jobId: string;
  webhookUrl: string;
  status: "pending" | "delivered" | "failed" | "dead_letter";
  deliveryStatus: "pending" | "delivered" | "failed" | "dead_letter";
  createdAt: string;
  completedAt?: string;
  attempts: number;
  maxRetries: number;
  errorMessage?: string;
  nextRetryAt?: string;
  /** Original simulation result, retained for dead-letter redelivery. */
  result?: SimulateResult;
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
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function isValidHttpsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const allowLocalHttp =
      process.env.NODE_ENV === "test" &&
      parsed.protocol === "http:" &&
      LOOPBACK_HOSTS.has(parsed.hostname);

    return (
      (parsed.protocol === "https:" || allowLocalHttp) &&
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
const DEFAULT_MAX_RETRIES = 3;
const BACKOFF_DELAYS_MS = [1_000, 5_000, 30_000];

const jobs = new Map<string, WebhookJob>();
const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function clearPendingTimer(jobId: string): void {
  const timer = pendingTimers.get(jobId);
  if (timer) {
    clearTimeout(timer);
    pendingTimers.delete(jobId);
  }
}
const pendingTimers = new Map<string, NodeJS.Timeout>();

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
    deliveryStatus: "pending",
    createdAt: new Date().toISOString(),
    attempts: 0,
    maxRetries: DEFAULT_MAX_RETRIES,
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
  job.deliveryStatus = "failed";
  job.completedAt = new Date().toISOString();
  clearPendingTimer(jobId);
}

export function clearPendingTimer(jobId: string): void {
  const timer = pendingTimers.get(jobId);
  if (timer) {
    clearTimeout(timer);
    pendingTimers.delete(jobId);
  }
}

function backoffDelayFor(retryIndex: number): number {
  return BACKOFF_DELAYS_MS[Math.min(retryIndex, BACKOFF_DELAYS_MS.length - 1)];
}

/**
 * Sign a payload with HMAC-SHA256 using WEBHOOK_SECRET env var.
 * The signed message is `${timestamp}.${payload}`, following the
 * timestamped signature scheme used by Stripe/GitHub webhooks.
 * Returns hex digest, or empty string if no secret is configured.
 */
function signPayload(payload: string, timestamp: number): string {
  const secret = process.env.WEBHOOK_SECRET;
  if (!secret) return "";
  return createHmac("sha256", secret)
    .update(`${timestamp}.${payload}`)
    .digest("hex");
}

/**
 * Deliver a webhook with HMAC-SHA256 signature header and up to `retries` attempts.
 * Recomputes timestamp and HMAC signature on each attempt. Enforces a 10s
 * fetch timeout per attempt.
 * Deliver a webhook with HMAC-SHA256 signature header and exponential backoff
 * retries (1s, 5s, 30s). Resolves when the job reaches a terminal state
 * (delivered or dead_letter).
 */
export async function deliverWebhook(
  jobId: string,
  result: SimulateResult,
  retries = DEFAULT_MAX_RETRIES,
): Promise<void> {
  const job = jobs.get(jobId);
  if (!job) return;
  job.result = result;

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
  const payload = JSON.stringify({ jobId, ...result });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = signPayload(payload, timestamp);
  const maxAttempts = retries + 1;

  return new Promise<void>((resolve) => {
    const runAttempt = (attemptNum: number): void => {
      const current = jobs.get(jobId);
      if (!current) {
        resolve();
        return;
      }
      current.attempts = attemptNum;

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (signature) {
        headers["X-Signature-SHA256"] = `t=${timestamp},v1=${signature}`;
        const secret = process.env.WEBHOOK_SECRET;
        if (secret) {
          headers["X-Webhook-Signature"] =
            `sha256=${createHmac("sha256", secret).update(payload).digest("hex")}`;
        }
      }

      fetch(current.webhookUrl, {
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
      })
        .then((res) => {
          if (res.ok) {
            current.status = "delivered";
            current.deliveryStatus = "delivered";
            current.completedAt = new Date().toISOString();
            current.errorMessage = undefined;
            current.nextRetryAt = undefined;
            clearPendingTimer(jobId);
            resolve();
            return;
          }

          if (attemptNum <= retries) {
            const delay = backoffDelayFor(attemptNum - 1);
            current.nextRetryAt = new Date(Date.now() + delay).toISOString();
            clearPendingTimer(jobId);
            const timer = setTimeout(() => {
              pendingTimers.delete(jobId);
              runAttempt(attemptNum + 1);
            }, delay);
            pendingTimers.set(jobId, timer);
            return;
          }

          current.status = "dead_letter";
          current.deliveryStatus = "dead_letter";
          current.completedAt = new Date().toISOString();
          current.errorMessage = "All retry attempts exhausted";
          current.nextRetryAt = undefined;
          clearPendingTimer(jobId);
          resolve();
        })
        .catch(() => {
          if (attemptNum <= retries) {
            const delay = backoffDelayFor(attemptNum - 1);
            current.nextRetryAt = new Date(Date.now() + delay).toISOString();
            clearPendingTimer(jobId);
            const timer = setTimeout(() => {
              pendingTimers.delete(jobId);
              runAttempt(attemptNum + 1);
            }, delay);
            pendingTimers.set(jobId, timer);
            return;
          }

          current.status = "dead_letter";
          current.deliveryStatus = "dead_letter";
          current.completedAt = new Date().toISOString();
          current.errorMessage = "All retry attempts exhausted";
          current.nextRetryAt = undefined;
          clearPendingTimer(jobId);
          resolve();
        });
    };

    runAttempt(1);
  });
}

/**
 * Manually trigger redelivery of a dead-lettered webhook job.
 * Returns true if the job was found and reset for redelivery.
 */
export async function retryDeadLetter(
  jobId: string,
  result?: SimulateResult,
): Promise<boolean> {
  const job = jobs.get(jobId);
  if (!job) return false;
  if (job.deliveryStatus !== "dead_letter") return false;

  clearPendingTimer(jobId);

  job.status = "pending";
  job.deliveryStatus = "pending";
  job.completedAt = undefined;
  job.errorMessage = undefined;
  job.attempts = 0;
  job.nextRetryAt = undefined;

  if (result) {
    void deliverWebhook(jobId, result);
  } else if (job.result) {
    void deliverWebhook(jobId, job.result);
  }
  return true;
}

export function getPendingTimers(): string[] {
  return [...pendingTimers.keys()];
}
