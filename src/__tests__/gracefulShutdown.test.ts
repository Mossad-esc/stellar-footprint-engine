/**
 * Graceful-shutdown wiring (issue #302).
 *
 * Verifies that `shutdownTracing()` is included in the shutdown cleanup
 * and awaited before `process.exit`, so pending OpenTelemetry spans are
 * flushed instead of being lost on SIGTERM/SIGINT.
 */

jest.mock("../tracing", () => ({
  ...jest.requireActual("../tracing"),
  initTracing: jest.fn(),
  shutdownTracing: jest.fn(),
}));
jest.mock("../services/cache", () => ({
  ...jest.requireActual("../services/cache"),
  closeCache: jest.fn(),
}));
jest.mock("../middleware/counterStore", () => ({
  ...jest.requireActual("../middleware/counterStore"),
  closeCounterStore: jest.fn(),
}));

import type { Server } from "http";

// Import the module under test AFTER mocks are set up (jest.mock is hoisted).
import { createGracefulShutdownHandler } from "../index";
import { closeCounterStore } from "../middleware/counterStore";
import { closeCache } from "../services/cache";
import { shutdownTracing } from "../tracing";

const mockShutdownTracing = shutdownTracing as jest.MockedFunction<
  typeof shutdownTracing
>;
const mockCloseCache = closeCache as jest.MockedFunction<typeof closeCache>;
const mockCloseCounterStore = closeCounterStore as jest.MockedFunction<
  typeof closeCounterStore
>;

function makeFakeServer(serverErr?: Error) {
  const close = jest.fn((callback?: (err?: Error) => void) => {
    callback?.(serverErr);
  });
  const server = {
    close,
  } as unknown as Pick<Server, "close">;
  return { server, close };
}

async function flushAsync(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

async function flushSeveralTimes(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await flushAsync();
  }
}

describe("createGracefulShutdownHandler", () => {
  let order: string[];
  let exitSpy: jest.SpyInstance<never, [code?: number]>;

  beforeEach(() => {
    order = [];
    jest.clearAllMocks();

    mockCloseCache.mockImplementation(async () => {
      order.push("closeCache");
    });
    mockCloseCounterStore.mockImplementation(async () => {
      order.push("closeCounterStore");
    });
    mockShutdownTracing.mockImplementation(async () => {
      order.push("shutdownTracing");
    });

    exitSpy = jest.spyOn(process, "exit").mockImplementation(((
      code?: number,
    ) => {
      order.push(`exit:${code ?? 0}`);
      return undefined;
    }) as typeof process.exit);
  });

  afterEach(() => {
    exitSpy.mockRestore();
  });

  it("awaits shutdownTracing() before process.exit on SIGTERM", async () => {
    let resolveTracing: () => void = () => undefined;
    mockShutdownTracing.mockImplementation(() => {
      order.push("shutdownTracing:start");
      return new Promise<void>((resolve) => {
        resolveTracing = () => {
          order.push("shutdownTracing:done");
          resolve();
        };
      });
    });

    const { server, close } = makeFakeServer();
    const shutdown = createGracefulShutdownHandler(server);

    shutdown("SIGTERM");
    await flushSeveralTimes();

    expect(close).toHaveBeenCalledTimes(1);
    expect(mockCloseCache).toHaveBeenCalledTimes(1);
    expect(mockCloseCounterStore).toHaveBeenCalledTimes(1);
    expect(mockShutdownTracing).toHaveBeenCalledTimes(1);
    // Exit must not happen while the tracing flush is still pending.
    expect(exitSpy).not.toHaveBeenCalled();

    resolveTracing();
    await flushSeveralTimes();

    expect(exitSpy).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(order.indexOf("shutdownTracing:done")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("shutdownTracing:done")).toBeLessThan(
      order.indexOf("exit:0"),
    );
  });

  it("still exits when shutdownTracing() rejects", async () => {
    mockShutdownTracing.mockRejectedValue(new Error("exporter unavailable"));

    const { server } = makeFakeServer();
    const shutdown = createGracefulShutdownHandler(server);

    shutdown("SIGINT");
    await flushSeveralTimes();

    expect(mockShutdownTracing).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it("still flushes tracing and exits with code 1 when the server fails to close", async () => {
    const { server } = makeFakeServer(new Error("close failed"));
    const shutdown = createGracefulShutdownHandler(server);

    shutdown("SIGTERM");
    await flushSeveralTimes();

    expect(mockShutdownTracing).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(order.indexOf("shutdownTracing")).toBeLessThan(
      order.indexOf("exit:1"),
    );
  });

  it("ignores subsequent signals once shutdown has started", async () => {
    const { server } = makeFakeServer();
    const shutdown = createGracefulShutdownHandler(server);

    shutdown("SIGTERM");
    shutdown("SIGINT");
    await flushSeveralTimes();

    expect(mockShutdownTracing).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(0);
  });
});
