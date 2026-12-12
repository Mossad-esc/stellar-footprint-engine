const startSpanMock = jest.fn();
const endSpanMock = jest.fn();
const recordExceptionMock = jest.fn();
const setStatusMock = jest.fn();
const startActiveSpanMock = jest.fn();
const injectMock = jest.fn();
const shutdownMock = jest.fn();
const startMock = jest.fn();
const NodeSDKCtor = jest.fn().mockImplementation(() => ({
  start: startMock,
  shutdown: shutdownMock,
}));
const OTLPTraceExporterCtor = jest.fn().mockImplementation(() => ({}));
const getNodeAutoInstrumentationsMock = jest.fn().mockReturnValue(["inst"]);

jest.mock("@opentelemetry/sdk-node", () => ({
  NodeSDK: NodeSDKCtor,
}));
jest.mock("@opentelemetry/auto-instrumentations-node", () => ({
  getNodeAutoInstrumentations: getNodeAutoInstrumentationsMock,
}));
jest.mock("@opentelemetry/exporter-trace-otlp-http", () => ({
  OTLPTraceExporter: OTLPTraceExporterCtor,
}));
jest.mock("@opentelemetry/api", () => {
  const actual = jest.requireActual("@opentelemetry/api");
  return {
    ...actual,
    trace: {
      getTracer: jest.fn(() => ({
        startActiveSpan: startActiveSpanMock,
      })),
    },
    propagation: {
      inject: injectMock,
    },
    context: {
      active: jest.fn(() => ({ ctx: true })),
    },
  };
});

describe("tracing", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    process.env = { ...originalEnv };
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    delete process.env.OTEL_SERVICE_NAME;

    startActiveSpanMock.mockImplementation(
      (_name: string, _opts: unknown, cb: (span: any) => any) => {
        const span = {
          end: endSpanMock,
          recordException: recordExceptionMock,
          setStatus: setStatusMock,
        };
        return cb(span);
      },
    );
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("isTracingEnabled reflects OTEL_EXPORTER_OTLP_ENDPOINT", async () => {
    const tracing = await import("../tracing");
    expect(tracing.isTracingEnabled()).toBe(false);
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://otel:4318/v1/traces";
    expect(tracing.isTracingEnabled()).toBe(true);
  });

  it("initTracing returns null when disabled", async () => {
    const tracing = await import("../tracing");
    expect(tracing.initTracing()).toBeNull();
    expect(NodeSDKCtor).not.toHaveBeenCalled();
  });

  it("initTracing initializes NodeSDK when enabled and is idempotent", async () => {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://otel:4318/v1/traces";
    process.env.OTEL_SERVICE_NAME = "svc-test";
    const tracing = await import("../tracing");

    const sdk1 = tracing.initTracing();
    const sdk2 = tracing.initTracing();

    expect(sdk1).not.toBeNull();
    expect(sdk2).toBe(sdk1);
    expect(OTLPTraceExporterCtor).toHaveBeenCalledTimes(1);
    expect(getNodeAutoInstrumentationsMock).toHaveBeenCalledTimes(1);
    expect(NodeSDKCtor).toHaveBeenCalledTimes(1);
    expect(NodeSDKCtor).toHaveBeenCalledWith(
      expect.objectContaining({
        serviceName: "svc-test",
      }),
    );
    expect(startMock).toHaveBeenCalledTimes(1);
  });

  it("initTracing uses default service name when OTEL_SERVICE_NAME not set", async () => {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://otel:4318/v1/traces";
    const tracing = await import("../tracing");
    tracing.initTracing();
    expect(NodeSDKCtor).toHaveBeenCalledWith(
      expect.objectContaining({
        serviceName: "stellar-footprint-service",
      }),
    );
  });

  it("shutdownTracing is a no-op when not initialized and shuts down when initialized", async () => {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://otel:4318/v1/traces";
    const tracing = await import("../tracing");

    await expect(tracing.shutdownTracing()).resolves.toBeUndefined();
    expect(shutdownMock).not.toHaveBeenCalled();

    tracing.initTracing();
    await tracing.shutdownTracing();
    expect(shutdownMock).toHaveBeenCalledTimes(1);

    // second shutdown after reset should no-op
    await tracing.shutdownTracing();
    expect(shutdownMock).toHaveBeenCalledTimes(1);
  });

  it("getTracer returns tracer and uses default/custom name", async () => {
    const { trace } = await import("@opentelemetry/api");
    const tracing = await import("../tracing");

    tracing.getTracer();
    tracing.getTracer("custom");
    expect((trace.getTracer as jest.Mock).mock.calls).toEqual([
      ["stellar-footprint-service"],
      ["custom"],
    ]);
  });

  it("withSpan returns fn result and ends span on success", async () => {
    const tracing = await import("../tracing");
    const result = await tracing.withSpan("op", async () => 42, { a: 1 });

    expect(result).toBe(42);
    expect(startActiveSpanMock).toHaveBeenCalledWith(
      "op",
      { attributes: { a: 1 } },
      expect.any(Function),
    );
    expect(endSpanMock).toHaveBeenCalledTimes(1);
    expect(recordExceptionMock).not.toHaveBeenCalled();
    expect(setStatusMock).not.toHaveBeenCalled();
  });

  it("withSpan records exception, sets status, ends span, and rethrows on Error", async () => {
    const tracing = await import("../tracing");
    const err = new Error("boom");

    await expect(
      tracing.withSpan("op.fail", async () => {
        throw err;
      }),
    ).rejects.toThrow("boom");

    expect(recordExceptionMock).toHaveBeenCalledWith(err);
    expect(setStatusMock).toHaveBeenCalledWith(
      expect.objectContaining({ code: 2, message: "boom" }),
    );
    expect(endSpanMock).toHaveBeenCalledTimes(1);
  });

  it("withSpan converts non-Error throws to Error", async () => {
    const tracing = await import("../tracing");

    await expect(
      tracing.withSpan("op.string", async () => {
        throw "bad";
      }),
    ).rejects.toBe("bad");

    expect(recordExceptionMock).toHaveBeenCalledTimes(1);
    const recorded = recordExceptionMock.mock.calls[0][0] as Error;
    expect(recorded).toBeInstanceOf(Error);
    expect(recorded.message).toBe("bad");
    expect(setStatusMock).toHaveBeenCalledWith(
      expect.objectContaining({ message: "bad" }),
    );
    expect(endSpanMock).toHaveBeenCalledTimes(1);
  });

  it("injectTraceHeaders injects into provided and default headers", async () => {
    const tracing = await import("../tracing");
    injectMock.mockImplementation((_ctx: unknown, carrier: Record<string, string>) => {
      carrier.traceparent = "00-abc-def-01";
    });

    const existing: Record<string, string> = { "x-a": "1" };
    const out = tracing.injectTraceHeaders(existing);
    expect(out).toBe(existing);
    expect(out.traceparent).toBe("00-abc-def-01");

    const out2 = tracing.injectTraceHeaders();
    expect(out2.traceparent).toBe("00-abc-def-01");
  });
});
