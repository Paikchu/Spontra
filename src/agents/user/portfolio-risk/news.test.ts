import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test, { type TestContext } from "node:test";
import type { AnalysisEnv } from "../../../operations.ts";
import type { UserAgentRpcStub } from "../chat/binding.ts";
import { PORTFOLIO_CACHE_SCHEMA_VERSION } from "./contract.ts";
import { configurePortfolioNews, portfolioNewsStatus, runPortfolioNews } from "./news.ts";
import type { PrimaryDocument } from "./news-assessment.ts";
import { portfolioOwnerKey } from "./service.ts";
import { HOUR } from "./news-store.ts";

const now = Date.parse("2026-12-26T10:00:00Z");
const at = (time: number) => new Date(time).toISOString();
const article = (slug: string, title: string, time = now - 1000) =>
  `<item><title>${title}</title><description>New product approval confirmed</description>
  <link>https://news.example.org/${slug}?.tsrc=rss</link><pubDate>${at(time)}</pubDate></item>`;
const positions = [
  { ticker: "ALPHA", assetType: "equity", quantity: 985647, costBasis: 72941, accountName: "Personal Broker" },
  { ticker: "CONTRACT", assetType: "option", quantity: -3, optionDetails: { underlyingTicker: "ALPHA" } },
  { ticker: "USD", assetType: "cash", quantity: 9000 },
  { ticker: "OLD", assetType: "equity", quantity: 0 },
  { ticker: "BETA", assetType: "etf", quantity: 2 },
];
const alert = { id: 0, ticker: "ALPHA", terms: ["product", "approval"], topic: "产品审批进展" };
const quote = "The regulator approved the new product for distribution.";
const assessment = {
  verdict: "confirmed", materialChange: true, title: "新产品获批", summary: "监管机构已批准该产品。",
  impact: "上市时间可能提前。", watchFor: "关注首次发货的确认日期。", evidence: [{ id: 0, quote }],
};
const official: PrimaryDocument & { kind: "company" } = {
  kind: "company", url: "https://ir.example.org/approval", title: "New product approval",
  publishedAt: at(now - 3000), text: quote,
};

async function fixture(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const dir = new URL("../../../../migrations/", import.meta.url);
  for (const file of readdirSync(dir).filter(f => f.endsWith(".sql")).sort()) {
    db.exec(readFileSync(new URL(file, dir), "utf8"));
  }
  const prepare = (sql: string, values: SQLInputValue[] = []) => ({
    bind: (...args: SQLInputValue[]) => prepare(sql, args),
    first: async () => db.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...values) }),
    run: async () => ({ meta: db.prepare(sql).run(...values) }),
  });
  const env = {
    DB: { prepare }, PORTFOLIO_OWNER_EMAIL: "owner@example.org", SNAPTRADE_CLIENT_ID: "client",
    SNAPTRADE_CONSUMER_KEY: "private-key", DEEPSEEK_API_KEY: "local-test",
  } as unknown as AnalysisEnv;
  const key = await portfolioOwnerKey(env);
  function snapshot(overrides = {}, time = now) {
    const payload = { schemaVersion: PORTFOLIO_CACHE_SCHEMA_VERSION, ownerKey: key, partialFailures: [],
      accounts: [{ isStale: false }], connections: [], snapshot: { status: "ready", positions }, ...overrides };
    db.prepare(`INSERT OR REPLACE INTO portfolio_cache
      (portfolio_key, schema_version, payload_json, payload_hash, retrieved_at, synced_at, expires_at, updated_at)
      VALUES ('owner', ?, ?, 'hash', ?, ?, ?, ?)`).run(payload.schemaVersion, JSON.stringify(payload), at(time), at(time), at(time + HOUR), at(time));
  }
  snapshot();
  db.exec(`INSERT INTO user_agent_subscribers VALUES ('one', 'Owner@example.org', 'name', 1, '2026-01-01'),
    ('other', 'another@example.org', 'someone', 1, '2026-03-01'), ('denied', 'owner@example.org', 'denied', 0, '2026-05-01')`);

  const queries: string[] = [];
  const sent: string[] = [];
  const inputs: string[] = [];
  const mock: {
    reports: object[];
    assessment: object;
    official: () => Promise<(typeof official)[]>;
    assessed: number;
    audit: { supported: boolean; newDisclosure: boolean; material: boolean; neutral: boolean };
    auditInputs: string[];
    feed: (ticker: string) => Response | Promise<Response>;
    deliver: (ticker: string) => boolean;
  } = {
    reports: [alert],
    assessment,
    official: async () => [official],
    assessed: 0,
    audit: { supported: true, newDisclosure: true, material: true, neutral: true },
    auditInputs: [],
    feed: () => new Response(`<rss><channel>${article("story", "Product approved")}</channel></rss>`),
    deliver: () => true,
  };
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.method === "GET") {
      const ticker = new URL(request.url).searchParams.get("s")!;
      queries.push(ticker);
      return mock.feed(ticker);
    }
    const body = await request.json() as { messages: { content: string }[] };
    const { documents, proposal } = JSON.parse(body.messages[1].content);
    if (proposal) mock.auditInputs.push(body.messages[1].content);
    else if (documents) mock.assessed++;
    else inputs.push(body.messages[1].content);
    const output = proposal ? mock.audit : documents ? mock.assessment : { leads: mock.reports };
    const chunk = { choices: [{ index: 0, delta: { content: JSON.stringify(output) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 22, completion_tokens: 33 } };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  };
  const receiver: Pick<UserAgentRpcStub, "ingestProactiveEvent"> = {
    async ingestProactiveEvent(caller, event) {
      assert.equal(caller.userId, "one");
      assert.equal(caller.hasPortfolioAccess, true);
      assert.ok(event.kind === "portfolio_news");
      sent.push(event.ticker);
      if (!mock.deliver(event.ticker)) throw new Error("Transient failure");
      return { accepted: true };
    },
  };
  const run = (time = now, manual = false) => runPortfolioNews(env, {
    now: time, manual, fetcher,
    research: { filings: async () => [], official: async () => mock.official() },
    resolveAgent: async () => receiver as UserAgentRpcStub,
  });
  return { db, env, snapshot, mock, queries, sent, inputs, run, status: () => portfolioNewsStatus(env, now) };
}

test("opt-in monitoring coalesces overlapping runs, underlying symbols and stories, never exposing account data", async t => {
  const { db, env, snapshot, mock, queries, sent, inputs, run, status } = await fixture(t);
  assert.equal((await status()).state, "disabled");
  await run(now, true);
  assert.deepEqual(queries, []);
  await configurePortfolioNews(env, true);
  mock.feed = ticker => new Response(`<rss><channel>
    ${article(ticker, "Product approved")}${article("archived", "Old story", now - 25 * HOUR)}
    ${article("future", "Future story", now + HOUR)}</channel></rss>`);
  const results = await Promise.all([run(), run(now, true)]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.deepEqual(queries, ["ALPHA", "BETA"]);
  assert.deepEqual(sent, ["ALPHA"]);
  const state = await status();
  assert.equal(state.state, "ok");
  assert.equal(state.totalCount, 2);
  assert.equal(state.checkedCount, 2);
  assert.equal(state.items[0].sourceUrl, "https://news.example.org/ALPHA");
  assert.equal(state.items[0].publishedAt, at(now - 1000));
  assert.equal(state.items[0].research.sources[0].url, official.url);
  assert.equal(state.items[0].research.sources[0].quote, quote);
  assert.equal(JSON.parse(inputs[0]).articles.length, 1);
  assert.doesNotMatch(inputs[0], /Personal Broker|985647|72941|owner@|CONTRACT|private-key|OLD|Future story|Old story/);
  assert.equal(db.prepare("SELECT input_tokens FROM ai_usage WHERE kind = 'portfolio-news'").get()?.input_tokens, 22);
  await run(now + HOUR / 2);
  assert.equal(queries.length, 2);
  snapshot({ snapshot: { status: "ready", positions: [positions[4]] } }, now + HOUR);
  mock.feed = () => new Response(`<rss><channel>${article("syndicated", "Product approved")}</channel></rss>`);
  await run(now + HOUR);
  assert.deepEqual(queries, ["ALPHA", "BETA", "BETA"]);
  assert.equal(inputs.length, 1);
  assert.equal(sent.length, 1);
  await configurePortfolioNews(env, false);
  await run(now + 2 * HOUR);
  assert.equal(queries.length, 3);
});

test("portfolio errors, disconnected accounts and owner changes cannot leak a cached portfolio", async t => {
  const { env, snapshot, queries, run, status } = await fixture(t);
  await configurePortfolioNews(env, true);
  for (const overrides of [{ partialFailures: [{ scope: "positions" }] }, { connections: [{ disabled: true, accountsCount: 1 }] },
    { snapshot: null }, { accounts: [{ isStale: true }], snapshot: { status: "ready", positions: [] } }]) {
    snapshot(overrides);
    assert.equal((await run(now, true))?.state, "error");
  }
  snapshot({}, now - 2 * HOUR);
  assert.equal((await run(now, true))?.state, "error");
  snapshot();
  env.PORTFOLIO_OWNER_EMAIL = "new@example.org";
  assert.equal((await status()).enabled, false);
  await configurePortfolioNews(env, true);
  assert.equal((await run(now, true))?.state, "error");
  assert.deepEqual(queries, []);
  env.PORTFOLIO_OWNER_EMAIL = "owner@example.org";
  snapshot({ snapshot: { status: "ready", positions: [] } });
  assert.equal((await run(now, true))?.state, "ok");
  assert.deepEqual(queries, []);
});

test("bad model references and failed feeds are visible and retryable, quiet results skip future inference", async t => {
  const { env, mock, inputs, sent, run, status } = await fixture(t);
  await configurePortfolioNews(env, true);
  const good = mock.feed;
  mock.feed = ticker => ticker === "BETA" ? new Response(null, { status: 429 }) : good(ticker);
  for (const forged of [{ ticker: "BETA" }, { id: 17 }, { sourceUrl: "https://bad.example.org" }]) {
    mock.reports = [{ ...alert, ...forged }];
    assert.equal((await run(now, true))?.state, "error");
    assert.equal((await status()).items.length, 0);
  }
  mock.reports = [];
  assert.equal((await run(now, true))?.state, "partial");
  assert.equal((await status()).checkedCount, 1);
  mock.feed = good;
  assert.equal((await run(now + HOUR / 2))?.state, "ok");
  assert.equal(inputs.length, 4);
  assert.deepEqual(sent, []);
});

test("delivery failure retries only the missing briefing, independently of model usage", async t => {
  const { env, mock, sent, inputs, run, status } = await fixture(t);
  await configurePortfolioNews(env, true);
  mock.feed = ticker => new Response(`<rss><channel>${article(ticker, "Confirmed " + ticker)}</channel></rss>`);
  mock.reports = [alert, { ...alert, id: 1, ticker: "BETA" }];
  mock.deliver = ticker => ticker !== "ALPHA";
  assert.equal((await run())?.state, "partial");
  assert.deepEqual(sent, ["ALPHA", "BETA"]);
  assert.equal((await status()).items.length, 2);
  mock.deliver = () => true;
  assert.equal((await run(now + HOUR / 2))?.state, "ok");
  assert.deepEqual(sent, ["ALPHA", "BETA", "ALPHA"]);
  assert.equal(inputs.length, 1);
});

test("pausing while a scan is reading news invalidates the run before model or delivery", async t => {
  const { env, mock, run, inputs, sent, status } = await fixture(t);
  await configurePortfolioNews(env, true);
  const good = mock.feed;
  let resume!: () => void;
  const wait = new Promise<void>(resolve => { resume = resolve; });
  const stop = new Promise<void>(resolve => {
    mock.feed = async symbol => { resolve(); await wait; return good(symbol); };
  });
  const running = run();
  await stop;
  assert.equal((await status()).state, "running");
  await configurePortfolioNews(env, false);
  resume();
  await running;
  assert.equal((await status()).state, "disabled");
  assert.deepEqual(inputs, []);
  assert.deepEqual(sent, []);
});

test("registration can catch up a pending alert without re-analyzing it, and ignores sold tickers", async t => {
  const { db, env, snapshot, mock, run, inputs, sent } = await fixture(t);
  db.exec("UPDATE user_agent_subscribers SET has_portfolio_access = 0 WHERE user_sub = 'one'");
  await configurePortfolioNews(env, true);
  mock.feed = ticker => new Response(`<rss><channel>${article(ticker, "Latest " + ticker)}</channel></rss>`);
  mock.reports = [alert, { ...alert, id: 1, ticker: "BETA" }];
  assert.equal((await run())?.state, "partial");
  assert.deepEqual(sent, []);
  db.exec("UPDATE user_agent_subscribers SET has_portfolio_access = 1 WHERE user_sub = 'one'");
  snapshot({ snapshot: { status: "ready", positions: [positions[4]] } });
  assert.equal((await run(now + HOUR / 2))?.state, "ok");
  assert.deepEqual(sent, ["BETA"]);
  assert.equal(inputs.length, 1);
  await configurePortfolioNews(env, false);
  await run(now + 8 * 24 * HOUR);
  assert.equal(db.prepare("SELECT count(*) AS n FROM portfolio_news_sources").get()?.n, 0);
});

test("larger portfolios rotate instead of starving symbols after the per-run limit", async t => {
  const { env, mock, snapshot, queries, run, inputs } = await fixture(t);
  const tickers = Array.from({ length: 27 }, (_, i) => "TEST" + i);
  snapshot({ snapshot: { status: "ready", positions: tickers.map(ticker => ({ ticker, quantity: 1, assetType: "equity" })) } });
  mock.feed = () => new Response("<rss><channel><title>Empty</title></channel></rss>");
  await configurePortfolioNews(env, true);
  assert.equal((await run())?.checkedCount, 24);
  assert.equal((await run(now + HOUR / 2))?.checkedCount, 3);
  assert.deepEqual(new Set(queries), new Set(tickers));
  assert.deepEqual(inputs, []);
});

test("a headline cannot trigger a briefing without recent, traceable, material primary evidence", async t => {
  const { env, mock, sent, run, status } = await fixture(t);
  await configurePortfolioNews(env, true);
  const cases = [
    { evidence: [{ id: 0, quote: "A fabricated disclosure that does not occur in the document." }] },
    { evidence: [{ id: 9, quote }] },
    { evidence: [] },
    { title: "情况有变，立刻清仓" },
    { impact: "建议买入" },
    { materialChange: false },
    { verdict: "unchanged" },
    { verdict: "unverified" },
  ];
  for (const [i, variant] of cases.entries()) {
    mock.feed = () => new Response(`<rss><channel>${article("event" + i, "Product approval " + i, now - 999 + i)}</channel></rss>`);
    mock.assessment = { ...assessment, ...variant };
    await run(now, true);
    assert.ok(["unverified", "unchanged"].includes((await status()).items[0].research.verdict));
    assert.deepEqual(sent, []);
  }
  mock.assessment = assessment;
  mock.feed = () => new Response(`<rss><channel>${article("other", "Another update", now)}</channel></rss>`);
  mock.official = async () => [{ ...official, publishedAt: at(now - 7 * 24 * HOUR) }];
  await run(now, true);
  assert.equal((await status()).items[0].research.verdict, "unverified");
  assert.deepEqual(sent, []);
});

test("silence without originals, then one update when the issuer discloses a material change", async t => {
  const { env, mock, sent, snapshot, run, status, inputs } = await fixture(t);
  await configurePortfolioNews(env, true);
  mock.official = async () => [];
  await run();
  assert.deepEqual(sent, []);
  assert.equal(mock.assessed, 0);
  assert.equal((await status()).items[0].research.verdict, "unverified");
  await run(now + HOUR / 2, true);
  assert.equal(inputs.length, 1);
  snapshot({}, now + 6 * HOUR);
  mock.official = async () => [{ ...official, publishedAt: at(now + 5 * HOUR) }];
  await run(now + 6 * HOUR);
  assert.equal(mock.assessed, 1);
  assert.deepEqual(sent, ["ALPHA"]);
  assert.equal((await status()).items.length, 1);
  assert.equal((await status()).items[0].research.verdict, "confirmed");
});

test("failed primary retrieval never becomes an empty confirmation or burns the next attempt", async t => {
  const { env, mock, sent, run, status } = await fixture(t);
  await configurePortfolioNews(env, true);
  mock.official = async () => { throw new Error("source offline"); };
  assert.equal((await run())?.state, "error");
  assert.equal((await status()).items.length, 0);
  assert.deepEqual(sent, []);
  mock.official = async () => [official];
  await run(now + HOUR / 2);
  assert.deepEqual(sent, ["ALPHA"]);
});

test("headline-blind audit suppresses status inflation, repeated disclosures and pressure to trade", async t => {
  const { env, mock, sent, run, status } = await fixture(t);
  await configurePortfolioNews(env, true);
  for (const [i, field] of (["supported", "neutral", "newDisclosure", "material"] as const).entries()) {
    mock.feed = () => new Response(`<rss><channel>${article("report" + i, "Panic headline " + i, now - 200 + i)}</channel></rss>`);
    mock.audit = { supported: true, neutral: true, newDisclosure: true, material: true, [field]: false };
    await run(now, true);
    const [item] = (await status()).items;
    assert.equal(item.research.verdict, i < 2 ? "unverified" : "unchanged");
    assert.deepEqual(sent, []);
  }
  assert.equal(mock.auditInputs.length, 4);
  for (const input of mock.auditInputs) {
    assert.doesNotMatch(input, /Panic headline|New product approval confirmed|news.example.org/);
    assert.ok(input.includes(quote));
  }
});

test("excess material stories remain eligible in the next scan without another alert for a prior story", async t => {
  const { env, mock, run, sent, inputs } = await fixture(t);
  await configurePortfolioNews(env, true);
  mock.feed = () => new Response("<rss><channel>" +
    [0, 1, 2].map(i => article("case" + i, "Case number " + i, now - i)).join("") + "</channel></rss>");
  mock.reports = [0, 1, 2].map(id => ({ ...alert, id }));
  assert.equal((await run())?.state, "partial");
  assert.equal(sent.length, 2);
  mock.reports = [alert];
  await run(now + HOUR / 2);
  assert.equal(JSON.parse(inputs[1]).articles.length, 1);
  assert.equal(JSON.parse(inputs[1]).articles[0].title, "Case number 2");
  assert.equal(sent.length, 3);
});

test("disabled brokers are isolated, only separately verified symbols work for 24h, and reconnection clears them", async t => {
  const { db, env, snapshot, mock, run, queries } = await fixture(t);
  await configurePortfolioNews(env, true);
  mock.reports = [];
  const data = (disabled: boolean) => ({
    connections: [{ connectionId: "paused", brokerageName: "Example", disabled, accountsCount: 1 }],
    accounts: [{ accountId: "a", connectionId: "paused", isStale: disabled }, { accountId: "b", connectionId: "live" }],
    snapshot: { status: "ready", positions: [
      { ...positions[0], ticker: "FIRST", accountId: "a" }, { ...positions[4], accountId: "b" },
    ] },
  });
  snapshot(data(true));
  const add = db.prepare("INSERT OR REPLACE INTO portfolio_news_symbols VALUES (?, ?, ?, ?)");
  add.run("other", "paused", now, '["OTHER"]');
  const first = await run();
  assert.equal(first?.state, "partial");
  assert.deepEqual(queries.splice(0), ["BETA"]);
  const owner = await portfolioOwnerKey(env);
  add.run(owner, "paused", now, '["BETA","FRESH"]');
  const second = await run(now, true);
  assert.equal(second?.totalCount, 2);
  assert.match(second!.message, /临时跟踪/);
  assert.deepEqual(queries.splice(0), ["BETA", "FRESH"]);
  snapshot(data(true), now + 24 * HOUR);
  assert.equal((await run(now + 24 * HOUR))?.state, "partial");
  assert.deepEqual(queries.splice(0), ["BETA"]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM portfolio_news_symbols").get()?.n, 0);
  add.run(owner, "paused", now + 24 * HOUR, '["FRESH"]');
  snapshot(data(false), now + 24 * HOUR);
  await run(now + 24 * HOUR, true);
  assert.deepEqual(queries.splice(0), ["BETA", "FIRST"]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM portfolio_news_symbols").get()?.n, 0);
});

test("screening isolates malformed records and normalizes terms without discarding valid leads", async t => {
  const { env, mock, run, sent, status, inputs } = await fixture(t);
  await configurePortfolioNews(env, true);
  mock.feed = ticker => new Response(`<rss><channel>${article(ticker, "Confirmed " + ticker)}</channel></rss>`);
  mock.reports = [
    { ...alert, id: 1, ticker: "BETA", sourceUrl: "https://untrusted.example.org" },
    { ...alert, terms: ["Co.’s", "invented synonym", "https://foreign.example.org"] }, alert,
  ];
  assert.equal((await run())?.state, "partial");
  assert.deepEqual(sent, ["ALPHA"]);
  assert.equal((await status()).items.length, 1);
  mock.reports = [{ ...alert, ticker: "BETA" }];
  await run(now + HOUR / 2);
  assert.deepEqual(sent, ["ALPHA", "BETA"]);
  assert.equal(JSON.parse(inputs[1]).articles.length, 1);
});

test("unconfirmed news can retain a verified background passage without sending a notification", async t => {
  const { env, mock, run, sent, status } = await fixture(t);
  await configurePortfolioNews(env, true);
  mock.assessment = { ...assessment, verdict: "unverified", materialChange: false };
  await run();
  const [item] = (await status()).items;
  assert.equal(item.research.verdict, "unverified");
  assert.equal(item.research.sources[0].quote, quote);
  assert.doesNotMatch(item.summary, /已批准/);
  assert.deepEqual(sent, []);
});
