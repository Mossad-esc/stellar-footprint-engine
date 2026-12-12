import { sanitizeRpcError } from "../rpcErrorSanitizer";

describe("sanitizeRpcError", () => {
  // Known pattern mappings
  it("maps contract not found error", () => {
    expect(sanitizeRpcError("no such contract on ledger")).toEqual({
      message: "Contract not found on the specified network.",
    });
  });

  it("maps invalid XDR error", () => {
    expect(sanitizeRpcError("failed to decode transaction XDR")).toEqual({
      message: "Invalid transaction XDR provided.",
    });
  });

  it("maps insufficient balance error", () => {
    expect(sanitizeRpcError("account not found in ledger")).toEqual({
      message: "Source account not found or has insufficient balance.",
    });
  });

  // Resource limit error fixtures
  describe("Resource Limit Exceeded errors (RESOURCE_LIMIT_EXCEEDED)", () => {
    it("identifies CPU instructions limit overage and provides remediation", () => {
      const fixtures = [
        "Resource limit exceeded: cpu_instructions > 100000000",
        "exceeded instructions limit",
        "cpu_instructions limit of 100000000 exceeded",
        "exceeded cpu limit",
      ];

      for (const raw of fixtures) {
        const result = sanitizeRpcError(raw);
        expect(result).toEqual({
          message: "Transaction exceeded CPU instruction limit.",
          remediation:
            "Consider splitting the operation into multiple transactions or optimizing loops.",
          resourceExceeded: "cpu_instructions",
        });
      }
    });

    it("identifies memory bytes limit overage and provides remediation", () => {
      const fixtures = [
        "Resource limit exceeded: memory_bytes > 40000000",
        "exceeded memory limit",
        "memory_bytes limit of 40000000 exceeded",
      ];

      for (const raw of fixtures) {
        const result = sanitizeRpcError(raw);
        expect(result).toEqual({
          message: "Transaction exceeded memory limit.",
          remediation:
            "Reduce the contract's memory footprint by minimizing data structures or splitting operations.",
          resourceExceeded: "memory_bytes",
        });
      }
    });

    it("identifies footprint entries limit overage and provides remediation", () => {
      const fixtures = [
        "Resource limit exceeded: footprint_entries > 100",
        "exceeded footprint_entries limit",
        "footprint_entries limit of 100 exceeded",
      ];

      for (const raw of fixtures) {
        const result = sanitizeRpcError(raw);
        expect(result).toEqual({
          message: "Transaction exceeded footprint entry limit.",
          remediation:
            "Reduce the number of ledger keys accessed in a single transaction or split into multiple transactions.",
          resourceExceeded: "footprint_entries",
        });
      }
    });
  });

  it("maps host/wasm error", () => {
    expect(sanitizeRpcError("wasm trap: unreachable")).toEqual({
      message: "Contract execution failed during simulation.",
    });
  });

  it("maps network timeout error", () => {
    expect(sanitizeRpcError("ECONNREFUSED")).toEqual({
      message: "RPC network error. Please try again.",
    });
  });

  // Stack trace stripping
  it("strips stack traces from error strings", () => {
    const raw =
      "Something went wrong\n    at Object.<anonymous> (/app/src/services/simulator.ts:42:10)\n    at processTicksAndRejections (node:internal/process/task_queues:95:5)";
    const result = sanitizeRpcError(raw);
    expect(result.message).not.toContain("at Object");
    expect(result.message).not.toContain("simulator.ts");
  });

  // Internal URL stripping
  it("strips internal RPC provider URLs", () => {
    const raw =
      "Request failed: https://mainnet.stellar.validationcloud.io/v1/SECRETAPIKEY123456789";
    const result = sanitizeRpcError(raw);
    expect(result.message).not.toContain("validationcloud.io");
    expect(result.message).not.toContain("SECRETAPIKEY");
  });

  // File path stripping
  it("strips Unix file paths", () => {
    const raw = "Error loading /etc/stellar/config.json: permission denied";
    const result = sanitizeRpcError(raw);
    expect(result.message).not.toContain("/etc/stellar/config.json");
  });

  // Provider identifier stripping
  it("strips provider-specific API key identifiers in URL paths", () => {
    const raw = "Failed at /v1/abcdefghijklmnopqrstuvwxyz123456";
    const result = sanitizeRpcError(raw);
    expect(result.message).not.toContain("abcdefghijklmnopqrstuvwxyz123456");
  });

  // Actionable fallback
  it("returns a non-empty fallback for unknown errors", () => {
    const result = sanitizeRpcError("some unknown rpc error");
    expect(result.message.length).toBeGreaterThan(0);
  });

  // Diverse RPC error shape matrix (#100)
  describe("error shape matrix", () => {
    it("handles standard Soroban JSON-RPC error with code and message", () => {
      const jsonRpcError = {
        jsonrpc: "2.0",
        id: 1,
        error: {
          code: -32602,
          message: "failed to decode transaction XDR",
        },
      };
      expect(sanitizeRpcError(jsonRpcError)).toEqual({
        message: "Invalid transaction XDR provided.",
      });
      expect(sanitizeRpcError(JSON.stringify(jsonRpcError))).toEqual({
        message: "Invalid transaction XDR provided.",
      });
    });

    it("handles raw HTML error page from Cloudflare proxy without leaking markup", () => {
      const htmlPage = `<!DOCTYPE html>
<html>
  <head><title>502 Bad Gateway | Cloudflare</title></head>
  <body><h1>502 Bad Gateway</h1><p>Ray ID: 8a1b2c3d4e5f</p></body>
</html>`;
      const result = sanitizeRpcError(htmlPage);
      expect(result).toEqual({
        message: "RPC service returned an unexpected error. Please try again.",
      });
      expect(result.message).not.toContain("<html");
      expect(result.message).not.toContain("Cloudflare");
    });

    it("handles Axios network timeout error (ETIMEDOUT)", () => {
      const axiosTimeout = {
        isAxiosError: true,
        code: "ETIMEDOUT",
        message: "timeout of 10000ms exceeded",
        config: {
          url: "https://internal-rpc.example.com/v1/secretkey1234567890",
        },
      };
      const result = sanitizeRpcError(axiosTimeout);
      expect(result).toEqual({
        message: "RPC network error. Please try again.",
      });
      expect(result.message).not.toContain("internal-rpc");
    });

    it("handles Stellar Core host panic error with nested diagnostic events", () => {
      const hostPanic = {
        error: {
          code: -32000,
          message:
            "HostError: Error(Contract, #1) - panicked at 'explicit panic' in /usr/src/soroban-env-host/src/vm.rs:120",
          diagnosticEvents: [
            {
              event: {
                type: "diagnostic",
                contractId:
                  "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
                topics: ["fn_call"],
              },
            },
          ],
        },
      };
      const result = sanitizeRpcError(hostPanic);
      expect(result).toEqual({
        message: "Contract execution failed during simulation.",
      });
      expect(result.message).not.toContain("soroban-env-host");
      expect(result.message).not.toContain("diagnosticEvents");
    });

    it("handles malformed error object missing message property", () => {
      expect(sanitizeRpcError({})).toEqual({
        message: "An unexpected RPC error occurred.",
      });
      expect(sanitizeRpcError({ status: 500 })).toEqual({
        message: "An unexpected RPC error occurred.",
      });
      expect(sanitizeRpcError(null)).toEqual({
        message: "An unexpected RPC error occurred.",
      });
      expect(sanitizeRpcError(undefined)).toEqual({
        message: "An unexpected RPC error occurred.",
      });
    });
  });
  describe("URL, IP and cycle handling", () => {
    it("leaks no host, port, credentials or query from a full URL", () => {
      const result = sanitizeRpcError(
        "https://user:pass@10.0.0.5:8000/v1/abc?key=secret",
      );
      for (const leak of [
        "user",
        "pass",
        "10.0.0.5",
        "8000",
        "key",
        "secret",
        "abc",
      ]) {
        expect(result.message).not.toContain(leak);
      }
    });

    it("strips a URL embedded in a longer message", () => {
      const result = sanitizeRpcError(
        "request to https://rpc.internal:8443/path?api_key=xyz failed",
      );
      expect(result.message).not.toContain("rpc.internal");
      expect(result.message).not.toContain("8443");
      expect(result.message).not.toContain("api_key");
      expect(result.message).not.toContain("xyz");
    });

    it("scrubs bare IPv4 and IPv6 addresses from unrecognized messages", () => {
      const v4 = sanitizeRpcError("upstream 192.168.1.20:9000 rejected call");
      expect(v4.message).not.toContain("192.168.1.20");
      expect(v4.message).not.toContain("9000");
      const v6 = sanitizeRpcError("upstream fd00::1 rejected call");
      expect(v6.message).not.toContain("fd00");
    });

    it("does not mangle timestamps or Module::path text", () => {
      expect(sanitizeRpcError("failed at 12:30:45 today").message).toBe(
        "failed at 12:30:45 today",
      );
      expect(sanitizeRpcError("Foo::bar failed").message).toBe(
        "Foo::bar failed",
      );
    });

    it("scrubs bracketed IPv6 with port", () => {
      const r = sanitizeRpcError("connect to [2001:db8::1]:8080 failed");
      expect(r.message).toBe("connect to  failed");
    });

    it("caps the length of unrecognized fallback messages", () => {
      const result = sanitizeRpcError("x".repeat(5000));
      expect(result.message.length).toBeLessThanOrEqual(200);
    });

    it("does not throw on circular error objects", () => {
      const err: Record<string, unknown> = { code: "E_CYCLE" };
      err.error = err;
      err.response = { data: err };
      expect(() => sanitizeRpcError(err)).not.toThrow();
      expect(sanitizeRpcError(err).message).toBe("E_CYCLE");
    });
  });
});
