import { StellarFootprintClient } from "../client";
import { StellarFootprintError } from "../errors";

type FetchMock = jest.Mock<
  Promise<Response>,
  [RequestInfo | URL, RequestInit?]
>;

function jsonResponse(
  body: unknown,
  init: { status?: number; contentType?: string } = {},
): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "content-type": init.contentType ?? "application/json" },
  });
}

function createFetch(
  ...responses: Array<Response | Error | (() => Response | Error)>
): FetchMock {
  return jest.fn().mockImplementation(() => {
    const next = responses.shift();
    if (next === undefined) {
      throw new Error("Unexpected fetch call");
    }
    const resolved = typeof next === "function" ? next() : next;
    return resolved instanceof Error
      ? Promise.reject(resolved)
      : Promise.resolve(resolved);
  });
}

function asFetch(mock: FetchMock): typeof globalThis.fetch {
  return mock as unknown as typeof globalThis.fetch;
}

function lastRequest(mock: FetchMock): [RequestInfo | URL, RequestInit?] {
  const calls = mock.mock.calls;
  return calls[calls.length - 1];
}

describe("StellarFootprintClient", () => {
  describe("construction", () => {
    it("uses the global fetch by default", async () => {
      const fetchMock = createFetch(jsonResponse({ ok: true }));
      const original = globalThis.fetch;
      globalThis.fetch = asFetch(fetchMock);
      try {
        const client = new StellarFootprintClient();
        await client.decode("AAAA");
        expect(fetchMock).toHaveBeenCalledTimes(1);
      } finally {
        globalThis.fetch = original;
      }
    });

    it("throws when no fetch implementation is available", () => {
      const original = globalThis.fetch;
      // @ts-expect-error force the "no fetch" branch
      globalThis.fetch = undefined;
      try {
        expect(() => new StellarFootprintClient()).toThrow(
          StellarFootprintError,
        );
        expect(() => new StellarFootprintClient()).toThrow(
          /No fetch implementation available/,
        );
      } finally {
        globalThis.fetch = original;
      }
    });

    it("normalizes a bare origin to /api/v1", async () => {
      const fetchMock = createFetch(jsonResponse({ success: true }));
      const client = new StellarFootprintClient({
        baseURL: "http://example.test",
        fetch: asFetch(fetchMock),
      });

      await client.decode("AAAA");

      expect(lastRequest(fetchMock)[0]).toBe(
        "http://example.test/api/v1/decode?xdr=AAAA&type=transaction",
      );
    });

    it("strips trailing slashes from an explicit base path", async () => {
      const fetchMock = createFetch(jsonResponse({ success: true }));
      const client = new StellarFootprintClient({
        baseURL: "http://example.test/custom/path///",
        fetch: asFetch(fetchMock),
      });

      await client.decode("AAAA");

      expect(lastRequest(fetchMock)[0]).toBe(
        "http://example.test/custom/path/decode?xdr=AAAA&type=transaction",
      );
    });

    it("sends API key and default headers with every request", async () => {
      const fetchMock = createFetch(jsonResponse({ success: true }));
      const client = new StellarFootprintClient({
        apiKey: "secret-key",
        headers: { "X-Custom": "value" },
        fetch: asFetch(fetchMock),
      });

      await client.decode("AAAA");

      const init = lastRequest(fetchMock)[1];
      expect(init?.headers).toEqual({
        Accept: "application/json",
        "X-Custom": "value",
        "X-API-Key": "secret-key",
      });
    });
  });

  describe("simulate", () => {
    it("rejects an empty XDR without calling fetch", async () => {
      const fetchMock = createFetch();
      const client = new StellarFootprintClient({
        fetch: asFetch(fetchMock),
      });

      await expect(client.simulate("")).rejects.toThrow(
        "Transaction XDR must be a non-empty string",
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("posts the XDR and options to /simulate", async () => {
      const result = {
        success: true,
        footprintStats: { totalEntries: 2 },
      };
      const fetchMock = createFetch(jsonResponse(result));
      const client = new StellarFootprintClient({
        fetch: asFetch(fetchMock),
      });

      await expect(
        client.simulate("XDR", {
          network: "testnet",
          webhookUrl: "https://hook.test/job",
          ledgerSequence: 42,
        }),
      ).resolves.toEqual(result);

      const [url, init] = lastRequest(fetchMock);
      expect(url).toBe("http://localhost:3000/api/v1/simulate");
      expect(init?.method).toBe("POST");
      expect(init?.headers).toMatchObject({
        "Content-Type": "application/json",
      });
      expect(JSON.parse(init?.body as string)).toEqual({
        xdr: "XDR",
        network: "testnet",
        webhookUrl: "https://hook.test/job",
        ledgerSequence: 42,
      });
    });

    it("omits undefined options from the request body", async () => {
      const fetchMock = createFetch(jsonResponse({ success: true }));
      const client = new StellarFootprintClient({
        fetch: asFetch(fetchMock),
      });

      await client.simulate("XDR");

      expect(JSON.parse(lastRequest(fetchMock)[1]?.body as string)).toEqual({
        xdr: "XDR",
      });
    });
  });

  describe("simulateBatch", () => {
    it("rejects an empty list", async () => {
      const client = new StellarFootprintClient({
        fetch: asFetch(createFetch()),
      });

      await expect(client.simulateBatch([])).rejects.toThrow(
        "xdrs must be a non-empty array",
      );
    });

    it("normalizes strings and transaction objects", async () => {
      const result = { results: [] };
      const fetchMock = createFetch(jsonResponse(result));
      const client = new StellarFootprintClient({
        fetch: asFetch(fetchMock),
      });

      await expect(
        client.simulateBatch(["XDR-1", { xdr: "XDR-2", ledgerSequence: 7 }], {
          network: "futurenet",
        }),
      ).resolves.toEqual(result);

      expect(lastRequest(fetchMock)[0]).toBe(
        "http://localhost:3000/api/v1/simulate/batch",
      );
      expect(JSON.parse(lastRequest(fetchMock)[1]?.body as string)).toEqual({
        transactions: [{ xdr: "XDR-1" }, { xdr: "XDR-2", ledgerSequence: 7 }],
        network: "futurenet",
      });
    });
  });

  describe("estimateFee", () => {
    it("accepts an XDR plus options", async () => {
      const estimate = { totalFee: "100" };
      const fetchMock = createFetch(jsonResponse(estimate));
      const client = new StellarFootprintClient({
        fetch: asFetch(fetchMock),
      });

      await expect(
        client.estimateFee("XDR", { network: "mainnet", cpuInsns: "10" }),
      ).resolves.toEqual(estimate);

      expect(JSON.parse(lastRequest(fetchMock)[1]?.body as string)).toEqual({
        xdr: "XDR",
        network: "mainnet",
        cpuInsns: "10",
      });
    });

    it("accepts a request object", async () => {
      const fetchMock = createFetch(jsonResponse({ totalFee: "100" }));
      const client = new StellarFootprintClient({
        fetch: asFetch(fetchMock),
      });

      await client.estimateFee({
        memBytes: "20",
        operationType: "restore",
        footprint: { readOnly: ["a"], readWrite: ["b"] },
      });

      expect(JSON.parse(lastRequest(fetchMock)[1]?.body as string)).toEqual({
        memBytes: "20",
        operationType: "restore",
        footprint: { readOnly: ["a"], readWrite: ["b"] },
      });
    });
  });

  describe("decode", () => {
    it("passes the XDR and type as query parameters", async () => {
      const decoded = { success: true, type: "ledger_key" };
      const fetchMock = createFetch(jsonResponse(decoded));
      const client = new StellarFootprintClient({
        fetch: asFetch(fetchMock),
      });

      await expect(client.decode("a+b/c=", "ledger_key")).resolves.toEqual(
        decoded,
      );

      const [url, init] = lastRequest(fetchMock);
      const parsed = new URL(url as string);
      expect(parsed.pathname).toBe("/api/v1/decode");
      expect(parsed.searchParams.get("xdr")).toBe("a+b/c=");
      expect(parsed.searchParams.get("type")).toBe("ledger_key");
      expect(init?.method).toBe("GET");
      expect(init?.body).toBeUndefined();
    });

    it("rejects an empty XDR", async () => {
      const client = new StellarFootprintClient({
        fetch: asFetch(createFetch()),
      });

      await expect(client.decode("")).rejects.toThrow(
        "XDR must be a non-empty string",
      );
    });
  });

  describe("diffFootprints", () => {
    it("posts raw footprints and unwraps an envelope response", async () => {
      const diff = {
        added: { readOnly: [], readWrite: ["c"] },
        removed: { readOnly: [], readWrite: [] },
        unchanged: { readOnly: ["a"], readWrite: ["b"] },
      };
      const fetchMock = createFetch(
        jsonResponse({ success: true, data: diff }),
      );
      const client = new StellarFootprintClient({
        fetch: asFetch(fetchMock),
      });

      const before = { readOnly: ["a"], readWrite: ["b"] };
      const after = { readOnly: ["a"], readWrite: ["b", "c"] };

      await expect(client.diffFootprints(before, after)).resolves.toEqual(diff);

      expect(lastRequest(fetchMock)[0]).toBe(
        "http://localhost:3000/api/v1/footprint/diff",
      );
      expect(JSON.parse(lastRequest(fetchMock)[1]?.body as string)).toEqual({
        before,
        after,
      });
    });

    it("returns a bare diff response and appends the markdown format", async () => {
      const diff = {
        added: { readOnly: [], readWrite: [] },
        removed: { readOnly: [], readWrite: [] },
        unchanged: { readOnly: [], readWrite: [] },
      };
      const fetchMock = createFetch(jsonResponse(diff));
      const client = new StellarFootprintClient({
        fetch: asFetch(fetchMock),
      });

      await expect(
        client.diffFootprints(
          { readOnly: [], readWrite: [] },
          { readOnly: [], readWrite: [] },
          { format: "markdown" },
        ),
      ).resolves.toEqual(diff);

      expect(lastRequest(fetchMock)[0]).toBe(
        "http://localhost:3000/api/v1/footprint/diff?format=markdown",
      );
    });

    it("simulates XDRs first and uses the raw footprint", async () => {
      const before = { readOnly: ["a"], readWrite: [] };
      const after = { readOnly: ["b"], readWrite: [] };
      const fetchMock = createFetch(
        jsonResponse({ success: true, rawFootprint: before }),
        jsonResponse({ success: true, rawFootprint: after }),
        jsonResponse({
          added: { readOnly: ["b"], readWrite: [] },
          removed: { readOnly: ["a"], readWrite: [] },
          unchanged: { readOnly: [], readWrite: [] },
        }),
      );
      const client = new StellarFootprintClient({
        fetch: asFetch(fetchMock),
      });

      await client.diffFootprints("XDR-A", "XDR-B", { network: "testnet" });

      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(JSON.parse(lastRequest(fetchMock)[1]?.body as string)).toEqual({
        before,
        after,
      });
    });

    it("falls back to footprint entries when rawFootprint is absent", async () => {
      const fetchMock = createFetch(
        jsonResponse({
          success: true,
          footprint: {
            readOnly: [{ xdr: "ro-1", type: "contractData" }, "ro-2"],
            readWrite: [{ xdr: "rw-1", type: "contractCode" }],
          },
        }),
        jsonResponse({
          success: true,
          rawFootprint: { readOnly: [], readWrite: [] },
        }),
        jsonResponse({
          added: { readOnly: [], readWrite: [] },
          removed: { readOnly: [], readWrite: [] },
          unchanged: { readOnly: [], readWrite: [] },
        }),
      );
      const client = new StellarFootprintClient({
        fetch: asFetch(fetchMock),
      });

      await client.diffFootprints("XDR-A", { readOnly: [], readWrite: [] });

      expect(JSON.parse(lastRequest(fetchMock)[1]?.body as string)).toEqual({
        before: { readOnly: ["ro-1", "ro-2"], readWrite: ["rw-1"] },
        after: { readOnly: [], readWrite: [] },
      });
    });

    it("throws when a simulated XDR has no footprint", async () => {
      const fetchMock = createFetch(
        jsonResponse({ success: false, error: "bad xdr", code: "BAD_XDR" }),
        jsonResponse({ rawFootprint: { readOnly: [], readWrite: [] } }),
      );
      const client = new StellarFootprintClient({
        fetch: asFetch(fetchMock),
      });

      await expect(
        client.diffFootprints("XDR-A", { readOnly: [], readWrite: [] }),
      ).rejects.toMatchObject({
        name: "StellarFootprintError",
        message: "bad xdr",
        code: "BAD_XDR",
      });
    });
  });

  describe("error handling and retries", () => {
    it("does not retry non-retryable errors", async () => {
      const fetchMock = createFetch(
        jsonResponse(
          { error: "invalid XDR", code: "INVALID_XDR" },
          { status: 400 },
        ),
      );
      const client = new StellarFootprintClient({
        retries: 3,
        fetch: asFetch(fetchMock),
      });

      await expect(client.simulate("XDR")).rejects.toMatchObject({
        name: "StellarFootprintError",
        message: "invalid XDR",
        status: 400,
        code: "INVALID_XDR",
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("retries server errors and succeeds", async () => {
      const fetchMock = createFetch(
        jsonResponse({ error: "boom" }, { status: 500 }),
        jsonResponse({ error: "still down" }, { status: 503 }),
        jsonResponse({ success: true }),
      );
      const client = new StellarFootprintClient({
        retries: 2,
        retryDelayMs: 0,
        fetch: asFetch(fetchMock),
      });

      await expect(client.simulate("XDR")).resolves.toEqual({
        success: true,
      });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("retries 429 responses", async () => {
      const fetchMock = createFetch(
        jsonResponse({ error: "slow down" }, { status: 429 }),
        jsonResponse({ success: true }),
      );
      const client = new StellarFootprintClient({
        retries: 1,
        retryDelayMs: 0,
        fetch: asFetch(fetchMock),
      });

      await expect(client.simulate("XDR")).resolves.toEqual({
        success: true,
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("throws the last error after exhausting retries", async () => {
      const fetchMock = createFetch(
        jsonResponse({ error: "first" }, { status: 500 }),
        jsonResponse({ error: "last" }, { status: 502 }),
      );
      const client = new StellarFootprintClient({
        retries: 1,
        retryDelayMs: 0,
        fetch: asFetch(fetchMock),
      });

      await expect(client.simulate("XDR")).rejects.toMatchObject({
        message: "last",
        status: 502,
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("wraps network failures and retries them", async () => {
      const fetchMock = createFetch(
        new Error("socket hang up"),
        jsonResponse({ success: true }),
      );
      const client = new StellarFootprintClient({
        retries: 1,
        retryDelayMs: 0,
        fetch: asFetch(fetchMock),
      });

      await expect(client.simulate("XDR")).resolves.toEqual({
        success: true,
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("reports NETWORK_ERROR when retries are disabled", async () => {
      const fetchMock = createFetch(new Error("connection refused"));
      const client = new StellarFootprintClient({
        retries: 0,
        fetch: asFetch(fetchMock),
      });

      await expect(client.simulate("XDR")).rejects.toMatchObject({
        name: "StellarFootprintError",
        message: "connection refused",
        code: "NETWORK_ERROR",
      });
    });

    it("maps aborted requests to REQUEST_TIMEOUT", async () => {
      const abort = new Error("The operation was aborted");
      abort.name = "AbortError";
      const fetchMock = createFetch(abort);
      const client = new StellarFootprintClient({
        retries: 0,
        timeout: 5,
        fetch: asFetch(fetchMock),
      });

      await expect(client.simulate("XDR")).rejects.toMatchObject({
        code: "REQUEST_TIMEOUT",
        message: "Request timed out after 5ms",
      });
    });

    it("returns plain text payloads for non-JSON responses", async () => {
      const fetchMock = createFetch(
        new Response("pong", {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
      );
      const client = new StellarFootprintClient({
        fetch: asFetch(fetchMock),
      });

      await expect(client.simulate("XDR")).resolves.toBe("pong");
    });

    it("uses a generic message for non-JSON error payloads", async () => {
      const fetchMock = createFetch(
        new Response("gateway error", {
          status: 502,
          headers: { "content-type": "text/plain" },
        }),
      );
      const client = new StellarFootprintClient({
        retries: 0,
        fetch: asFetch(fetchMock),
      });

      await expect(client.simulate("XDR")).rejects.toMatchObject({
        message: "Request failed with status 502",
        status: 502,
      });
    });
  });
});
