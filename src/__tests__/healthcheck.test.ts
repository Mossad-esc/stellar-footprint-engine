import { spawn } from "child_process";
import http from "http";
import net from "net";
import path from "path";

const HEALTHCHECK_PATH = path.resolve(__dirname, "../../healthcheck.js");

interface HealthcheckResult {
  code: number | null;
  stdout: string;
  stderr: string;
  elapsed: number;
  timedOut: boolean;
}

function runHealthcheck(
  port: number,
  killAfterMs = 5000,
): Promise<HealthcheckResult> {
  return new Promise((resolve) => {
    const start = Date.now();
    const child = spawn(process.execPath, [HEALTHCHECK_PATH], {
      env: { ...process.env, PORT: String(port) },
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, killAfterMs);

    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, elapsed: Date.now() - start, timedOut });
    });
  });
}

describe("healthcheck.js", () => {
  const servers: Array<http.Server | net.Server> = [];
  const sockets = new Set<net.Socket>();

  afterEach(async () => {
    for (const socket of sockets) {
      socket.destroy();
    }
    sockets.clear();

    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolve) => {
            if (!server.listening) {
              resolve();
              return;
            }
            server.close(() => resolve());
          }),
      ),
    );
  });

  function listen(server: http.Server | net.Server): Promise<number> {
    servers.push(server);
    server.on("connection", (socket: net.Socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    return new Promise((resolve) => {
      server.listen(0, "localhost", () => {
        const address = server.address();
        resolve(typeof address === "object" && address ? address.port : 0);
      });
    });
  }

  it("exits 0 when GET /api/v1/health/live returns 200", async () => {
    let requestedUrl: string | undefined;
    const server = http.createServer((req, res) => {
      requestedUrl = req.url;
      res.writeHead(200);
      res.end();
    });
    const port = await listen(server);

    const result = await runHealthcheck(port);

    expect(requestedUrl).toBe("/api/v1/health/live");
    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr.trimEnd()).toBe("STATUS: 200");
  });

  it("exits 1 when the server responds with 308", async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(308, { Location: "/api/v1/health/live" });
      res.end();
    });
    const port = await listen(server);

    const result = await runHealthcheck(port);

    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr.trimEnd()).toBe("STATUS: 308");
  });

  it("exits 1 after ~2s with one timeout error when the socket hangs", async () => {
    const server = http.createServer(() => {
      // Intentionally leave the request hanging.
    });
    const port = await listen(server);

    const result = await runHealthcheck(port, 4500);

    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(1);
    expect(result.elapsed).toBeGreaterThanOrEqual(1800);
    expect(result.elapsed).toBeLessThan(4500);
    expect(result.stdout).toBe("");
    expect(result.stderr.trimEnd().split(/\r?\n/)).toEqual([
      "ERROR: Healthcheck timeout",
    ]);
  }, 10000);

  it("logs a single error line to stderr when connection is refused", async () => {
    const server = net.createServer();
    const port = await listen(server);
    await new Promise<void>((resolve) => server.close(() => resolve()));

    const result = await runHealthcheck(port);

    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    const errorLines = result.stderr.trimEnd().split(/\r?\n/);
    expect(errorLines).toHaveLength(1);
    expect(errorLines[0]).toMatch(/^ERROR:/);
  });
});
