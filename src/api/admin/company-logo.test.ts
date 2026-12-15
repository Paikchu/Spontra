import assert from "node:assert/strict";
import test from "node:test";
import type { AnalysisEnv } from "../../operations.ts";
import { handleAdminGatewayRequest } from "./gateway.ts";
import { serveCompanyLogo } from "./company-logo.ts";

const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
const logoUrl = (ticker: string) => new URL(`https://admin.test/api/admin/company-logo/${ticker}`);

test("Admin image URL uses one fixed upstream and never forwards browser credentials", async () => {
  const calls: Array<[string, RequestInit | undefined]> = [];
  const fetcher: typeof fetch = async (url, init) => {
    calls.push([String(url), init]);
    return new Response(png, { headers: { "content-type": "image/png" } });
  };
  const request = new Request(logoUrl("BRK.B"), { headers: { cookie: "ADMIN=secret", authorization: "Bearer secret" } });
  const result = await handleAdminGatewayRequest(request, {} as AnalysisEnv, async () => assert.fail("should not dispatch a backend operation"), fetcher);
  assert.equal(result.status, 200);
  assert.equal(calls[0]?.[0], "https://images.financialmodelingprep.com/symbol/BRK.B.png");
  assert.equal(calls[0]?.[1]?.redirect, "error");
  assert.deepEqual(calls[0]?.[1]?.headers, { accept: "image/png" });
  assert.deepEqual(new Uint8Array(await result.arrayBuffer()), png);
  assert.equal(result.headers.get("cache-control"), "private, max-age=86400");
  assert.equal((await serveCompanyLogo("../TSLA", logoUrl("TSLA"), fetcher)).status, 404);
  assert.equal((await serveCompanyLogo("TSLA", new URL(logoUrl("TSLA") + "?upstream=1"), fetcher)).status, 404);
  assert.equal(calls.length, 1);
  const wrongMethod = await handleAdminGatewayRequest(new Request(logoUrl("TSLA"), { method: "POST" }), {} as AnalysisEnv, async () => assert.fail(), fetcher);
  assert.equal(wrongMethod.status, 405);
});

test("only valid bounded PNG responses are cached; unknown and unavailable providers stay fallback", async () => {
  const objects = new Map<string, Response>();
  const cache = {
    match: async (request: RequestInfo | URL) => objects.get((request as Request).url)?.clone(),
    put: async (request: RequestInfo | URL, response: Response) => { objects.set((request as Request).url, response); },
  };
  const url = logoUrl("AVGO");
  const ok = await serveCompanyLogo("AVGO", url, async () => new Response(png, { headers: { "content-type": "image/png" } }), cache);
  assert.equal(ok.status, 200);
  const reused = await serveCompanyLogo("AVGO", url, async () => assert.fail("cache should avoid upstream"), cache);
  assert.equal(reused.status, 200);
  for (const [ticker, body, headers] of [
    ["NEW", new Uint8Array(128 * 1024 + 1), { "content-type": "image/png" }],
    ["HTML", new TextEncoder().encode("<html>"), { "content-type": "image/png" }],
    ["SVG", png, { "content-type": "image/svg+xml" }],
    ["LARGE", png, { "content-type": "image/png", "content-length": "200000" }],
  ] as const) {
    const invalid = await serveCompanyLogo(ticker, logoUrl(ticker), async () => new Response(body, { headers }), cache);
    assert.equal(invalid.status, 502);
    assert.equal(invalid.headers.get("cache-control"), "no-store");
  }
  const missing = await serveCompanyLogo("NONE", logoUrl("NONE"), async () => new Response(null, { status: 404 }), cache);
  assert.equal(missing.status, 404);
  assert.equal(objects.size, 1);
});
