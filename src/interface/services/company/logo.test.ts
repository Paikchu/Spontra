import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import { handlePublicGatewayRequest } from "../../http/public-gateway.ts";
import { logoSymbolVariants, normalizeLogoSymbol, resolveCompanyLogo, validateRasterLogo } from "./logo.ts";

function makeFakePng(width: number, height: number, extraByte = 0x42): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(96));
  // PNG signature
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  // IHDR length + type
  bytes.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  bytes[95] = extraByte;
  return bytes;
}

test("normalizeLogoSymbol and logoSymbolVariants handle suffixes, share classes, and non-US symbols", () => {
  assert.equal(normalizeLogoSymbol(" nvda "), "NVDA");
  assert.equal(normalizeLogoSymbol("aapl:us"), "AAPL");
  assert.equal(normalizeLogoSymbol("msft.us"), "MSFT");
  assert.equal(normalizeLogoSymbol("brk/b"), "BRK.B");
  assert.equal(normalizeLogoSymbol("0700.hk"), "0700.HK");
  assert.equal(normalizeLogoSymbol("../etc/passwd"), "");

  assert.deepEqual(logoSymbolVariants("CWEN.A"), ["CWEN.A", "CWEN-A"]);
  assert.deepEqual(logoSymbolVariants("BRK-B"), ["BRK-B", "BRK.B"]);
  assert.deepEqual(logoSymbolVariants("SHOP.TO"), ["SHOP.TO"]);
  assert.deepEqual(logoSymbolVariants("0700.HK"), ["0700.HK"]);
});

test("validateRasterLogo rejects tiny PNGs, SVG markup, and non-image payloads", async () => {
  assert.equal(await validateRasterLogo(makeFakePng(8, 8)), null);
  assert.equal(await validateRasterLogo(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>".repeat(4))), null);
  const ok = await validateRasterLogo(makeFakePng(64, 64));
  assert.equal(ok?.contentType, "image/png");
  assert.equal(ok?.sha256.length, 64);
});

test("resolveCompanyLogo falls back from FMP punctuation miss to hyphen variant, Parqet 256px, and D1 domain favicon", async (t) => {
  const validPng = makeFakePng(128, 128, 1);
  const parqetPng = makeFakePng(256, 256, 2);
  const faviconPng = makeFakePng(128, 128, 3);

  // 1. Share-class dot -> hyphen fallback on FMP
  const seen1: string[] = [];
  const res1 = await resolveCompanyLogo("CWEN.A", {
    fetcher: async (input) => {
      const url = String(input);
      seen1.push(url);
      if (url.endsWith("/CWEN-A.png")) {
        return new Response(validPng, { status: 200, headers: { "content-type": "image/png" } });
      }
      return new Response("Not found", { status: 404 });
    },
  });
  assert.equal(res1?.source, "fmp");
  assert.deepEqual(seen1, [
    "https://images.financialmodelingprep.com/symbol/CWEN.A.png",
    "https://images.financialmodelingprep.com/symbol/CWEN-A.png",
  ]);

  // 2. FMP 404 -> Parqet 256px fallback (prefers hyphenated class share first)
  const seen2: string[] = [];
  const res2 = await resolveCompanyLogo("BRK.B", {
    fetcher: async (input) => {
      const url = String(input);
      seen2.push(url);
      if (url.includes("assets.parqet.com/logos/symbol/BRK-B?format=png&size=256")) {
        return new Response(parqetPng, { status: 200, headers: { "content-type": "image/png" } });
      }
      return new Response("Not found", { status: 404 });
    },
  });
  assert.equal(res2?.source, "parqet");
  assert.equal(seen2.at(-1), "https://assets.parqet.com/logos/symbol/BRK-B?format=png&size=256");

  // 3. All symbol CDNs miss -> D1 portfolio_news_domains favicon fallback (rejecting 16x16 default globes)
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(`
    CREATE TABLE portfolio_news_domains (ticker TEXT, company_name TEXT, host TEXT, path_prefix TEXT);
    INSERT INTO portfolio_news_domains VALUES ('NEWCO', 'NewCo', 'www.newco.example', '/news/');
  `);
  const db = {
    prepare(query: string) {
      const stmt = sql.prepare(query);
      return {
        bind: (...params: SQLInputValue[]) => ({
          all: async () => ({ results: stmt.all(...params) }),
        }),
      };
    },
  } as unknown as D1Database;

  const res3 = await resolveCompanyLogo("NEWCO", {
    db,
    fetcher: async (input) => {
      const url = String(input);
      if (url.includes("www.google.com/s2/favicons?domain=www.newco.example&sz=128")) {
        return new Response(faviconPng, { status: 200, headers: { "content-type": "image/png" } });
      }
      return new Response("Not found", { status: 404 });
    },
  });
  assert.equal(res3?.source, "domain-favicon");
  assert.equal(res3?.contentType, "image/png");
});

test("public gateway /api/business/v1/companies/:ticker/logo caches hits, supports numeric HK tickers, and honors If-None-Match", async (t) => {
  const png = makeFakePng(128, 128, 9);
  let upstreamCalls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    upstreamCalls += 1;
    return new Response(png, { status: 200, headers: { "content-type": "image/png" } });
  });

  const store = new Map<string, Response>();
  const cache = {
    match: async (req: Request) => store.get(req.url)?.clone(),
    put: async (req: Request, res: Response) => { store.set(req.url, res.clone()); },
  } as unknown as Cache;

  const env = {
    PUBLIC_READ_LIMIT: { limit: async () => ({ success: true }) },
  } as never;
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); } };

  const first = await handlePublicGatewayRequest(
    new Request("https://businessview.info/api/business/v1/companies/0700.HK/logo"),
    env,
    ctx,
    cache,
  );
  await Promise.all(pending);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("content-type"), "image/png");
  const etag = first.headers.get("etag");
  assert.ok(etag);
  assert.equal(upstreamCalls, 1);

  const second = await handlePublicGatewayRequest(
    new Request("https://businessview.info/api/business/v1/companies/0700.HK/logo", {
      headers: { "if-none-match": etag },
    }),
    env,
    ctx,
    cache,
  );
  assert.equal(second.status, 304);
  assert.equal(upstreamCalls, 1);
});
