const mockGetNodeAutoInstrumentations = jest.fn(() => []);
const mockStart = jest.fn();
const mockShutdown = jest.fn();
const mockNodeSDKInstance = {
  start: mockStart,
  shutdown: mockShutdown,
};
const mockNodeSDK = jest.fn(() => mockNodeSDKInstance);

jest.mock("@opentelemetry/auto-instrumentations-node", () => ({
  getNodeAutoInstrumentations: (...args: unknown[]) =>
    mockGetNodeAutoInstrumentations(...args),
}));
jest.mock("@opentelemetry/sdk-node", () => ({
  NodeSDK: function (...args: unknown[]) {
    return mockNodeSDK(...args);
  },
}));
jest.mock("@opentelemetry/exporter-trace-otlp-http", () => ({
  OTLPTraceExporter: jest.fn(),
}));

type TracingModule = typeof import("../tracing");

function freshRequireTracing(): TracingModule {
  jest.resetModules();
  return require("../tracing");
}

describe("tracing (#306)", () => {
  const ENV_VARS = ["OTEL_EXPORTER_OTLP_ENDPOINT", "OTEL_SDK_DISABLED"];

  beforeEach(() => {
    jest.clearAllMocks();
    for (const key of ENV_VARS) {
      delete process.env[key];
    }
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://localhost:4318";
  });

  afterEach(() => {
    for (const key of ENV_VARS) {
      delete process.env[key];
    }
  });

  it("isTracingEnabled returns false when OTEL_SDK_DISABLED=true", () => {
    process.env.OTEL_SDK_DISABLED = "true";
    const { isTracingEnabled } = freshRequireTracing();
    expect(isTracingEnabled()).toBe(false);
  });

  it("isTracingEnabled returns true with endpoint configured and no disable flag", () => {
    const { isTracingEnabled } = freshRequireTracing();
    expect(isTracingEnabled()).toBe(true);
  });

  it("initTracing is a no-op when OTEL_SDK_DISABLED=true", () => {
    process.env.OTEL_SDK_DISABLED = "true";
    const { initTracing } = freshRequireTracing();
    expect(initTracing()).toBeNull();
    expect(mockGetNodeAutoInstrumentations).not.toHaveBeenCalled();
    expect(mockNodeSDK).not.toHaveBeenCalled();
  });

  it("disables fs auto-instrumentation via getNodeAutoInstrumentations options", () => {
    const { initTracing } = freshRequireTracing();
    initTracing();
    expect(mockGetNodeAutoInstrumentations).toHaveBeenCalledWith({
      "@opentelemetry/instrumentation-fs": { enabled: false },
    });
    expect(mockStart).toHaveBeenCalled();
  });

  it("degrades gracefully when sdk.start() throws", () => {
    mockStart.mockImplementation(() => {
      throw new Error("start failed");
    });
    const { initTracing } = freshRequireTracing();
    const { logger } = require("../utils/logger");
    const warnSpy = jest.spyOn(logger, "warn");
    expect(() => initTracing()).not.toThrow();
    const sdk = initTracing();
    expect(sdk).not.toBeNull();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});
