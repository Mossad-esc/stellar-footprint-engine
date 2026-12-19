import { EventEmitter } from "events";
import * as fs from "fs";
import * as http from "http";
import * as https from "https";
import { AddressInfo } from "net";
import * as path from "path";

import * as StellarSdk from "@stellar/stellar-sdk";
import express from "express";

import routes from "../../api/routes";
import { clearRpcPool } from "../../config/stellar";
import { errorHandler } from "../../middleware/errorHandler";
import {
  contractDataKey,
  footprintTransaction,
} from "../../tests/fixtures/footprints";
import {
  startMockRpcServer,
  type MockRpcServerInstance,
} from "../../tests/mocks/rpcServer";
import {
  createProgram,
  getCliVersion,
  handleCost,
  handleDecode,
  handleDiff,
  handleSimulate,
  request,
} from "../index";

describe("sfe CLI", () => {
  describe("getCliVersion", () => {
    it("reads version dynamically from package.json", () => {
      const pkg = JSON.parse(
        fs.readFileSync(
          path.resolve(__dirname, "../../../package.json"),
          "utf8",
        ),
      ) as { version: string };
      expect(getCliVersion()).toBe(pkg.version);
      expect(createProgram().version()).toBe(pkg.version);
    });
  });

  describe("request() HTTP client", () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    function mockTransportRequest(
      transport: typeof http | typeof https,
      statusCode: number,
      body: string,
    ) {
      return jest.spyOn(transport, "request").mockImplementation(((
        _opts: unknown,
        cb?: (res: http.IncomingMessage) => void,
      ) => {
        const req = new EventEmitter() as unknown as http.ClientRequest;
        req.write = jest.fn().mockReturnValue(true);
        req.setTimeout = jest.fn().mockReturnValue(req);
        req.destroy = jest.fn().mockImplementation((err?: Error) => {
          if (err) req.emit("error", err);
          return req;
        });
        req.end = jest.fn().mockImplementation(() => {
          const res = new EventEmitter() as unknown as http.IncomingMessage;
          res.statusCode = statusCode;
          cb?.(res);
          res.emit("data", Buffer.from(body));
          res.emit("end");
          return req;
        });
        return req;
      }) as unknown as typeof http.request);
    }

    it("defaults http://example.com to port 80 with single-slash path", async () => {
      const spy = mockTransportRequest(
        http,
        200,
        JSON.stringify({ ok: true }),
      );

      const res = await request<{ ok: boolean }>({
        method: "GET",
        path: "/api/v1/health",
        baseUrl: "http://example.com",
      });

      expect(res).toEqual({ ok: true });
      expect(spy).toHaveBeenCalledTimes(1);
      const callOpts = spy.mock.calls[0][0] as http.RequestOptions;
      expect(callOpts.hostname).toBe("example.com");
      expect(callOpts.port).toBe(80);
      expect(callOpts.path).toBe("/api/v1/health");
    });

    it("avoids double-slash paths when baseUrl has a trailing slash", async () => {
      const spy = mockTransportRequest(
        http,
        200,
        JSON.stringify({ ok: true }),
      );

      await request({
        method: "POST",
        path: "/api/v1/simulate",
        baseUrl: "http://example.com/",
        body: { xdr: "abc" },
        apiKey: "secret-key",
      });

      const callOpts = spy.mock.calls[0][0] as http.RequestOptions;
      expect(callOpts.port).toBe(80);
      expect(callOpts.path).toBe("/api/v1/simulate");
      expect(
        (callOpts.headers as Record<string, string>)["x-api-key"],
      ).toBe("secret-key");
    });

    it("defaults https://example.com to port 443", async () => {
      const spy = mockTransportRequest(
        https,
        200,
        JSON.stringify({ ok: true }),
      );

      await request({
        method: "GET",
        path: "/api/v1/health",
        baseUrl: "https://example.com",
      });

      const callOpts = spy.mock.calls[0][0] as https.RequestOptions;
      expect(callOpts.hostname).toBe("example.com");
      expect(callOpts.port).toBe(443);
      expect(callOpts.path).toBe("/api/v1/health");
    });

    it("rejects on HTTP 4xx/5xx status codes with error detail", async () => {
      mockTransportRequest(
        http,
        400,
        JSON.stringify({ error: "Invalid XDR" }),
      );

      await expect(
        request({
          method: "GET",
          path: "/api/v1/decode?xdr=bad",
          baseUrl: "http://example.com",
        }),
      ).rejects.toThrow("HTTP 400: Invalid XDR");
    });

    it("rejects on non-JSON responses", async () => {
      mockTransportRequest(http, 502, "Bad Gateway");

      await expect(
        request({
          method: "GET",
          path: "/api/v1/health",
          baseUrl: "http://example.com",
        }),
      ).rejects.toThrow("Non-JSON response (502): Bad Gateway");
    });

    it("rejects when a request times out and exits non-zero in CLI", async () => {
      const slowServer = http.createServer((_req, _res) => {
        // Intentionally never respond to trigger client timeout
      });
      await new Promise<void>((resolve) => slowServer.listen(0, resolve));
      const { port } = slowServer.address() as AddressInfo;

      try {
        await expect(
          request({
            method: "GET",
            path: "/api/v1/health",
            baseUrl: `http://127.0.0.1:${port}`,
            timeoutMs: 50,
          }),
        ).rejects.toThrow(/timed out/i);
      } finally {
        await new Promise<void>((resolve) => slowServer.close(() => resolve()));
      }
    });
  });

  describe("integration against Express app", () => {
    let rpc: MockRpcServerInstance;
    let server: http.Server;
    let baseUrl: string;
    const previousUrl = process.env.TESTNET_RPC_URL;
    const previousAllowHttp = process.env.ALLOW_HTTP;

    let tx1Xdr: string;
    let tx2Xdr: string;
    let ledgerKeyXdr: string;

    beforeAll(async () => {
      rpc = await startMockRpcServer();
      process.env.TESTNET_RPC_URL = rpc.url;
      process.env.ALLOW_HTTP = "true";
      clearRpcPool();

      const key1 = contractDataKey(1);
      const key2 = contractDataKey(2);
      const key3 = contractDataKey(3);
      ledgerKeyXdr = key1.toXDR("base64");

      const data1 = new StellarSdk.SorobanDataBuilder()
        .setReadOnly([key1])
        .setReadWrite([key2]);
      const data2 = new StellarSdk.SorobanDataBuilder()
        .setReadOnly([key1])
        .setReadWrite([key3]);

      tx1Xdr = footprintTransaction(1, data1).toXDR();
      tx2Xdr = footprintTransaction(1, data2).toXDR();

      const app = express();
      app.use(express.json());
      app.use("/api/v1", routes);
      app.use(errorHandler);

      server = app.listen(0);
      await new Promise<void>((resolve) => {
        server.once("listening", resolve);
      });
      const { port } = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${port}`;
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rpc.stop();
      if (previousUrl === undefined) delete process.env.TESTNET_RPC_URL;
      else process.env.TESTNET_RPC_URL = previousUrl;
      if (previousAllowHttp === undefined) delete process.env.ALLOW_HTTP;
      else process.env.ALLOW_HTTP = previousAllowHttp;
      clearRpcPool();
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it("sfe simulate succeeds in table and --json modes", async () => {
      const data = new StellarSdk.SorobanDataBuilder()
        .setReadOnly([contractDataKey(1)])
        .setReadWrite([contractDataKey(2)]);
      rpc.configure({ transactionData: data.build().toXDR("base64") });

      const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});

      await handleSimulate(tx1Xdr, {
        network: "testnet",
        json: false,
        baseUrl,
      });
      const tableOut = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(tableOut).toContain("Simulate");
      expect(tableOut).toContain("Footprint");
      expect(tableOut).toContain("Resource Cost");

      logSpy.mockClear();
      await createProgram().parseAsync([
        "node",
        "sfe",
        "--base-url",
        baseUrl,
        "simulate",
        tx1Xdr,
        "--json",
      ]);
      const jsonOut = JSON.parse(String(logSpy.mock.calls[0][0])) as {
        success: boolean;
        footprint: unknown;
        cost: { cpuInsns: string; memBytes: string };
      };
      expect(jsonOut.success).toBe(true);
      expect(jsonOut.footprint).toBeDefined();
      expect(jsonOut.cost.cpuInsns).toBeDefined();
    });

    it("sfe decode succeeds with default type=transaction and --json", async () => {
      const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});

      await createProgram().parseAsync([
        "node",
        "sfe",
        "--base-url",
        baseUrl,
        "decode",
        tx1Xdr,
      ]);
      const decodedOut = JSON.parse(String(logSpy.mock.calls[0][0])) as Record<
        string,
        unknown
      >;
      expect(decodedOut).toBeDefined();

      logSpy.mockClear();
      await handleDecode(ledgerKeyXdr, {
        type: "ledger_key",
        json: true,
        baseUrl,
      });
      const jsonOut = JSON.parse(String(logSpy.mock.calls[0][0])) as {
        success: boolean;
        type: string;
        decoded: unknown;
      };
      expect(jsonOut.success).toBe(true);
      expect(jsonOut.type).toBe("ledger_key");
      expect(jsonOut.decoded).toBeDefined();
    });

    it("sfe cost succeeds in table and --json modes", async () => {
      const data = new StellarSdk.SorobanDataBuilder()
        .setReadOnly([contractDataKey(1)])
        .setReadWrite([contractDataKey(2)]);
      rpc.configure({ transactionData: data.build().toXDR("base64") });

      const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});

      await handleCost(tx1Xdr, {
        network: "testnet",
        json: false,
        baseUrl,
      });
      const tableOut = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(tableOut).toContain("Fee Summary");
      expect(tableOut).toContain("Inclusion fee");
      expect(tableOut).toContain("CPU fee");
      expect(tableOut).toContain("Memory fee");

      logSpy.mockClear();
      await createProgram().parseAsync([
        "node",
        "sfe",
        "--base-url",
        baseUrl,
        "cost",
        tx1Xdr,
        "--json",
      ]);
      const jsonOut = JSON.parse(String(logSpy.mock.calls[0][0])) as {
        simulate: { success: boolean };
        cost: {
          inclusionFee: string;
          totalStroops: string;
          totalXlm: string;
          breakdown: {
            cpuFee: string;
            memoryFee: string;
            readFee: string;
            overheadFee: string;
          };
        };
      };
      expect(jsonOut.simulate.success).toBe(true);
      expect(jsonOut.cost.inclusionFee).toBeDefined();
      expect(jsonOut.cost.totalStroops).toBeDefined();
      expect(jsonOut.cost.totalXlm).toBeDefined();
      expect(jsonOut.cost.breakdown.cpuFee).toBeDefined();
    });

    it("sfe diff succeeds in table and --json modes", async () => {
      const data = new StellarSdk.SorobanDataBuilder()
        .setReadOnly([contractDataKey(1)])
        .setReadWrite([contractDataKey(2)]);
      rpc.configure({ transactionData: data.build().toXDR("base64") });

      const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});

      await handleDiff(tx1Xdr, tx2Xdr, {
        network: "testnet",
        json: false,
        baseUrl,
      });
      const tableOut = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(tableOut).toContain("Footprint Diff");
      expect(tableOut).toContain("Added entries");
      expect(tableOut).toContain("Removed entries");
      expect(tableOut).toContain("Unchanged entries");

      logSpy.mockClear();
      await createProgram().parseAsync([
        "node",
        "sfe",
        "--base-url",
        baseUrl,
        "diff",
        tx1Xdr,
        tx2Xdr,
        "--json",
      ]);
      const jsonOut = JSON.parse(String(logSpy.mock.calls[0][0])) as {
        success: boolean;
        data: {
          added: { readOnly: string[]; readWrite: string[] };
          removed: { readOnly: string[]; readWrite: string[] };
          unchanged: { readOnly: string[]; readWrite: string[] };
        };
      };
      expect(jsonOut.success).toBe(true);
      expect(jsonOut.data.added).toBeDefined();
      expect(jsonOut.data.removed).toBeDefined();
      expect(jsonOut.data.unchanged).toBeDefined();
    });

    it("exits non-zero when API returns an error status", async () => {
      const errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
      const exitSpy = jest
        .spyOn(process, "exit")
        .mockImplementation((() => {
          throw new Error("process.exit");
        }) as never);

      await expect(
        handleDecode("invalid-xdr", {
          type: "transaction",
          json: false,
          baseUrl,
        }),
      ).rejects.toThrow("process.exit");

      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(errSpy).toHaveBeenCalled();
    });
  });
});
