import assert from "node:assert/strict";
import test from "node:test";
import type { SiteEnv } from "../types.ts";
import { handlePublicGatewayRequest } from "./public-gateway.ts";

test("six-month and technical chart requests have separate canonical cache keys and reject unsupported parameters", async () => {
  const env = { PUBLIC_READ_LIMIT: { limit: async () => ({ success: true }) } } as SiteEnv;
  const base = "https://example.test/api/business/v1/companies/AAA/market-daily";
  const cache = { match: async (request: Request) => new Response(request.url) } as unknown as Cache;
  const get = (query: string) => handlePublicGatewayRequest(new Request(base + query), env, undefined, cache);
  assert.equal(await (await get("")).text(), base);
  assert.equal(await (await get("?range=6mo")).text(), base);
  assert.equal(await (await get("?range=2y")).text(), base + "?range=2y");
  assert.equal((await get("?range=1m")).status, 400);
  assert.equal((await get("?range=6mo&range=2y")).status, 400);
  assert.equal((await get("?range=2y&interval=1m")).status, 404);
});
