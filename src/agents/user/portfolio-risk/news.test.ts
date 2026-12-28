import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test, { type TestContext } from "node:test";
import type { AnalysisEnv } from "../../../operations.ts";
import type { UserAgentRpcStub } from "../chat/binding.ts";
import { PORTFOLIO_CACHE_SCHEMA_VERSION, type PortfolioNewsItem } from "./contract.ts";
import { configurePortfolioNews, portfolioNewsStatus, runPortfolioNews, deliverNewsResearch } from "./news.ts";
import { newsArticleFingerprint, articleNewsSubject, issuerNewsSubject, type NewsLead, type NewsFinding } from "../../research/news-contract.ts";
import type { NewsBatch } from "../chat/contract.ts";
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
  const received: PortfolioNewsItem[] = [];
  const batches: NewsBatch[] = [];
  const inputs: NewsLead[] = [];
  const jobs = new Map<string, NewsLead>();
  const mock: {
    feed(ticker: string): Response | Promise<Response>;
    deliver(ticker: string): boolean;
    relevant(ticker: string): boolean;
    launch(lead: NewsLead): Promise<string>;
    compare: import("./news-intake.ts").CompareBatch;
  } = {
    feed: ticker => feed(ticker === "ALPHA" ? article("story", "Product approved") : ""),
    deliver: (ticker: string) => !!ticker,
    compare: async pairs => pairs.map(() => "unknown"),
    relevant: () => true,
    launch: async (lead: NewsLead) => {
      const id = "res_" + inputs.length;
      inputs.push(lead);
      jobs.set(id, lead);
      const hash = await newsArticleFingerprint(lead);
      db.prepare(`INSERT INTO research_runs
        (run_id, skill_id, skill_version, trigger_mode, subject_key, ticker, source_fingerprint, objective, status, created_at, updated_at)
        VALUES (?, 'news', 1, 'auto', ?, ?, ?, 'test', 'running', ?, ?)`)
        .run(id, articleNewsSubject(hash), lead.ticker, hash, at(Date.now()), at(Date.now()));
      return id;
    },
  };
  async function complete(id: string, verdict: NewsFinding["research"]["verdict"] = "reported") {
    const lead = jobs.get(id)!;
    const hash = await newsArticleFingerprint(lead);
    const finding: NewsFinding = {
      eventKey: "portfolio-news:" + hash, ticker: lead.ticker, title: "新进展", summary: "本次调研结果。",
      impact: "上市可能提前。", sourceUrl: lead.url, publishedAt: lead.publishedAt, developmentAt: lead.publishedAt, severity: "watch",
      research: { verdict, watchFor: "关注下一次确认。", sources: [] },
    };
    db.prepare("INSERT INTO research_news_results SELECT run_id,subject_key,?,? FROM research_runs WHERE run_id=?")
      .run(JSON.stringify(finding), at(now), id);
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
      assert.ok(event.newsBatch);
      assert.equal(event.related, undefined);
      const { newsBatch, ...article } = event;
      batches.push(newsBatch);
      received.push(article);
      const relevant = newsBatch.tickers.filter(mock.relevant);
      if (!relevant.length) return { accepted: false, newsItem: {
        ...article, research: { ...article.research, verdict: "unchanged" },
      } };
      const [primary, ...related] = relevant.map(ticker => ({ ...article, ticker, impact: "影响 " + ticker }));
      sent.push(primary.ticker);
      if (!mock.deliver(primary.ticker)) throw new Error("Transient failure");
      return { accepted: true, newsItem: related.length ? { ...primary, related } : primary };
    },
  };
  const resolveAgent = async () => receiver as UserAgentRpcStub;
  const run = (time = now, manual = false) => runPortfolioNews(env, {
    now: time, manual, fetcher, launch: mock.launch, resolveAgent, compare: mock.compare,
  });
  const notify = (id: string, time = now) => deliverNewsResearch(env, id, { now: time, resolveAgent });
  const enable = (on = true) => configurePortfolioNews(env, on);
  return { db, env, snapshot, mock, queries, sent, received, batches, inputs, run, notify, complete, enable, fetcher, resolveAgent,
    status: () => portfolioNewsStatus(env, now) };
}

test("identical headlines from different URLs share one public run and one private impact batch", async t => {
  const { db, mock, queries, sent, received, batches, inputs, run, status, enable, notify, complete } = await fixture(t);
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
  assert.deepEqual(inputs, [{
    ticker: "BETA", title: "Gizmo product approved", summary: "New product approval confirmed",
    url: "https://news.example.org/ALPHA", publishedAt: at(now - 1000),
  }]);
  assert.deepEqual(sent, []);
  assert.equal((await status()).totalCount, 2);
  assert.match((await status()).message, /1 条新闻等待/);
  await complete("res_0");
  await Promise.all([notify("res_0"), notify("res_0"), run(now + HOUR / 6)]);
  await notify("res_0");
  assert.deepEqual(sent, ["BETA"]);
  assert.deepEqual(batches, [{ runId: "res_0", tickers: ["BETA", "ALPHA"] }]);
  assert.equal(received[0].related, undefined);
  assert.doesNotMatch(JSON.stringify(received), /985647|72941|Personal Broker|_checked/);
  const [saved] = (await status()).items;
  assert.equal(saved.research.verdict, "reported");
  assert.equal(saved.impact, "影响 BETA");
  assert.deepEqual(saved.related?.map(r => r.ticker), ["ALPHA"]);
  assert.equal(saved.related?.[0].eventKey, received[0].eventKey);
  assert.equal(saved.related?.[0].sourceUrl, received[0].sourceUrl);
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

test("a sold anchor is excluded from the private batch without launching a replacement research run", async t => {
  const { snapshot, run, inputs, notify, sent, enable, complete, mock, batches, status } = await fixture(t);
  mock.feed = () => feed(article("story", "Product approved"));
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
  assert.deepEqual(batches, [{ runId: "res_0", tickers: ["BETA"] }]);
  assert.deepEqual(sent, ["BETA"]);
  assert.equal((await status()).items[0].ticker, "BETA");
});

test("a complete sale makes the entire shared article quiet", async t => {
  const { snapshot, run, notify, enable, complete, mock, received } = await fixture(t);
  mock.feed = () => feed(article("story", "Product approved"));
  await enable();
  await run();
  await complete("res_0");
  snapshot({ snapshot: { status: "ready", positions: [] } });
  await notify("res_0");
  await run(now + HOUR / 2);
  assert.deepEqual(received, []);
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
  mock.feed = ticker => feed(ticker === "ALPHA" ? Array.from({ length: 9 }, (_, i) => article("case" + i, "Case " + i, now - i)).join("") : "");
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
  mock.feed = ticker => feed(ticker === "ALPHA" ? article("fail", "Case 0") + article("ok", "Case 1") : "");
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
  mock.feed = () => feed(article("story", "Product approved"));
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
    "UPDATE research_news_results SET result_json = json_set(result_json, '$.ticker', 'OTHER')",
    "UPDATE research_news_results SET result_json = json_set(result_json, '$.newsBatch', json_object('tickers', json_array('BETA')))",
    "UPDATE research_news_results SET result_json = json_set(result_json, '$.related', json_array(json_object('ticker','BETA')))",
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

test("an article explicitly naming another holding still launches only one public request", async t => {
  const { db, mock, enable, run, inputs, complete, notify, batches } = await fixture(t);
  await enable();
  db.exec("INSERT INTO portfolio_news_domains VALUES ('BETA','Gizmo Inc|Gizmo','example.org','/')");
  mock.feed = ticker => feed(ticker === "ALPHA" ? article("one", "ALPHA and Gizmo agree to cooperate") : "");
  assert.equal((await run())?.started, 1);
  assert.deepEqual(inputs.map(lead => lead.ticker), ["ALPHA"]);
  assert.doesNotMatch(JSON.stringify(inputs), /BETA|tickers|branches/);
  await complete("res_0");
  await Promise.all([notify("res_0"), notify("res_0"), run(now + HOUR / 6)]);
  assert.deepEqual(batches, [{ runId: "res_0", tickers: ["ALPHA", "BETA"] }]);
});

test("a late matching feed reuses the original public result, including a syndicated URL, without another research run", async t => {
  const { db, mock, run, inputs, enable, complete, notify, received, batches, status } = await fixture(t);
  await enable();
  await run();
  await complete("res_0");
  await notify("res_0");
  const receipt = () => db.prepare("SELECT delivered_at FROM portfolio_news_sources").get()!.delivered_at;
  assert.equal(receipt(), now);
  mock.feed = ticker => feed(ticker === "BETA" ? article("syndicated", "Product   approved") : "");
  const again = await run(now + HOUR / 2, true);
  assert.equal(again?.started, 0);
  assert.equal(inputs.length, 1);
  assert.deepEqual(batches, [
    { runId: "res_0", tickers: ["ALPHA"] },
    { runId: "res_0", tickers: ["ALPHA", "BETA"] },
  ]);
  assert.equal(received[1].eventKey, received[0].eventKey);
  assert.equal(received[1].sourceUrl, received[0].sourceUrl);
  assert.equal(receipt(), now);
  await run(now + HOUR, true);
  assert.equal(inputs.length, 1);
  assert.equal(received.length, 2);
  const history = await status();
  assert.equal(history.items.length, 1);
  assert.deepEqual(history.items[0].related?.map(f => f.ticker), ["BETA"]);
  assert.doesNotMatch(JSON.stringify(history), /_checked|runId/);
});

test("a pending article gains an issuer; the user agent may select only that issuer for the notification", async t => {
  const { mock, enable, run, inputs, complete, notify, received, status, batches } = await fixture(t);
  await enable();
  await run();
  mock.feed = () => feed(article("story", "Newer headline"));
  await run(now, true);
  mock.relevant = ticker => ticker === "BETA";
  await complete("res_0");
  await notify("res_0");
  assert.equal(inputs.length, 1);
  assert.deepEqual(batches, [{ runId: "res_0", tickers: ["ALPHA", "BETA"] }]);
  assert.deepEqual(received.map(r => r.ticker), ["ALPHA"]);
  assert.equal((await status()).items[0].ticker, "BETA");
  await run(now, true);
  assert.equal(inputs.length, 1);
  assert.equal(received.length, 1);
});

test("a quiet article remains quiet when another feed picks it up", async t => {
  const { mock, enable, run, inputs, complete, notify, received } = await fixture(t);
  await enable();
  await run();
  await complete("res_0", "unchanged");
  await notify("res_0");
  mock.feed = () => feed(article("story", "Product approved"));
  await run(now, true);
  await run(now, true);
  assert.deepEqual(received, []);
  assert.equal(inputs.length, 1);
});

test("an eight-issuer article consumes a single launch slot, and one private request after completion", async t => {
  const { mock, run, enable, snapshot, complete, notify, inputs, batches } = await fixture(t);
  const tickers = Array.from({ length: 8 }, (_, i) => "TICK" + i);
  snapshot({ snapshot: { status: "ready", positions: tickers.map(ticker => ({ accountId: "demo", ticker, quantity: 1, assetType: "equity" })) } });
  mock.feed = () => feed(article("story", "Joint venture approved"));
  await enable();
  assert.equal((await run())?.started, 1);
  assert.equal(inputs.length, 1);
  await complete("res_0");
  await Promise.all([notify("res_0"), notify("res_0")]);
  assert.deepEqual(batches, [{ runId: "res_0", tickers }]);
});

test("additional issuer matches respect names, case variants, explicit short codes and word boundaries", async t => {
  const { mock, run, enable, snapshot, inputs, batches, complete, notify } = await fixture(t);
  const tickers = ["ALPHA", "AMD", "T", "NVDA", "SPCX", "V", "ON", "IT", "COST"];
  snapshot({ snapshot: { status: "ready", positions: tickers.map(ticker => ({ accountId: "demo", ticker, quantity: 1, assetType: "equity" })) } });
  mock.feed = ticker => feed(ticker === "ALPHA"
    ? article("distinct", "Nvidia and SPACEX partner with $AMD and NYSE: T") +
      article("ambiguous", "IT organizations focus ON cost and visa delays at NotNvidia") : "");
  await enable();
  await run();
  assert.equal(inputs.length, 2);
  for (const id of ["res_0", "res_1"]) { await complete(id); await notify(id); }
  const targets = (slug: string) => batches[inputs.findIndex(i => i.url.endsWith("/" + slug))].tickers;
  assert.deepEqual(targets("distinct").sort(), tickers.slice(0, 5).sort());
  assert.deepEqual(targets("ambiguous"), ["ALPHA"]);
});

test("private delivery retries reuse the same paid article for all issuers and preserve receipt semantics", async t => {
  const { db, mock, run, enable, complete, notify, received, inputs, batches } = await fixture(t);
  await enable();
  mock.feed = () => feed(article("joint", "Joint venture approved"));
  mock.deliver = () => false;
  await run();
  await complete("res_0");
  await notify("res_0");
  const first = db.prepare("SELECT delivered_at, candidate_json FROM portfolio_news_sources").get()!;
  assert.equal(first.delivered_at, null);
  assert.ok(first.candidate_json);
  mock.deliver = () => true;
  await run(now + HOUR / 6);
  assert.equal(received.length, 2);
  assert.deepEqual(batches[1], batches[0]);
  assert.equal(inputs.length, 1);
  assert.equal(db.prepare("SELECT delivered_at FROM portfolio_news_sources").get()!.delivered_at, now + HOUR / 6);
});

test("a pre-upgrade active task keeps its association and uses its result for all alternative tickers", async t => {
  const { db, enable, run, inputs, complete, notify, batches } = await fixture(t);
  await enable();
  await run();
  const key = issuerNewsSubject("ALPHA", await sha256(inputs[0].url));
  db.prepare("UPDATE research_runs SET subject_key=?").run(key);
  db.prepare("UPDATE portfolio_news_sources SET candidate_json=?")
    .run(JSON.stringify({ lead: inputs[0], alternatives: ["BETA", "BETA", "ALPHA"] }));
  await complete("res_0");
  await notify("res_0");
  await run(now + HOUR / 6);
  assert.equal(inputs.length, 1);
  assert.deepEqual(batches, [{ runId: "res_0", tickers: ["ALPHA", "BETA"] }]);
});

test("already-paid legacy siblings are drained once without launching a third task or ignoring a material result", async t => {
  const { db, enable, run, mock, inputs, complete, notify, batches } = await fixture(t);
  await enable();
  await run();
  const lead = inputs[0];
  const hash = await newsArticleFingerprint(lead);
  db.prepare("UPDATE research_runs SET subject_key=? WHERE run_id='res_0'").run(issuerNewsSubject("ALPHA", hash));
  const second = await mock.launch({ ...lead, ticker: "BETA" });
  db.prepare("UPDATE research_runs SET subject_key=? WHERE run_id=?").run(issuerNewsSubject("BETA", hash), second);
  db.prepare("UPDATE portfolio_news_sources SET candidate_json=?").run(JSON.stringify({
    lead, branches: [{ticker:"ALPHA", runId:"res_0"}, {ticker:"BETA", runId:second}],
  }));
  await complete("res_0", "unchanged");
  await notify("res_0");
  assert.equal(batches.length, 0);
  await complete(second);
  await Promise.all([notify(second), notify("res_0"), run(now + HOUR / 6)]);
  assert.equal(inputs.length, 2);
  assert.deepEqual(batches, [{ runId: second, tickers:["ALPHA","BETA"] }]);
});

test("pre-upgrade checked receipts only reopen when another held ticker joins the article", async t => {
  const { db, mock, enable, run, inputs, batches, complete, notify, snapshot } = await fixture(t);
  await enable();
  await run();
  await complete("res_0");
  await notify("res_0");
  db.exec(`UPDATE portfolio_news_sources SET alert_json=json_set(alert_json,'$._checked',
    json_array(json_object('ticker','ALPHA','runId','res_0'),json_object('ticker','BETA','stopped','cancelled')))`);
  mock.feed = () => feed(article("story", "Product approved"));
  await run(now, true);
  assert.equal(batches.length, 1);
  snapshot({ snapshot: { status: "ready", positions: [...positions, { ticker: "THIRD", quantity:1, assetType:"equity" }]
    .map(p => ({...p,accountId:"demo"})) } });
  await run(now, true);
  assert.equal(inputs.length, 1);
  assert.equal(batches.length, 2);
  assert.match(batches[1].tickers.join(","), /THIRD/);
});

test("the private news page combines different public sources covering the same joint milestone", async t => {
  const { db, env, enable, status } = await fixture(t);
  await enable();
  const key = await portfolioOwnerKey(env);
  const story = { subject: "南区物流港合作项目", milestone: "完成签约", scope: "shared" };
  for (const ticker of ["ALPHA", "BETA"]) {
    db.prepare(`INSERT INTO portfolio_news_sources (owner_key,source_key,headline_key,reviewed_at,delivered_at,alert_json)
       VALUES (?,?,?,?,?,?)`).run(key, ticker, ticker, now, now, JSON.stringify({
      ticker, story, title: ticker + "签约", summary: "物流港", impact: ticker + "的影响",
      research: { verdict:"reported", sources:[] }, sourceUrl:"https://news.example.org/" + ticker, publishedAt: at(now)
    }));
  }
  const items = (await status()).items;
  assert.equal(items.length, 1);
  assert.deepEqual([items[0].ticker, items[0].related?.[0].ticker].sort(), ["ALPHA", "BETA"]);
});

test("full-text participants expand only the private held symbols, not the public request or a later rescan", async t => {
  const { db, mock, enable, run, inputs, complete, notify, batches, status } = await fixture(t);
  await enable();
  await run();
  await complete("res_0");
  const participants = ["BETA", "BETA", "ALPHA", "NOTHELD", "USD", "OLD", "bad ticker"].map(ticker =>
    ({ ticker, role: "public company role" }));
  db.prepare("UPDATE research_news_results SET result_json=json_set(result_json,'$.participants',json(?))")
    .run(JSON.stringify(participants));
  await notify("res_0");
  assert.deepEqual(batches, [{ runId: "res_0", tickers: ["ALPHA", "BETA"] }]);
  const item = (await status()).items[0];
  assert.deepEqual(item.related?.map(other => other.ticker), ["BETA"]);
  mock.feed = () => feed(article("story", "Product approved"));
  await run(now + HOUR / 6, true);
  assert.equal(inputs.length, 1);
  assert.doesNotMatch(JSON.stringify(inputs), /tickers|BETA|NOTHELD/);
  assert.equal(batches.length, 1);
});

test("a cached article with a different public anchor is reused without adding that anchor to private holdings", async t => {
  const { db, mock, env, enable, fetcher, resolveAgent, batches, complete, inputs, status } = await fixture(t);
  await enable();
  const id = await mock.launch({ ticker: "OTHER", title: "Product approved", summary: "",
    url: "https://news.example.org/story", publishedAt: at(now - 1000) });
  await complete(id);
  await runPortfolioNews(env, { now, fetcher, resolveAgent });
  assert.equal(inputs.length, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM research_runs").get()?.n, 1);
  assert.deepEqual(batches, [{ runId: id, tickers: ["ALPHA"] }]);
  assert.equal((await status()).items[0].ticker, "ALPHA");
});

test("a sold RSS anchor does not hide a held counterparty discovered in the full article", async t => {
  const { db, enable, run, snapshot, complete, notify, inputs, batches } = await fixture(t);
  await enable();
  await run();
  await complete("res_0");
  snapshot({ snapshot: { status: "ready", positions: [{ ...positions[4], accountId: "demo" }] } });
  db.exec(`UPDATE research_news_results SET result_json=json_set(result_json,'$.participants',
    json_array(json_object('ticker','BETA','role','customer')))`);
  await notify("res_0");
  assert.equal(inputs.length, 1);
  assert.deepEqual(batches, [{ runId: "res_0", tickers: ["BETA"] }]);
});

test("a new feed timestamp cannot revive a cached day-old article", async t => {
  const { db, enable, run, complete, notify, batches, status } = await fixture(t);
  await enable();
  await run();
  await complete("res_0");
  db.prepare("UPDATE research_news_results SET result_json=json_set(result_json,'$.publishedAt',?)")
    .run(at(now - 25 * HOUR));
  await notify("res_0");
  assert.deepEqual(batches, []);
  assert.equal((await status()).items.length, 0);
});

const storyItem = (slug: string, title: string, summary: string, time: number) =>
  article(slug, title, time).replace("New product approval confirmed", summary);
const dealName = "Alpha announces offshore wind project supply contract";
const negotiating = "Alpha is negotiating a long term equipment contract with the wind project developer.";
const signed = "Alpha signed the equipment contract today. The order totals $120 million.";
const rewrite = "Wind project developer negotiates equipment supply contract with Alpha";

test("different outlets in the same scan share a single launch and retain both private issuers and all aliases", async t => {
  const { db, mock, run, enable, inputs, complete, notify, batches, status } = await fixture(t);
  const checks: number[] = [];
  mock.compare = async pairs => { checks.push(pairs.length); return pairs.map(() => "same"); };
  mock.feed = symbol => feed(symbol === "ALPHA"
    ? storyItem("wire", dealName, negotiating, now - 5000)
    : storyItem("rewrite", rewrite, "The same developer and Alpha discuss their equipment supply contract.", now - 1000));
  await enable();
  await run();
  assert.deepEqual(checks, [1]);
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].publishedAt, at(now - 5000));
  assert.match((await status()).message, /合并 1 条/);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM portfolio_news_sources").get()?.n, 1);
  await complete("res_0");
  await notify("res_0");
  assert.deepEqual(batches[0].tickers, ["ALPHA","BETA"]);
  await run(now + HOUR / 3, true);
  assert.deepEqual(checks, [1]);
  assert.equal(inputs.length, 1);
  assert.equal(batches.length, 1);
});

test("a subsequent outlet reuses a finished investigation for an additional holding and does not reset the clock", async t => {
  const { mock, run, enable, inputs, complete, notify, batches, received } = await fixture(t);
  mock.compare = async pairs => pairs.map(() => "same");
  mock.feed = symbol => feed(symbol === "ALPHA" ? storyItem("wire", dealName, negotiating, now - 3000) : "");
  await enable();
  await run();
  await complete("res_0");
  await notify("res_0");
  mock.feed = symbol => feed(symbol === "BETA" ? storyItem("copy", rewrite, negotiating, now + 3000) : "");
  await run(now + HOUR / 4, true);
  assert.equal(inputs.length,1);
  assert.equal(batches.length,2);
  assert.deepEqual(batches[1], {runId:"res_0",tickers:["ALPHA","BETA"]});
  assert.equal(received[1].publishedAt, inputs[0].publishedAt);
  assert.equal(received[1].sourceUrl, inputs[0].url);
});

test("a new time on identical copy is not new; an actual same-URL and same-headline revision gets one incremental job", async t => {
  const { db, mock, run, enable, inputs, complete, notify, sent } = await fixture(t);
  let summary = negotiating;
  let published = now - 1000;
  mock.feed = symbol => feed(symbol === "ALPHA" ? storyItem("rolling", dealName, summary, published) : "");
  mock.compare = async pairs => pairs.map(() => "update");
  await enable();
  await run();
  await complete("res_0");
  await notify("res_0");
  published += 5000;
  await run(now + HOUR / 6, true);
  assert.equal(inputs.length, 1);
  summary = signed;
  await run(now + HOUR / 3, true);
  assert.equal(inputs.length, 2);
  assert.equal(inputs[1].url,inputs[0].url);
  assert.deepEqual(inputs[1].previous,{runId:"res_0"});
  assert.match(inputs[1].revision ?? "", /^[a-f0-9]{64}$/);
  await complete("res_1");
  await notify("res_1",now + HOUR / 3);
  await run(now + HOUR / 2, true);
  assert.equal(inputs.length,2);
  assert.equal(sent.length,2);
  assert.equal(db.prepare("SELECT count(distinct source_key) n FROM portfolio_news_sources").get()?.n,2);
});

test("two developments first seen together investigate only the latest facts and collect the other company's ticker", async t => {
  const { mock, run, enable, inputs, complete, notify, batches } = await fixture(t);
  mock.feed = symbol => feed(symbol === "ALPHA" ? storyItem("first",dealName,negotiating,now - 20000)
    : storyItem("other",dealName,signed,now - 2000));
  mock.compare = async pairs => pairs.map(() => "update");
  await enable();
  await run();
  assert.equal(inputs.length,1);
  assert.equal(inputs[0].summary, signed);
  await complete("res_0");
  await notify("res_0");
  assert.deepEqual(batches[0].tickers.toSorted(),["ALPHA","BETA"]);
});

test("an update waits for an in-flight baseline instead of launching a second full investigation", async t => {
  const { mock, run, enable, inputs, complete, notify } = await fixture(t);
  mock.feed = s => feed(s === "ALPHA" ? storyItem("one",dealName,negotiating,now - 20000) : "");
  await enable();
  await run();
  mock.feed = s => feed(s === "ALPHA" ? storyItem("next",dealName,signed,now - 2000) : "");
  mock.compare = async pairs => pairs.map(() => "update");
  await run(now + HOUR / 6, true);
  assert.equal(inputs.length,1);
  await complete("res_0");
  await notify("res_0",now + HOUR / 6);
  await run(now + HOUR / 3);
  assert.equal(inputs.length,2);
  assert.deepEqual(inputs[1].previous, {runId:"res_0"});
  assert.equal(inputs[1].revision,undefined);
});

test("an explicit historical recap never starts research; unknown, expired or future developments cannot reach UserAgent", async t => {
  for (const value of [null, "bogus", at(now - 24 * HOUR - 1), at(now + 1)]) {
    const { db, mock, run, enable, inputs, complete, notify, batches, status } = await fixture(t);
    mock.feed = symbol => feed(symbol === "ALPHA"
      ? storyItem("past","A look back at Alpha's 2021 acquisition", "A six-year retrospective.", now - 5000) + article("latest", dealName) : "");
    await enable();
    await run();
    assert.equal(inputs.length,1);
    assert.match((await status()).message,/跳过 1 条旧闻/);
    await complete("res_0");
    db.prepare("UPDATE research_news_results SET result_json=json_set(result_json,'$.developmentAt',?)").run(value);
    await notify("res_0");
    assert.equal(batches.length,0);
    assert.equal(db.prepare("SELECT count(*) n FROM portfolio_news_sources WHERE candidate_json IS NOT NULL").get()?.n,0);
  }
});

test("a recap cannot reserve the URL against a later announcement, or incur a second comparison", async t => {
  const { mock, run, enable, inputs } = await fixture(t);
  await enable();
  mock.feed = s => feed(s === "ALPHA" ? storyItem("rolling", "2020 year in review","Historic recap", now - 2000) : "");
  await run();
  assert.equal(inputs.length,0);
  mock.feed = s => feed(s === "ALPHA" ? storyItem("rolling", dealName,signed,now) : "");
  await run(now + HOUR/6,true);
  assert.equal(inputs.length,1);
  assert.equal(inputs[0].summary,signed);
  let calls = 0;
  mock.compare = async pairs => { calls++; return pairs.map(() => "stale"); };
  mock.feed = s => feed(s === "ALPHA" ? storyItem("rolling", dealName,"The agreement was announced several years ago.",now) : "");
  await run(now + HOUR/4,true);
  await run(now + HOUR/2,true);
  assert.equal(calls,1);
  assert.equal(inputs.length,1);
});

test("consecutive revisions of the same URL keep the completed baseline and latest content", async t => {
  const { mock, run, inputs, enable, complete, notify } = await fixture(t);
  mock.compare = async pairs => pairs.map(() => "update");
  const offer = (sum: number) => storyItem("live",dealName,"Alpha's announced order totals $" + sum + " million.",now-5000+sum);
  mock.feed = s => feed(s === "ALPHA" ? offer(100) : "");
  await enable();
  await run();
  await complete("res_0");
  await notify("res_0");
  mock.feed = s => feed(s === "ALPHA" ? offer(120) : offer(150));
  await run(now+HOUR/6,true);
  assert.equal(inputs.length,2);
  assert.match(inputs[1].summary,/150 million/);
  assert.ok(inputs[1].revision);
  assert.deepEqual(inputs[1].previous,{runId:"res_0"});
  await run(now+HOUR/3,true);
  assert.equal(inputs.length,2);
});

test("a delayed duplicate with another URL reuses a prior rewrite even without a model call", async t => {
  const { mock, run, inputs, enable } = await fixture(t);
  mock.feed = s => feed(s === "ALPHA" ? storyItem("original",dealName,negotiating,now-1000) : storyItem("copy",rewrite,negotiating,now));
  let calls = 0;
  mock.compare = async pairs => { calls++; return pairs.map(()=>"same"); };
  await enable();
  await run();
  assert.equal(calls,1);
  mock.feed = () => feed(storyItem("third",rewrite,negotiating,now+300));
  await run(now+HOUR/6,true);
  assert.equal(calls,1);
  assert.equal(inputs.length,1);
});

test("a new material update replaces a queued lead without spending a launch on the older edition", async t => {
  const { mock, run, inputs, enable, db } = await fixture(t);
  mock.compare = async pairs => pairs.map(()=>"update");
  mock.feed = s => feed(s === "ALPHA" ? storyItem("rolling",dealName,negotiating,now - 2000) : "");
  await enable();
  await run();
  db.exec("UPDATE portfolio_news_sources SET research_run_id=NULL,attempts=0; DELETE FROM research_runs");
  mock.feed = s => feed(s === "ALPHA" ? storyItem("rolling",dealName,signed,now) : "");
  await run(now+HOUR/4,true);
  assert.equal(inputs.length,2);
  assert.equal(inputs[1].summary,signed);
  assert.equal(inputs[1].previous,undefined);
  assert.equal(db.prepare("SELECT count(*) n FROM portfolio_news_sources").get()?.n,1);
});

test("the two differently titled chip bill stories are compared before a single public launch across issuers", async t => {
  const { mock, enable, run, inputs, batches, complete, notify } = await fixture(t);
  const first = "MP Materials Climbs 4% and USA Rare Earth Jumps 8% After Trump Says He’ll Let the China Chip Export Bill Become Law Without His Signature";
  const other = "Update: Shares of US Chipmakers Fall, Rare Earth Stocks Rise Premarket as Trump to Allow Export Controls Modernization Act to Become Law";
  mock.feed = ticker => feed(ticker === "ALPHA"
    ? storyItem("first",first,"Washington just tightened the screws on AI chip sales to China.", now-5000)
    : storyItem("second",other,"Updates with additional context on rare earth stocks.", now-4000));
  let calls = 0;
  mock.compare = async pairs => {
    calls++;
    assert.equal(inputs.length, 0);
    assert.equal(pairs.length, 1);
    assert.equal(pairs[0].current.title,other);
    return ["same"];
  };
  await enable();
  await run();
  assert.equal(calls,1);
  assert.equal(inputs.length,1);
  await complete("res_0");
  await notify("res_0");
  assert.deepEqual(batches[0].tickers.toSorted(),["ALPHA","BETA"]);
});

test("unknown close matches defer instead of charging for a second full investigation", async t => {
  const { mock, enable, run, inputs, status } = await fixture(t);
  mock.feed = ticker => feed(ticker === "ALPHA" ? storyItem("rolling",dealName,negotiating,now-2000) : "");
  await enable();
  await run();
  mock.feed = ticker => feed(ticker === "ALPHA" ? storyItem("rolling",dealName,
    "Alpha is negotiating a long term contract with an offshore wind equipment developer.",now-1000) : "");
  mock.compare = async () => { throw new Error("provider down"); };
  await run(now + HOUR/6,true);
  assert.equal(inputs.length,1);
  assert.match((await status()).message,/待下次采集/);
});

test("an old feed reprint with a fresh timestamp still hits the original event and cannot refresh its delivery window", async t => {
  const { mock, enable, inputs, run, complete, notify, batches, snapshot } = await fixture(t);
  await enable();
  mock.feed = s => feed(s === "ALPHA" ? storyItem("one",dealName,negotiating,now-4000) : "");
  await run();
  await complete("res_0");
  await notify("res_0");
  const later = now+25*HOUR;
  snapshot({},later);
  mock.feed = s => feed(s === "BETA" ? storyItem("later",rewrite,negotiating,later-1000) : "");
  mock.compare = async pairs => pairs.map(()=>"same");
  await run(later,true);
  assert.equal(inputs.length,1);
  assert.equal(batches.length,1);
});

test("an expired baseline cannot keep an article waiting behind the queue indefinitely", async t => {
  const { mock, enable, run, inputs, db, snapshot } = await fixture(t);
  await enable();
  mock.feed = s => feed(s === "ALPHA" ? article("old",dealName,now-24*HOUR+100) : "");
  await run();
  const later = now+1000;
  snapshot({},later);
  await run(later);
  assert.equal(inputs.length,1);
  assert.equal(db.prepare("SELECT count(*) n FROM portfolio_news_sources WHERE candidate_json IS NOT NULL").get()?.n,0);
});

test("noisy feeds have a bounded comparison budget; pausing invalidates subsequent batches and their writes", async t => {
  for (const pause of [true, false]) {
    const { mock, enable, run, db, inputs } = await fixture(t);
    const calls: number[] = [];
    mock.feed = symbol => feed(Array.from({ length: 28 }, (_, i) => {
      const n = (symbol === "BETA" ? 100 : 0) + i;
      return storyItem("report" + n, "Proposed engineering contract for Northern industrial site " + n,
        "The equipment supply contract for the Northern industrial site remains under discussion.", now - n);
    }).join(""));
    mock.compare = async pairs => {
      calls.push(pairs.length);
      if (pause) await enable(false);
      return pairs.map(() => "different");
    };
    await enable();
    await run();
    assert.deepEqual(calls, pause ? [16] : [16,16,16,16]);
    if (pause) {
      assert.equal(inputs.length,0);
      assert.equal(db.prepare("SELECT count(*) n FROM portfolio_news_sources").get()?.n,0);
    } else assert.equal(inputs.length,6);
  }
});

test("indexing historical text is not a newly merged outlet and adding a holding is not a new investigation", async t => {
  const { db, enable, run, mock, inputs, status, complete, notify } = await fixture(t);
  await enable();
  await run();
  await complete("res_0");
  await notify("res_0");
  db.exec("UPDATE portfolio_news_sources SET intake_json=NULL");
  db.prepare("UPDATE research_runs SET reference_inputs_json=?")
    .run(JSON.stringify([{kind:"text", label:"news", content:JSON.stringify(inputs[0])}]));
  await run(now+HOUR/6,true);
  assert.doesNotMatch((await status()).message, /已合并|本轮新增/);
  mock.feed = t => feed(t === "BETA" ? article("copy", "Product approved") : "");
  await run(now+HOUR/3,true);
  const message = (await status()).message;
  assert.match(message,/已合并 1 条/);
  assert.match(message,/1 条已有报道匹配到其他持仓/);
  assert.doesNotMatch(message,/本轮新增/);
  await run(now+HOUR/2,true);
  assert.doesNotMatch((await status()).message, /已合并|本轮新增|匹配到其他持仓/);
  assert.equal(inputs.length,1);
});
