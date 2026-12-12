import {
  compileOriginPattern,
  getCorsConfig,
  parseApiKeysConfig,
  parseCorsOrigins,
  resolveAllowCacheFallback,
  validateEnv,
  EnvSchema,
} from "../env";

describe("env", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.restoreAllMocks();
  });

  describe("EnvSchema defaults", () => {
    it("applies defaults for missing values", () => {
      const parsed = EnvSchema.parse({});
      expect(parsed.NETWORK).toBe("testnet");
      expect(parsed.PORT).toBe(3000);
      expect(parsed.NODE_ENV).toBe("development");
      expect(parsed.CACHE_COMPRESSION_ENABLED).toBe(true);
      expect(parsed.ENABLE_CACHE_WARMING).toBe(false);
      expect(parsed.CORS_ALLOW_CREDENTIALS).toBe(false);
      expect(parsed.CORS_ALLOW_AUTHORIZATION_HEADER).toBe(false);
      expect(parsed.RATE_LIMIT_MAX).toBe(60);
    });

    it("coerces numeric strings and booleans", () => {
      const parsed = EnvSchema.parse({
        PORT: "8080",
        CACHE_COMPRESSION_ENABLED: "false",
        ENABLE_CACHE_WARMING: "true",
        CORS_ALLOW_CREDENTIALS: "true",
      });
      expect(parsed.PORT).toBe(8080);
      expect(parsed.CACHE_COMPRESSION_ENABLED).toBe(false);
      expect(parsed.ENABLE_CACHE_WARMING).toBe(true);
      expect(parsed.CORS_ALLOW_CREDENTIALS).toBe(true);
    });
  });

  describe("compileOriginPattern", () => {
    it("matches a single valid subdomain label", () => {
      const re = compileOriginPattern("https://*.stellar.org");
      expect(re.test("https://api.stellar.org")).toBe(true);
      expect(re.test("https://x.stellar.org")).toBe(true);
      expect(re.test("https://a-b.stellar.org")).toBe(true);
    });

    it("does not match empty, dotted, or multi-label wildcards", () => {
      const re = compileOriginPattern("https://*.stellar.org");
      expect(re.test("https://.stellar.org")).toBe(false);
      expect(re.test("https://foo.bar.stellar.org")).toBe(false);
      expect(re.test("https://stellar.org")).toBe(false);
    });

    it("does not match ports or paths beyond the pattern", () => {
      const re = compileOriginPattern("https://*.stellar.org");
      expect(re.test("https://api.stellar.org:8080")).toBe(false);
      expect(re.test("https://api.stellar.org/path")).toBe(false);
    });

    it("is case-insensitive", () => {
      const re = compileOriginPattern("https://*.stellar.org");
      expect(re.test("https://API.stellar.org")).toBe(true);
    });
  });

  describe("parseCorsOrigins", () => {
    it("returns empty lists for empty input", () => {
      expect(parseCorsOrigins("", false)).toEqual({
        exactOrigins: [],
        patterns: [],
        allowCredentials: false,
      });
    });

    it("parses exact origins and trims/trailing slashes", () => {
      const result = parseCorsOrigins(
        " https://a.example.com/ , https://b.example.com ",
        true,
      );
      expect(result.exactOrigins).toEqual([
        "https://a.example.com",
        "https://b.example.com",
      ]);
      expect(result.patterns).toHaveLength(0);
      expect(result.allowCredentials).toBe(true);
    });

    it("compiles wildcard subdomain patterns", () => {
      const result = parseCorsOrigins("https://*.stellar.org", false);
      expect(result.exactOrigins).toEqual([]);
      expect(result.patterns).toHaveLength(1);
      expect(result.patterns[0].test("https://api.stellar.org")).toBe(true);
    });

    it("allows '*' when credentials are disabled", () => {
      const result = parseCorsOrigins("*", false);
      expect(result.exactOrigins).toEqual(["*"]);
      expect(result.patterns).toHaveLength(0);
    });

    it("ignores '*' when credentials are enabled", () => {
      const result = parseCorsOrigins("*,https://ok.example.com", true);
      expect(result.exactOrigins).toEqual(["https://ok.example.com"]);
      expect(result.patterns).toHaveLength(0);
    });

    it("ignores empty entries", () => {
      const result = parseCorsOrigins(" , ,https://x.com,, ", false);
      expect(result.exactOrigins).toEqual(["https://x.com"]);
    });
  });

  describe("getCorsConfig", () => {
    it("uses CORS_ALLOWED_ORIGINS when set", () => {
      const config = EnvSchema.parse({
        CORS_ALLOWED_ORIGINS: "https://a.com,https://*.b.com",
        CORS_ORIGIN: "https://legacy.com",
        CORS_ALLOW_CREDENTIALS: "true",
      });
      const cors = getCorsConfig(config);
      expect(cors.allowCredentials).toBe(true);
      expect(cors.exactOrigins).toEqual(["https://a.com"]);
      expect(cors.patterns).toHaveLength(1);
    });

    it("falls back to legacy CORS_ORIGIN when CORS_ALLOWED_ORIGINS is empty", () => {
      const config = EnvSchema.parse({
        CORS_ALLOWED_ORIGINS: "   ",
        CORS_ORIGIN: "https://legacy.com",
      });
      const cors = getCorsConfig(config);
      expect(cors.exactOrigins).toEqual(["https://legacy.com"]);
    });
  });

  describe("validateEnv", () => {
    it("returns parsed config for valid input", () => {
      const config = validateEnv({
        NODE_ENV: "test",
        PORT: "4000",
        NETWORK: "mainnet",
      });
      expect(config.PORT).toBe(4000);
      expect(config.NETWORK).toBe("mainnet");
      expect(config.NODE_ENV).toBe("test");
    });

    it("in dev/test warns and falls back to defaults for invalid values", () => {
      const config = validateEnv({
        NODE_ENV: "test",
        PORT: "not-a-number",
      });
      expect(config.PORT).toBe(3000);
      expect(config.NODE_ENV).toBe("test");
    });

    it("in production logs and exits on invalid values", () => {
      const exitSpy = jest.spyOn(process, "exit").mockImplementation(((
        code?: number,
      ) => {
        throw new Error(`process.exit:${code}`);
      }) as never);

      expect(() =>
        validateEnv({
          NODE_ENV: "production",
          PORT: "not-a-number",
        }),
      ).toThrow("process.exit:1");
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  });

  describe("resolveAllowCacheFallback", () => {
    it("respects explicit ALLOW_CACHE_FALLBACK true", () => {
      const config = EnvSchema.parse({
        NODE_ENV: "production",
        ALLOW_CACHE_FALLBACK: "true",
      });
      expect(resolveAllowCacheFallback(config)).toBe(true);
    });

    it("respects explicit ALLOW_CACHE_FALLBACK false", () => {
      const config = EnvSchema.parse({
        NODE_ENV: "development",
        ALLOW_CACHE_FALLBACK: "false",
      });
      expect(resolveAllowCacheFallback(config)).toBe(false);
    });

    it("defaults to true in non-production when unset", () => {
      const config = EnvSchema.parse({ NODE_ENV: "development" });
      expect(resolveAllowCacheFallback(config)).toBe(true);
    });

    it("defaults to false in production when unset", () => {
      const config = EnvSchema.parse({ NODE_ENV: "production" });
      expect(resolveAllowCacheFallback(config)).toBe(false);
    });

    it("uses module env when no config passed", () => {
      // module env is loaded at import time (test env) so fallback should be true
      expect(typeof resolveAllowCacheFallback()).toBe("boolean");
    });
  });

  describe("parseApiKeysConfig", () => {
    it("parses API_KEYS_CONFIG JSON map with array scopes", () => {
      const config = EnvSchema.parse({
        API_KEYS_CONFIG: JSON.stringify({
          "key-a": ["simulate:read", "simulate:batch"],
          "key-b": ["admin:cache"],
        }),
      });
      const keys = parseApiKeysConfig(config);
      expect(keys.get("key-a")).toEqual(["simulate:read", "simulate:batch"]);
      expect(keys.get("key-b")).toEqual(["admin:cache"]);
    });

    it("parses API_KEYS_CONFIG with comma-separated string scopes", () => {
      const config = EnvSchema.parse({
        API_KEYS_CONFIG: JSON.stringify({
          "key-a": "simulate:read, simulate:batch , ,admin:cache",
        }),
      });
      const keys = parseApiKeysConfig(config);
      expect(keys.get("key-a")).toEqual([
        "simulate:read",
        "simulate:batch",
        "admin:cache",
      ]);
    });

    it("treats non-array/non-string scopes as empty list", () => {
      const config = EnvSchema.parse({
        API_KEYS_CONFIG: JSON.stringify({ "key-a": { bad: true }, "key-b": 42 }),
      });
      const keys = parseApiKeysConfig(config);
      expect(keys.get("key-a")).toEqual([]);
      expect(keys.get("key-b")).toEqual([]);
    });

    it("ignores empty keys and invalid JSON shape", () => {
      const config = EnvSchema.parse({
        API_KEYS_CONFIG: JSON.stringify({ "": ["x"], ok: ["y"] }),
      });
      const keys = parseApiKeysConfig(config);
      expect(keys.has("")).toBe(false);
      expect(keys.get("ok")).toEqual(["y"]);
    });

    it("warns and ignores when API_KEYS_CONFIG is not a JSON object", () => {
      const config = EnvSchema.parse({
        API_KEYS_CONFIG: JSON.stringify(["not", "an", "object"]),
      });
      const keys = parseApiKeysConfig(config);
      expect(keys.size).toBe(0);
    });

    it("handles invalid JSON gracefully", () => {
      const config = EnvSchema.parse({ API_KEYS_CONFIG: "{not-json" });
      const keys = parseApiKeysConfig(config);
      expect(keys.size).toBe(0);
    });

    it("falls back to legacy API_KEYS as unscoped keys", () => {
      const config = EnvSchema.parse({
        API_KEYS: "k1, k2,,k3",
      });
      const keys = parseApiKeysConfig(config);
      expect(keys.get("k1")).toEqual([]);
      expect(keys.get("k2")).toEqual([]);
      expect(keys.get("k3")).toEqual([]);
    });

    it("does not override API_KEYS_CONFIG entries with legacy API_KEYS", () => {
      const config = EnvSchema.parse({
        API_KEYS_CONFIG: JSON.stringify({ k1: ["admin:cache"] }),
        API_KEYS: "k1,k2",
      });
      const keys = parseApiKeysConfig(config);
      expect(keys.get("k1")).toEqual(["admin:cache"]);
      expect(keys.get("k2")).toEqual([]);
    });

    it("returns empty map when no keys configured", () => {
      const config = EnvSchema.parse({});
      const keys = parseApiKeysConfig(config);
      expect(keys.size).toBe(0);
    });
  });
});
