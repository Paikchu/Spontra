import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test, { type TestContext } from "node:test";
import type { AnalysisEnv } from "../../../operations.ts";
import type { UserAgentRpcStub } from "../chat/binding.ts";
import { PORTFOLIO_CACHE_SCHEMA_VERSION } from "./contract.ts";
import { configurePortfolioNews, portfolioNewsStatus, runPortfolioNews, deliverNewsResearch } from "./news.ts";
import type { NewsLead, NewsFinding } from "../../research/news-contract.ts";
import { sha256 } from "../../../lib/sha256.ts";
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

const feed = (items: string) => new Response(`<rss><channel>${items}</channel></rss>`);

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
      accounts: [{ accountId: "demo", isStale: false }], connections: [],
      snapshot: { status: "ready", positions: positions.map(p => ({ ...p, accountId: "demo" })) }, ...overrides };
    db.prepare(`INSERT OR REPLACE INTO portfolio_cache
      (portfolio_key, schema_version, payload_json, payload_hash, retrieved_at, synced_at, expires_at, updated_at)
      VALUES ('owner', ?, ?, 'hash', ?, ?, ?, ?)`).run(payload.schemaVersion, JSON.stringify(payload), at(time), at(time), at(time + HOUR), at(time));
  }
  snapshot();
  db.exec(`INSERT INTO user_agent_subscribers (user_sub, email, display_name, has_portfolio_access, last_seen_at) VALUES ('one', 'Owner@example.org', 'name', 1, '2026-01-01'),
    ('other', 'another@example.org', 'someone', 1, '2026-03-01'), ('denied', 'owner@example.org', 'denied', 0, '2026-05-01')`);

  const queries: string[] = [];
  const sent: string[] = [];
  const inputs: NewsLead[] = [];
  const jobs = new Map<string, NewsLead>();
  const mock: {
    feed(ticker: string): Response | Promise<Response>;
    deliver(ticker: string): boolean;
    launch(lead: NewsLead): Promise<string>;
  } = {
    feed: () => feed(article("story", "Product approved")),
    deliver: (ticker: string) => !!ticker,
    launch: async (lead: NewsLead) => {
      const id = "res_" + inputs.length;
      inputs.push(lead);
      jobs.set(id, lead);
      const hash = await sha256(lead.url);
      db.prepare(`INSERT INTO research_runs
        (run_id, skill_id, skill_version, trigger_mode, subject_key, ticker, source_fingerprint, objective, status, created_at, updated_at)
        VALUES (?, 'news', 1, 'auto', ?, ?, ?, 'test', 'running', ?, ?)`)
        .run(id, "news:" + lead.ticker + ":" + hash, lead.ticker, hash, at(Date.now()), at(Date.now()));
      return id;
    },
  };
  async function complete(id: string, verdict: NewsFinding["research"]["verdict"] = "reported") {
    const lead = jobs.get(id)!;
    const hash = await sha256(lead.url);
    const finding: NewsFinding = {
      eventKey: "portfolio-news:" + hash, ticker: lead.ticker, title: "新进展", summary: "本次调研结果。",
      impact: "上市可能提前。", sourceUrl: lead.url, publishedAt: lead.publishedAt, severity: "watch",
      research: { verdict, watchFor: "关注下一次确认。", sources: [] },
    };
    db.prepare("INSERT INTO research_news_results VALUES (?, ?, ?, ?)").run(id, "news:" + lead.ticker + ":" + hash,
      JSON.stringify(finding), at(now));
    db.prepare("UPDATE research_runs SET status='completed' WHERE run_id = ?").run(id);
  }
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    assert.equal(request.method, "GET");
    const ticker = new URL(request.url).searchParams.get("s")!;
    queries.push(ticker);
    return mock.feed(ticker);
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
  const resolveAgent = async () => receiver as UserAgentRpcStub;
  const run = (time = now, manual = false) => runPortfolioNews(env, {
    now: time, manual, fetcher, launch: mock.launch, resolveAgent,
  });
  const notify = (id: string, time = now) => deliverNewsResearch(env, id, { now: time, resolveAgent });
  const enable = (on = true) => configurePortfolioNews(env, on);
  return { db, env, snapshot, mock, queries, sent, inputs, run, notify, complete, enable, fetcher, resolveAgent,
    status: () => portfolioNewsStatus(env, now) };
}

test("one public lead per article, never a model call or private holdings in the scan", async t => {
  const { db, mock, queries, sent, inputs, run, status, enable, notify, complete } = await fixture(t);
  assert.equal((await status()).state, "disabled");
  await run(now, true);
  assert.deepEqual(queries, []);
  await enable();
  db.exec("INSERT INTO portfolio_news_domains VALUES ('BETA','Gizmo Inc|Gizmo','example.org','/')");
  mock.feed = ticker => feed(article(ticker, "Gizmo product approved") +
    article("archived", "Old story", now - 25 * HOUR) + article("future", "Future story", now + HOUR));
  const results = await Promise.all([run(), run(now, true)]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.deepEqual(queries, ["ALPHA", "BETA"]);
  assert.deepEqual(inputs, [{ ticker: "BETA", title: "Gizmo product approved", summary: "New product approval confirmed",
    url: "https://news.example.org/ALPHA", publishedAt: at(now - 1000) }]);
  assert.deepEqual(sent, []);
  assert.equal((await status()).totalCount, 2);
  assert.match((await status()).message, /1 条新闻等待/);
  await complete("res_0");
  await Promise.all([notify("res_0"), notify("res_0")]);
  await notify("res_0");
  assert.deepEqual(sent, ["BETA"]);
  assert.equal((await status()).items[0].research.verdict, "reported");
  assert.equal(db.prepare("SELECT count(*) AS n FROM portfolio_news_sources WHERE delivered_at IS NOT NULL").get()?.n, 1);
  await run(now + HOUR / 2);
  assert.equal(queries.length, 2);
  mock.feed = () => feed(article("other", "gizmo  product approved"));
  await run(now + HOUR);
  assert.equal(inputs.length, 1);
  assert.equal(sent.length, 1);
  await enable(false);
  await run(now + 8 * 24 * HOUR);
  assert.equal(queries.length, 4);
  assert.equal(db.prepare("SELECT count(*) AS n FROM portfolio_news_sources").get()?.n, 0);
});

test("the real launch path reuses an existing shared result without a second agent", async t => {
  const { env, mock, fetcher, resolveAgent, complete, sent, enable, db } = await fixture(t);
  await enable();
  const id = await mock.launch({ ticker: "ALPHA", title: "Product approved", summary: "", url: "https://news.example.org/story",
    publishedAt: at(now - 1000) });
  await complete(id, "confirmed");
  await runPortfolioNews(env, { now, fetcher, resolveAgent });
  assert.deepEqual(sent, ["ALPHA"]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM research_runs").get()?.n, 1);
});

test("portfolio errors, stale snapshots and owner changes cannot leak a cached portfolio", async t => {
  const { env, snapshot, queries, run, status, enable } = await fixture(t);
  await enable();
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
  await enable();
  assert.equal((await run(now, true))?.state, "error");
  assert.deepEqual(queries, []);
  env.PORTFOLIO_OWNER_EMAIL = "owner@example.org";
  snapshot({ snapshot: { status: "ready", positions: [] } });
  assert.equal((await run(now, true))?.state, "ok");
});

test("pending results catch up at the next tick, independently of feed refresh and delivery retries", async t => {
  const { mock, sent, inputs, run, status, queries, complete, enable } = await fixture(t);
  await enable();
  mock.feed = ticker => feed(article(ticker, "Latest " + ticker));
  await run();
  await complete("res_0", "clarified");
  await complete("res_1", "confirmed");
  mock.deliver = ticker => ticker !== "ALPHA";
  await run(now + HOUR / 6);
  assert.deepEqual(sent, ["ALPHA", "BETA"]);
  assert.equal((await status()).items.length, 2);
  assert.match((await status()).message, /简报待重试/);
  mock.deliver = () => true;
  await run(now + HOUR / 2);
  assert.deepEqual(sent, ["ALPHA", "BETA", "ALPHA"]);
  assert.equal(inputs.length, 2);
  assert.equal(queries.length, 2);
  assert.equal((await status()).checkedAt, at(now));
});

test("pausing while reading invalidates the scan and prevents a launch", async t => {
  const { mock, run, inputs, sent, status, enable } = await fixture(t);
  await enable();
  const good = mock.feed;
  let resume!: () => void;
  const wait = new Promise<void>(resolve => { resume = resolve; });
  const stop = new Promise<void>(resolve => {
    mock.feed = async symbol => { resolve(); await wait; return good(symbol); };
  });
  const running = run();
  await stop;
  assert.equal((await status()).state, "running");
  await enable(false);
  resume();
  await running;
  assert.equal((await status()).state, "disabled");
  assert.deepEqual(inputs, []);
  assert.deepEqual(sent, []);
});

test("a completion checks current subscription and holdings, then switches to a remaining relevant ticker", async t => {
  const { snapshot, run, inputs, notify, sent, enable, complete } = await fixture(t);
  await enable();
  await run();
  await complete("res_0");
  await enable(false);
  await notify("res_0");
  assert.deepEqual(sent, []);
  await enable();
  snapshot({ snapshot: { status: "ready", positions: [{ ...positions[4], accountId: "demo" }] } });
  await notify("res_0");
  assert.equal(inputs.length, 1);
  await run(now + HOUR / 6);
  assert.equal(inputs[1].ticker, "BETA");
  await complete("res_1");
  snapshot({ snapshot: { status: "ready", positions: [] } });
  await notify("res_1");
  await run(now + HOUR / 2);
  assert.deepEqual(sent, []);
});

test("larger portfolios rotate instead of starving symbols after the per-run limit", async t => {
  const { mock, snapshot, queries, run, inputs, enable } = await fixture(t);
  const tickers = Array.from({ length: 27 }, (_, i) => "TEST" + i);
  snapshot({ snapshot: { status: "ready", positions: tickers.map(ticker => ({ accountId: "demo", ticker, quantity: 1, assetType: "equity" })) } });
  mock.feed = () => feed("");
  await enable();
  assert.equal((await run())?.checkedCount, 24);
  assert.equal((await run(now + HOUR / 2))?.checkedCount, 3);
  assert.deepEqual(new Set(queries), new Set(tickers));
  assert.deepEqual(inputs, []);
});

test("excess and failed jobs survive feed eviction, quiet outcomes never alert, cancelled jobs stay cancelled", async t => {
  const { db, mock, queries, run, inputs, sent, complete, enable, status } = await fixture(t);
  mock.feed = () => feed(Array.from({ length: 9 }, (_, i) => article("case" + i, "Case " + i, now - i)).join(""));
  await enable();
  await run();
  assert.equal(inputs.length, 6);
  await complete("res_0", "unchanged");
  await complete("res_1", "unverified");
  db.exec("UPDATE research_runs SET status='failed' WHERE run_id='res_2'; UPDATE research_runs SET status='cancelled' WHERE run_id='res_3'");
  await run(now + HOUR / 6);
  assert.equal(inputs.length, 9);
  assert.deepEqual(sent, []);
  assert.equal((await status()).items.length, 2);
  mock.feed = () => feed("");
  await run(now + HOUR / 2);
  assert.equal(inputs.length, 10);
  assert.equal(inputs[9].url, inputs[2].url);
  assert.equal(queries.length, 2);
});

test("repeated launch failures back off and stop without holding later stories", async t => {
  const { mock, run, inputs, enable, status } = await fixture(t);
  let attempts = 0;
  const launch = mock.launch;
  mock.launch = lead => {
    if (lead.title === "Case 0") { attempts++; throw new Error("unavailable"); }
    return launch(lead);
  };
  mock.feed = () => feed(article("fail", "Case 0") + article("ok", "Case 1"));
  await enable();
  await run();
  await run(now + HOUR / 6);
  await run(now + HOUR / 2);
  await run(now + HOUR);
  assert.equal(attempts, 3);
  assert.equal(inputs.length, 1);
  assert.match((await status()).message, /1 条新闻调研失败/);
});

test("disabled brokers are isolated, only separately verified symbols work for 24h, and reconnection clears them", async t => {
  const { db, env, snapshot, mock, run, queries } = await fixture(t);
  await configurePortfolioNews(env, true);
  mock.feed = () => feed("");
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

test("a missing subscriber cannot lose a result, and unassociated or mismatched run events cannot notify", async t => {
  const { db, mock, run, notify, sent, enable, complete, status } = await fixture(t);
  mock.feed = ticker => feed(article(ticker, "Latest " + ticker));
  await enable();
  await run();
  await complete("res_0");
  await complete("res_1");
  db.exec("UPDATE user_agent_subscribers SET has_portfolio_access=0 WHERE user_sub='one'");
  await notify("unlinked");
  assert.equal((await status()).items.length, 0);
  await notify("res_0");
  assert.match((await status()).message, /简报待重试/);
  db.exec("UPDATE user_agent_subscribers SET has_portfolio_access=1 WHERE user_sub='one'");
  db.exec("UPDATE research_news_results SET result_json=json_set(result_json, '$.eventKey', 'foreign') WHERE run_id='res_1'");
  await notify("res_1");
  assert.deepEqual(sent, []);
  await run(now + HOUR / 2);
  assert.deepEqual(sent, ["ALPHA"]);
  assert.equal((await status()).items.length, 1);
});

test("expired results cannot be delivered after an outage even when the matching position is still held", async t => {
  const { run, snapshot, notify, sent, enable, complete, status } = await fixture(t);
  await enable();
  await run();
  await complete("res_0");
  snapshot({}, now + 25 * HOUR);
  await notify("res_0", now + 25 * HOUR);
  assert.deepEqual(sent, []);
  assert.equal((await status()).items.length, 0);
});

test("a full page of disconnected accounts cannot starve current holdings and can resume after reconnect", async t => {
  const { db, env, snapshot, mock, inputs, run, enable } = await fixture(t);
  await enable();
  const owner = await portfolioOwnerKey(env);
  const enqueue = db.prepare(`INSERT INTO portfolio_news_sources
    (owner_key, source_key, headline_key, reviewed_at, candidate_json) VALUES (?, ?, ?, ?, ?)`);
  for (let i = 0; i < 32; i++) {
    const lead = { ticker: "OLD", url: "https://news.example.org/old-" + i, title: "Old broker " + i,
      summary: "", publishedAt: at(now - 5000) };
    enqueue.run(owner, await sha256(lead.url), await sha256(lead.title), now - 1000, JSON.stringify({ lead, alternatives: [] }));
  }
  const data = (disabled: boolean) => ({
    connections: [{ connectionId: "old", brokerageName: "Example", disabled, accountsCount: 1 }],
    accounts: [{ accountId: "a", connectionId: "old", isStale: disabled }, { accountId: "b", connectionId: "live" }],
    snapshot: { status: "ready", positions: [
      { ...positions[0], ticker: "OLD", accountId: "a" }, { ...positions[4], accountId: "b" },
    ] },
  });
  snapshot(data(true));
  await run();
  assert.deepEqual(inputs.map(lead => lead.ticker), ["BETA"]);
  const deferred = db.prepare("SELECT count(*) AS n FROM portfolio_news_sources WHERE next_retry > ?").get(now)?.n;
  assert.equal(deferred, 31);
  mock.feed = () => feed("");
  await run(now + HOUR / 6);
  assert.equal(inputs.length, 1);
  snapshot(data(false), now + HOUR / 2);
  await run(now + HOUR / 2);
  assert.deepEqual(inputs.slice(1).map(lead => lead.ticker), Array(6).fill("OLD"));
});

test("an administrator run or mismatched association cannot be delivered, even with a forged matching event key", async t => {
  for (const mutation of [
    "UPDATE research_runs SET trigger_mode = 'admin'",
    "UPDATE research_runs SET source_fingerprint = 'mismatch'",
    "UPDATE research_runs SET subject_key = 'manual:news:ALPHA:x'",
    "UPDATE research_news_results SET subject_key = 'unrelated'",
    "UPDATE research_news_results SET result_json = json_set(result_json, '$.sourceUrl', 'https://news.example.org/unrelated')",
  ]) {
    const { db, sent, enable, run, complete, notify } = await fixture(t);
    await enable();
    await run();
    await complete("res_0");
    db.exec(mutation);
    await notify("res_0");
    assert.deepEqual(sent, [], mutation);
    const job = db.prepare("SELECT research_run_id, next_retry, delivered_at FROM portfolio_news_sources").get()!;
    assert.equal(job.research_run_id, null);
    assert.ok(Number(job.next_retry) > now);
    assert.equal(job.delivered_at, null);
  }
});
