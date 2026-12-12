import { EnvSchema, RpcUrlListSchema, validateEnv } from "../env";

describe("RpcUrlListSchema", () => {
  it("accepts a single URL", () => {
    expect(
      RpcUrlListSchema.safeParse("https://soroban-testnet.stellar.org").success,
    ).toBe(true);
  });

  it("accepts comma-separated multi-RPC URLs", () => {
    expect(
      RpcUrlListSchema.safeParse("https://a.example,https://b.example").success,
    ).toBe(true);
  });

  it("accepts whitespace and semicolon separated multi-RPC URLs", () => {
    expect(
      RpcUrlListSchema.safeParse(
        "https://a.example https://b.example;https://c.example",
      ).success,
    ).toBe(true);
  });

  it("rejects a malformed URL inside a comma-separated list", () => {
    const result = RpcUrlListSchema.safeParse("https://a.example,not-a-url");
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0].message).toContain("not-a-url");
    }
  });

  it("rejects non-http(s) protocols", () => {
    expect(RpcUrlListSchema.safeParse("ftp://a.example").success).toBe(false);
  });

  it("allows an empty value (network unconfigured)", () => {
    expect(RpcUrlListSchema.safeParse("").success).toBe(true);
  });
});

describe("EnvSchema RPC defaults", () => {
  it("does not default MAINNET_RPC_URL to a placeholder endpoint", () => {
    const parsed = EnvSchema.parse({});
    expect(parsed.MAINNET_RPC_URL).toBe("");
    expect(parsed.MAINNET_RPC_URL).not.toContain("placeholder");
  });
});

describe("validateEnv in production", () => {
  let exitSpy: jest.SpyInstance;

  beforeEach(() => {
    exitSpy = jest.spyOn(process, "exit").mockImplementation(((
      code?: number,
    ) => {
      throw new Error(`process.exit(${code})`);
    }) as never);
  });

  afterEach(() => {
    exitSpy.mockRestore();
  });

  it("succeeds with comma-separated TESTNET_RPC_URL", () => {
    const config = validateEnv({
      NODE_ENV: "production",
      TESTNET_RPC_URL: "https://a.example,https://b.example",
    });

    expect(exitSpy).not.toHaveBeenCalled();
    expect(config.TESTNET_RPC_URL).toBe("https://a.example,https://b.example");
  });

  it("exits when a comma-separated list contains a malformed URL", () => {
    expect(() =>
      validateEnv({
        NODE_ENV: "production",
        TESTNET_RPC_URL: "https://a.example,not-a-url",
      }),
    ).toThrow("process.exit(1)");
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});
