#!/usr/bin/env node
/**
 * sfe — Stellar Footprint Engine CLI
 *
 * Commands
 * --------
 *   sfe simulate <xdr> [--network <net>] [--json]
 *       Simulate a Soroban transaction XDR via the service and display the
 *       footprint, cost, and fee breakdown in a colourised terminal table.
 *
 *   sfe diff <xdr1> <xdr2> [--network <net>] [--json]
 *       Compare the footprints of two transaction XDRs and show additions,
 *       removals, and entries that moved between read-only / read-write.
 *
 *   sfe decode <xdr> [--type <type>] [--json]
 *       Decode an XDR envelope into human-readable JSON without hitting the RPC.
 *
 *   sfe cost <xdr> [--network <net>] [--json]
 *       Simulate a transaction and render the detailed fee / cost breakdown.
 *
 * Configuration
 * -------------
 *   SFE_BASE_URL   Base URL of the running service (default: http://localhost:3000)
 *   SFE_API_KEY    API key forwarded as the `x-api-key` header (optional)
 *   SFE_NETWORK    Default network when --network is omitted (default: testnet)
 */

import * as fs from "fs";
import * as http from "http";
import * as https from "https";
import * as path from "path";

import { Command } from "commander";

// ─────────────────────────────────────────────────────────────────────────────
// Colour helpers (no external dep — ANSI escapes directly)
// ─────────────────────────────────────────────────────────────────────────────

const isTTY = process.stdout.isTTY && process.env.NO_COLOR === undefined;

const c = {
  reset: (s: string) => (isTTY ? `\x1b[0m${s}\x1b[0m` : s),
  bold: (s: string) => (isTTY ? `\x1b[1m${s}\x1b[0m` : s),
  dim: (s: string) => (isTTY ? `\x1b[2m${s}\x1b[0m` : s),
  green: (s: string) => (isTTY ? `\x1b[32m${s}\x1b[0m` : s),
  red: (s: string) => (isTTY ? `\x1b[31m${s}\x1b[0m` : s),
  yellow: (s: string) => (isTTY ? `\x1b[33m${s}\x1b[0m` : s),
  cyan: (s: string) => (isTTY ? `\x1b[36m${s}\x1b[0m` : s),
  magenta: (s: string) => (isTTY ? `\x1b[35m${s}\x1b[0m` : s),
};

// ─────────────────────────────────────────────────────────────────────────────
// HTTP client (Node built-in — no additional dep required)
// ─────────────────────────────────────────────────────────────────────────────

export interface RequestOptions {
  method: "GET" | "POST" | "DELETE";
  path: string;
  body?: unknown;
  baseUrl?: string;
  apiKey?: string;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;

export function getCliVersion(): string {
  try {
    const pkgPath = path.resolve(__dirname, "../../package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
      version?: string;
    };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export function request<T>(opts: RequestOptions): Promise<T> {
  const baseUrl =
    opts.baseUrl ?? process.env["SFE_BASE_URL"] ?? "http://localhost:3000";
  const apiKey = opts.apiKey ?? process.env["SFE_API_KEY"];
  const timeoutMs =
    opts.timeoutMs ??
    (Number(process.env["SFE_TIMEOUT_MS"]) || DEFAULT_TIMEOUT_MS);

  const targetUrl = new URL(opts.path, baseUrl);
  const isHttps = targetUrl.protocol === "https:";
  const transport = isHttps ? https : http;
  const port = targetUrl.port
    ? parseInt(targetUrl.port, 10)
    : isHttps
      ? 443
      : 80;

  const bodyStr =
    opts.body !== undefined ? JSON.stringify(opts.body) : undefined;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (bodyStr)
    headers["Content-Length"] = Buffer.byteLength(bodyStr).toString();
  if (apiKey) headers["x-api-key"] = apiKey;

  return new Promise((resolve, reject) => {
    const req = transport.request(
      {
        hostname: targetUrl.hostname || "localhost",
        port,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: opts.method,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const statusCode = res.statusCode ?? 0;
          const raw = Buffer.concat(chunks).toString("utf8");
          let parsedBody: unknown;
          try {
            parsedBody = JSON.parse(raw);
          } catch {
            reject(
              new Error(
                `Non-JSON response (${statusCode}): ${raw.slice(0, 200)}`,
              ),
            );
            return;
          }

          if (statusCode < 200 || statusCode >= 300) {
            const errObj =
              typeof parsedBody === "object" && parsedBody !== null
                ? (parsedBody as {
                    error?: string;
                    detail?: string;
                    message?: string;
                  })
                : {};
            const detail =
              errObj.error ??
              errObj.detail ??
              errObj.message ??
              raw.slice(0, 200);
            reject(new Error(`HTTP ${statusCode}: ${detail}`));
            return;
          }

          resolve(parsedBody as T);
        });
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });
    req.on("error", reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Table renderer
// ─────────────────────────────────────────────────────────────────────────────

function table(rows: [string, string][], title?: string): void {
  if (title) console.log(`\n${c.bold(title)}`);

  const keyWidth = Math.max(...rows.map(([k]) => k.length));
  for (const [key, value] of rows) {
    const padded = key.padEnd(keyWidth);
    console.log(`  ${c.dim(padded)}  ${value}`);
  }
}

function footprintSection(
  label: string,
  entries: (FootprintEntry | string)[],
): void {
  if (!entries.length) return;
  console.log(`\n${c.bold(label)} ${c.dim(`(${entries.length} entries)`)}`);
  for (const rawEntry of entries) {
    const e: FootprintEntry =
      typeof rawEntry === "string" ? { xdr: rawEntry } : rawEntry;
    const type = e.type ?? "Unknown";
    const coloured =
      type === "ContractData" || type === "contractData"
        ? c.cyan(type)
        : type === "ContractCode" || type === "contractCode"
          ? c.magenta(type)
          : type === "Account" || type === "account"
            ? c.yellow(type)
            : c.dim(type);

    const id = e.contractId ? c.dim(` · ${e.contractId.slice(0, 12)}…`) : "";
    console.log(`  ${coloured}${id}`);
    console.log(`    ${c.dim(e.xdr.slice(0, 60))}…`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Shared service types (minimal shapes; enough to render output)
// ─────────────────────────────────────────────────────────────────────────────

interface FootprintEntry {
  xdr: string;
  type?: string;
  contractId?: string;
}

interface RawFootprint {
  readOnly: string[];
  readWrite: string[];
}

interface SimulateResponse {
  success: boolean;
  footprint?: {
    readOnly: FootprintEntry[];
    readWrite: FootprintEntry[];
  };
  rawFootprint?: RawFootprint;
  footprintStats?: {
    readOnlyCount: number;
    readWriteCount: number;
    totalEntries: number;
    estimatedSizeBytes: number;
  };
  cost?: { cpuInsns: string; memBytes: string };
  resourceFee?: string;
  contracts?: string[];
  warnings?: string[];
  error?: string;
}

interface DiffResponse {
  success: boolean;
  data?: {
    added: RawFootprint;
    removed: RawFootprint;
    unchanged: RawFootprint;
  };
  error?: string;
}

interface DecodeResponse {
  success: boolean;
  type?: string;
  decoded?: unknown;
  error?: string;
}

interface CostResponse {
  baseFee: string;
  resourceFee: string;
  inclusionFee: string;
  totalStroops: string;
  totalXlm: string;
  breakdown?: {
    cpuFee: string;
    memoryFee: string;
    readFee: string;
    overheadFee: string;
  };
}

function extractRawFootprint(sim: SimulateResponse): RawFootprint {
  if (sim.rawFootprint) {
    return {
      readOnly: sim.rawFootprint.readOnly ?? [],
      readWrite: sim.rawFootprint.readWrite ?? [],
    };
  }
  return {
    readOnly: (sim.footprint?.readOnly ?? []).map((e) => e.xdr),
    readWrite: (sim.footprint?.readWrite ?? []).map((e) => e.xdr),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Command handlers
// ─────────────────────────────────────────────────────────────────────────────

export async function handleSimulate(
  xdr: string,
  opts: { network: string; json: boolean; baseUrl?: string; apiKey?: string },
): Promise<void> {
  const spinner = isTTY ? startSpinner("Simulating transaction…") : null;

  let result: SimulateResponse;
  try {
    result = await request<SimulateResponse>({
      method: "POST",
      path: "/api/v1/simulate",
      body: { xdr, network: opts.network },
      baseUrl: opts.baseUrl,
      apiKey: opts.apiKey,
    });
  } catch (err) {
    if (spinner) stopSpinner(spinner);
    die(`Request failed: ${(err as Error).message}`);
  }

  if (spinner) stopSpinner(spinner);

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (!result.success) {
    die(`Simulation error: ${result.error ?? "unknown error"}`);
  }

  console.log(
    `\n${c.bold("Simulate")} · network=${c.cyan(opts.network)} · ${
      result.success ? c.green("✓ success") : c.red("✗ failed")
    }`,
  );

  // Footprint summary
  if (result.footprintStats) {
    const s = result.footprintStats;
    table(
      [
        ["Read-only entries", String(s.readOnlyCount)],
        ["Read-write entries", String(s.readWriteCount)],
        ["Total entries", String(s.totalEntries)],
        ["Footprint size", `${s.estimatedSizeBytes} bytes`],
      ],
      "Footprint",
    );
  }

  // Cost
  if (result.cost) {
    table(
      [
        ["CPU instructions", Number(result.cost.cpuInsns).toLocaleString()],
        ["Memory bytes", Number(result.cost.memBytes).toLocaleString()],
        ...(result.resourceFee
          ? ([["Resource fee", `${result.resourceFee} stroops`]] as [
              string,
              string,
            ][])
          : []),
      ],
      "Resource Cost",
    );
  }

  // Contracts
  if (result.contracts?.length) {
    table(
      result.contracts.map((id) => ["Contract", c.cyan(id)]),
      "Contracts Touched",
    );
  }

  // Footprint entries
  if (result.footprint) {
    footprintSection("Read-only", result.footprint.readOnly);
    footprintSection("Read-write", result.footprint.readWrite);
  }

  // Warnings
  if (result.warnings?.length) {
    console.log(`\n${c.yellow("Warnings")}`);
    for (const w of result.warnings) {
      console.log(`  ${c.yellow("⚠")} ${w}`);
    }
  }

  console.log();
}

export async function handleDiff(
  xdr1: string,
  xdr2: string,
  opts: { network: string; json: boolean; baseUrl?: string; apiKey?: string },
): Promise<void> {
  const spinner = isTTY ? startSpinner("Diffing footprints…") : null;

  let result: DiffResponse;
  try {
    const [sim1, sim2] = await Promise.all([
      request<SimulateResponse>({
        method: "POST",
        path: "/api/v1/simulate",
        body: { xdr: xdr1, network: opts.network },
        baseUrl: opts.baseUrl,
        apiKey: opts.apiKey,
      }),
      request<SimulateResponse>({
        method: "POST",
        path: "/api/v1/simulate",
        body: { xdr: xdr2, network: opts.network },
        baseUrl: opts.baseUrl,
        apiKey: opts.apiKey,
      }),
    ]);

    if (!sim1.success) {
      if (spinner) stopSpinner(spinner);
      die(`Simulation error for xdr1: ${sim1.error ?? "unknown error"}`);
    }
    if (!sim2.success) {
      if (spinner) stopSpinner(spinner);
      die(`Simulation error for xdr2: ${sim2.error ?? "unknown error"}`);
    }

    const before = extractRawFootprint(sim1);
    const after = extractRawFootprint(sim2);

    result = await request<DiffResponse>({
      method: "POST",
      path: "/api/v1/footprint/diff",
      body: { before, after },
      baseUrl: opts.baseUrl,
      apiKey: opts.apiKey,
    });
  } catch (err) {
    if (spinner) stopSpinner(spinner);
    die(`Request failed: ${(err as Error).message}`);
  }

  if (spinner) stopSpinner(spinner);

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (!result.success || !result.data) {
    die(`Diff error: ${result.error ?? "unknown error"}`);
  }

  const d = result.data;

  console.log(
    `\n${c.bold("Footprint Diff")} · network=${c.cyan(opts.network)}`,
  );

  const addedCount =
    (d.added.readOnly?.length ?? 0) + (d.added.readWrite?.length ?? 0);
  const removedCount =
    (d.removed.readOnly?.length ?? 0) + (d.removed.readWrite?.length ?? 0);
  const unchangedCount =
    (d.unchanged.readOnly?.length ?? 0) + (d.unchanged.readWrite?.length ?? 0);

  table([
    ["Added entries", addedCount > 0 ? c.green(`+${addedCount}`) : "0"],
    ["Removed entries", removedCount > 0 ? c.red(`-${removedCount}`) : "0"],
    ["Unchanged entries", String(unchangedCount)],
  ]);

  if (addedCount) {
    footprintSection(c.green("+ Added (read-only)"), d.added.readOnly ?? []);
    footprintSection(c.green("+ Added (read-write)"), d.added.readWrite ?? []);
  }
  if (removedCount) {
    footprintSection(c.red("- Removed (read-only)"), d.removed.readOnly ?? []);
    footprintSection(
      c.red("- Removed (read-write)"),
      d.removed.readWrite ?? [],
    );
  }

  console.log();
}

export async function handleDecode(
  xdr: string,
  opts: { type: string; json: boolean; baseUrl?: string; apiKey?: string },
): Promise<void> {
  const spinner = isTTY ? startSpinner("Decoding XDR…") : null;

  let result: DecodeResponse;
  try {
    const qs = `?xdr=${encodeURIComponent(xdr)}&type=${encodeURIComponent(opts.type)}`;
    result = await request<DecodeResponse>({
      method: "GET",
      path: `/api/v1/decode${qs}`,
      baseUrl: opts.baseUrl,
      apiKey: opts.apiKey,
    });
  } catch (err) {
    if (spinner) stopSpinner(spinner);
    die(`Request failed: ${(err as Error).message}`);
  }

  if (spinner) stopSpinner(spinner);

  if (!result.success || result.decoded === undefined) {
    die(`Decode error: ${result.error ?? "unknown error"}`);
  }

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  // Always output JSON — this command's purpose is to show the decoded structure.
  console.log(JSON.stringify(result.decoded, null, 2));
}

export async function handleCost(
  xdr: string,
  opts: { network: string; json: boolean; baseUrl?: string; apiKey?: string },
): Promise<void> {
  // First simulate to get cpuInsns and memBytes
  const spinner = isTTY ? startSpinner("Simulating to retrieve cost…") : null;

  let simResult: SimulateResponse;
  try {
    simResult = await request<SimulateResponse>({
      method: "POST",
      path: "/api/v1/simulate",
      body: { xdr, network: opts.network },
      baseUrl: opts.baseUrl,
      apiKey: opts.apiKey,
    });
  } catch (err) {
    if (spinner) stopSpinner(spinner);
    die(`Request failed: ${(err as Error).message}`);
  }

  if (!simResult.success || !simResult.cost) {
    if (spinner) stopSpinner(spinner);
    die(`Simulation error: ${simResult.error ?? "No cost data returned"}`);
  }

  const { cpuInsns, memBytes } = simResult.cost;

  // Then fetch the detailed cost breakdown
  let costResult: CostResponse;
  try {
    const qs = `?cpuInsns=${encodeURIComponent(cpuInsns)}&memBytes=${encodeURIComponent(memBytes)}&network=${encodeURIComponent(opts.network)}`;
    costResult = await request<CostResponse>({
      method: "GET",
      path: `/api/v1/simulate/cost-breakdown${qs}`,
      baseUrl: opts.baseUrl,
      apiKey: opts.apiKey,
    });
  } catch (err) {
    if (spinner) stopSpinner(spinner);
    die(`Cost request failed: ${(err as Error).message}`);
  }

  if (spinner) stopSpinner(spinner);

  if (opts.json) {
    console.log(
      JSON.stringify({ simulate: simResult, cost: costResult }, null, 2),
    );
    return;
  }

  console.log(`\n${c.bold("Fee Summary")} · network=${c.cyan(opts.network)}`);

  table([
    ["CPU instructions", Number(cpuInsns).toLocaleString()],
    ["Memory bytes", Number(memBytes).toLocaleString()],
  ]);

  table(
    [
      ["Base fee", `${costResult.baseFee} stroops`],
      ["Inclusion fee", `${costResult.inclusionFee} stroops`],
      ["Resource fee", `${costResult.resourceFee} stroops`],
      ["Total fee", c.bold(`${costResult.totalStroops} stroops`)],
      ["Total fee (XLM)", c.green(costResult.totalXlm)],
    ],
    "Fee Breakdown",
  );

  if (costResult.breakdown) {
    table(
      [
        ["CPU fee", `${costResult.breakdown.cpuFee} stroops`],
        ["Memory fee", `${costResult.breakdown.memoryFee} stroops`],
        ["Read fee", `${costResult.breakdown.readFee} stroops`],
        ["Overhead fee", `${costResult.breakdown.overheadFee} stroops`],
      ],
      "Detailed Breakdown",
    );
  }

  console.log();
}

// ─────────────────────────────────────────────────────────────────────────────
// Spinner (TTY only — avoids polluting piped output)
// ─────────────────────────────────────────────────────────────────────────────

function startSpinner(message: string): NodeJS.Timeout {
  const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  let i = 0;
  process.stderr.write(`  ${frames[0]} ${message}`);
  return setInterval(() => {
    process.stderr.write(`\r  ${frames[i++ % frames.length]} ${message}`);
  }, 80);
}

function stopSpinner(timer: NodeJS.Timeout): void {
  clearInterval(timer);
  process.stderr.write("\r\x1b[K");
}

function die(message: string): never {
  console.error(`\n${c.red("Error:")} ${message}\n`);
  process.exit(1);
}

// ─────────────────────────────────────────────────────────────────────────────
// Program definition
// ─────────────────────────────────────────────────────────────────────────────

export function createProgram(): Command {
  const program = new Command();

  program
    .name("sfe")
    .description(
      "Stellar Footprint Engine CLI — simulate, diff, decode, and cost Soroban transactions",
    )
    .version(getCliVersion())
    .option(
      "--base-url <url>",
      "Override the service base URL (env: SFE_BASE_URL)",
    )
    .option("--api-key <key>", "Override the API key (env: SFE_API_KEY)");

  // sfe simulate <xdr>
  program
    .command("simulate <xdr>")
    .description(
      "Simulate a Soroban transaction XDR and display footprint + cost",
    )
    .option(
      "-n, --network <net>",
      "Stellar network",
      process.env["SFE_NETWORK"] ?? "testnet",
    )
    .option("--json", "Output raw JSON instead of formatted table", false)
    .action(
      async (xdr: string, opts: { network: string; json: boolean }, cmd) => {
        const parent = cmd.parent as Command;
        const globalOpts = parent.opts<{ baseUrl?: string; apiKey?: string }>();
        await handleSimulate(xdr, { ...opts, ...globalOpts });
      },
    );

  // sfe diff <xdr1> <xdr2>
  program
    .command("diff <xdr1> <xdr2>")
    .description("Compare footprints of two transaction XDRs")
    .option(
      "-n, --network <net>",
      "Stellar network",
      process.env["SFE_NETWORK"] ?? "testnet",
    )
    .option("--json", "Output raw JSON instead of formatted table", false)
    .action(
      async (
        xdr1: string,
        xdr2: string,
        opts: { network: string; json: boolean },
        cmd,
      ) => {
        const parent = cmd.parent as Command;
        const globalOpts = parent.opts<{ baseUrl?: string; apiKey?: string }>();
        await handleDiff(xdr1, xdr2, { ...opts, ...globalOpts });
      },
    );

  // sfe decode <xdr>
  program
    .command("decode <xdr>")
    .description("Decode an XDR string into human-readable JSON (no RPC call)")
    .option(
      "-t, --type <type>",
      "XDR type hint (transaction, operation, ledger_key, auth_entry)",
      "transaction",
    )
    .option("--json", "Output raw JSON (default for this command)", false)
    .action(async (xdr: string, opts: { type: string; json: boolean }, cmd) => {
      const parent = cmd.parent as Command;
      const globalOpts = parent.opts<{ baseUrl?: string; apiKey?: string }>();
      await handleDecode(xdr, { ...opts, ...globalOpts });
    });

  // sfe cost <xdr>
  program
    .command("cost <xdr>")
    .description(
      "Simulate a transaction and display detailed fee/cost breakdown",
    )
    .option(
      "-n, --network <net>",
      "Stellar network",
      process.env["SFE_NETWORK"] ?? "testnet",
    )
    .option("--json", "Output raw JSON instead of formatted table", false)
    .action(
      async (xdr: string, opts: { network: string; json: boolean }, cmd) => {
        const parent = cmd.parent as Command;
        const globalOpts = parent.opts<{ baseUrl?: string; apiKey?: string }>();
        await handleCost(xdr, { ...opts, ...globalOpts });
      },
    );

  return program;
}

if (require.main === module) {
  createProgram()
    .parseAsync(process.argv)
    .catch((err: Error) => {
      die(err.message);
    });
}
