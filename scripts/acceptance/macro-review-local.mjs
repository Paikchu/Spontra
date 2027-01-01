// node scripts/acceptance/macro-review-local.mjs
// All SQL is in memory. No Worker bindings, device tokens or personal data are loaded.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { compileFunction } from "node:vm";
import ts from "typescript";

const root = fileURLToPath(new URL("../../", import.meta.url));
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error("Network disabled in offline macro review"); };
after(() => { globalThis.fetch = originalFetch; });
const nativeRequire = createRequire(import.meta.url);
const source = (path) => readFileSync(resolve(root, path), "utf8");
const chat = "src/agents/user/chat/";
const portfolio = "src/agents/user/portfolio-risk/";
const owner = { userId: "local-owner", email: "owner@example.invalid", displayName: "Fixture", watchlist: [], hasPortfolioAccess: true };
const tickers = ["DEMOA", "DEMOB", "DEMOC", "DEMOD", "DEMOE", "MISSING"];
const now = new Date().toISOString();
const date = now.slice(0, 10);
const token = "ab".repeat(32);
const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const localKey = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");

// Load the actual agent and scheduled callback without booting the Workers or Pi runtimes.
// TypeScript is already a dev dependency. Compiled modules never touch disk.
const compiled = new Map();
function loadAgent(ctx) {
  class Agent {
    constructor(storage, env) {
      this.ctx = { storage };
      this.env = env;
      this.lifecycle = { use() {} };
    }
    async schedule(delay, method, cursor, options) {
      ctx.queue.push(structuredClone({ delay, method, cursor, options }));
    }
  }
  const modules = new Map([
    ["agents", { Agent, getAgentByName: async (_ns, name) => {
      assert.equal(name, await local(chat + "binding.ts").userAgentInstanceName(owner.userId));
      return ctx.agent;
    } }],
    ["agents/harness/pi", { PiHarness: class {} }],
    ["@earendil-works/pi-durable", { createRegistry: () => ({}) }],
    ["@earendil-works/chord/context", {}],
    ["@earendil-works/pi-ai/utils/estimate", {}],
    [resolve(root, "src/ai/config.ts"), {
      aiToolEnvironment: async (env) => env, effectiveProviderFor: () => "mock",
      modelFor: () => "local-test", reasoningFor: () => "off",
    }],
    [resolve(root, "src/ai/pi/model.ts"), { piModelIds: () => [] }],
    [resolve(root, "src/ai/providers/index.ts"), {}],
    [resolve(root, "src/ai/runs/usage.ts"), {}],
    [resolve(root, "src/operations.ts"), { callWorkerSecModel: (...args) => ctx.model(...args) }],
    [resolve(root, "src/foundation/brokerage/index.ts"), {}],
    [resolve(root, portfolio + "enrichment.ts"), {}],
  ]);
  function load(path) {
    if (modules.has(path)) return modules.get(path);
    if (path === "zod" || path === "unpdf" || path.startsWith("node:")) return nativeRequire(path);
    assert.ok(path.endsWith(".ts") && path.startsWith(resolve(root, "src") + "/"), "Unexpected module " + path);
    if (!compiled.has(path)) {
      const { outputText } = ts.transpileModule(source(path), {
        fileName: path, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
      });
      compiled.set(path, compileFunction(outputText, ["exports", "require", "fetch"], { filename: path }));
    }
    const exports = {};
    modules.set(path, exports);
    const localRequire = (name) => load(name.startsWith(".") ? resolve(dirname(path), name) : name);
    compiled.get(path)(exports, localRequire, (...args) => ctx.apns(...args));
    return exports;
  }
  const local = (name) => load(resolve(root, name));
  const { assertPortfolioOwnerAccess } = local(portfolio + "service.ts");
  modules.set(resolve(root, portfolio + "index.ts"), {
    ...local(portfolio + "reader.ts"), assertPortfolioOwnerAccess,
    async readPortfolioDashboard(_env, options) {
      ctx.brokerReads.push(options);
      return { dashboard: ctx.dashboard };
    },
  });
  return local;
}

function inMemoryStorage(sqlite) {
  return {
    sql: { exec(query, ...params) {
      const rows = sqlite.prepare(query).all(...params);
      return { toArray: () => rows };
    } },
    transactionSync(callback) {
      sqlite.exec("BEGIN");
      try {
        const output = callback();
        sqlite.exec("COMMIT");
        return output;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

function publicFixtures(db) {
  db.exec(source("migrations/0071_macro_telemetry.sql"));
  db.exec(source("migrations/0081_user_agent_subscribers.sql"));
  db.exec(source("migrations/0094_macro_push_devices.sql"));
  db.exec(source("migrations/0097_portfolio_news_push.sql"));
  db.exec(source("migrations/0100_user_companion_system.sql").match(/^ALTER TABLE macro_push_devices .+$/m)[0]);
  db.exec(source("migrations/0095_macro_owner_check.sql"));
  db.exec(`CREATE TABLE sec_filings(ticker, cik, accession_number, form, filing_date, report_date, document_url, accepted_at, items, created_at);
    CREATE TABLE sec_cache(cache_key PRIMARY KEY, payload, fetched_at);
    CREATE TABLE research_publications(publication_id, subject_key, version_number, ticker, skill_id, accession_number,
      data_as_of, published_at, title, summary, body_r2_key, content_sha256);
    CREATE TABLE research_current_publications(subject_key PRIMARY KEY, version_number);`);
  for (const [i, ticker] of tickers.slice(0, -1).entries()) {
    const cik = String(100 + i).padStart(10, "0");
    const accession = cik + "-24-000001";
    const url = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession.replaceAll("-", "")}/demo.htm`;
    db.prepare("INSERT INTO sec_filings VALUES (?, ?, ?, '10-Q', '2024-11-04', '2024-09-30', ?, ?, '', ?)")
      .run(ticker, cik, accession, url, "2024-11-04T13:00:00Z", "2024-11-04T14:00:00Z");
    db.prepare("INSERT INTO research_publications VALUES (?, ?, 1, ?, 'earnings', ?, '2024-11-04', '2024-11-05T00:00:00Z', '测试研报', ?, '', '')")
      .run("pub_" + ticker, ticker, ticker, accession, ticker + " 本期订单增长，融资成本也有所上升。");
    db.prepare("INSERT INTO research_current_publications VALUES (?, 1)").run(ticker);
  }
  return { prepare(query) {
    const stmt = db.prepare(query);
    const bind = (...params) => ({
      first: async () => stmt.get(...params) ?? null,
      all: async () => ({ results: stmt.all(...params) }),
      run: async () => ({ meta: stmt.run(...params) }),
    });
    return { bind, ...bind() };
  } };
}

async function setup(t, caller = owner) {
  const db = new DatabaseSync(":memory:");
  const shared = new DatabaseSync(":memory:");
  t.after(() => { db.close(); shared.close(); });
  const ctx = { queue: [], pushes: [], brokerReads: [], batches: [] };
  const local = loadAgent(ctx);
  const { UserAgent } = local(chat + "durable-agent.ts");
  const { updateMacroPushDevice } = local(chat + "macro-push.ts");
  const { normalizePersonalPortfolio } = local(portfolio + "engine.ts");
  ctx.dashboard = {
    configured: true, partialFailures: [], cache: { stale: false, lastSyncError: null },
    ...normalizePersonalPortfolio({
      baseCurrency: "USD", fxRatesToBase: { USD: 1 },
      fetched: { retrievedAt: now, connections: [], partialFailures: [], accounts: [{
        account: { id: "fictional", kind: "investment", connection_id: "offline" },
        balances: { cash_or_margin: "cash", net_value: { amount: 10000, currency: "USD" },
          data_freshness: { as_of: now }, cash: [{ currency: "USD", amount: 4000 }] },
        positionsAsOf: now, recentOrders: [],
        positions: tickers.map((symbol) => ({ instrument: { kind: "stock", symbol }, currency: "USD", units: 10, price: 100 })),
      }] },
    }),
  };
  const env = {
    DB: publicFixtures(shared), PORTFOLIO_OWNER_EMAIL: owner.email,
    APNS_TEAM_ID: "TESTTEAM01", APNS_SANDBOX_KEY_ID: "TESTSAND01", APNS_SANDBOX_PRIVATE_KEY: localKey,
  };
  await updateMacroPushDevice(env, env.DB, caller.userId, "PUT", {
    installationId: crypto.randomUUID(), deviceToken: token, environment: "sandbox",
  });
  const storage = inMemoryStorage(db);
  const restart = () => { ctx.agent = new UserAgent(storage, env); };
  restart();
  const count = (table) => db.prepare("SELECT COUNT(*) n FROM " + table).get().n;
  const visible = () => [count("user_thread_items"), count("user_briefings"), ctx.pushes.length];
  const targeted = (id, user = caller) => ctx.agent.readState(user, { threadItemId: id, afterSeq: 999, limit: 1 });
  await targeted("msg_initialize");
  ctx.model = async (_env, _fetch, stage, _system, input) => {
    ctx.batches.push({ stage, input, before: visible() });
    await ctx.duringModel?.();
    return { companies: input.companies.map((company) => ({
      ticker: company.ticker, evidence: company.earningsText,
      earnings: "融资成本上升可能压低利润。", valuation: "风险溢价走高会压低估值。",
      thesisVerdict: "削弱", thesis: "新增订单带来的收益可能被利息抵消。", watch: "核对后续订单和利息支出。",
    })) };
  };
  ctx.apns = async (url, request) => {
    ctx.pushes.push({ url, payload: JSON.parse(request.body), at: visible() });
    return new Response(null, { status: 200 });
  };
  const { evaluateMacroSignalMonitors, defaultMacroHarnessConfig, buildMacroValuationPack } = local("src/foundation/macro/index.ts");
  const harness = defaultMacroHarnessConfig();
  const rows = [{ seriesId: "macro_us_hy_oas", latestValue: 550 }, { seriesId: "macro_us_vix_proxy", latestValue: 35 }];
  const { signals } = evaluateMacroSignalMonitors({
    rows, byId: new Map(rows.map((row) => [row.seriesId, row])), pointsBySeriesId: new Map(), asOf: date, harness,
  });
  const { pack } = await buildMacroValuationPack({
    snapshotId: "fixture", asOf: date, ledgerHash: "local", regime: "neutral_transition", regimeConfidence: 0.6,
    rows, signals, harness, yieldCurveAnalysis: null,
  });
  const event = { kind: "macro_signal", eventKey: "local", snapshotId: pack.snapshotId, asOf: date,
    signal: signals[0], relatedSignals: signals.slice(1), valuationPack: pack };
  const trigger = () => ctx.agent.ingestProactiveEvent(caller, event);
  const run = (task = ctx.queue.shift()) => {
    assert.equal(task.method, "processMacroReview");
    assert.equal(task.options.idempotent, true);
    assert.deepEqual(Object.keys(task.cursor).sort(), ["id", "offset"]);
    return ctx.agent[task.method](task.cursor);
  };
  return Object.assign(ctx, { env, count, visible, targeted, trigger, restart, run, storage, local, event, shared });
}

test("only publishes and pushes after all companies have been reviewed, including after restart and retries", async (t) => {
  const c = await setup(t);
  c.local(chat + "investment-thesis.ts").handleThesisCommand(c.storage.sql, "记录投资逻辑 DEMOA 订单增长抵消成本", now);
  assert.equal((await c.trigger()).accepted, true);
  assert.equal((await c.trigger()).accepted, false);
  assert.deepEqual(c.visible(), [0, 0, 0]);
  assert.equal(c.queue.length, 1);
  assert.deepEqual(c.brokerReads, [{ refreshIfStale: true }]);
  const first = c.queue.shift();
  await Promise.all([c.run(first), c.run(first)]);
  assert.deepEqual(c.visible(), [0, 0, 0]);
  assert.equal(c.count("user_macro_reviews"), 1);
  assert.equal(c.queue[0].cursor.offset, 4);
  c.restart();
  await c.run(first);
  const second = c.queue.shift();
  await c.run(second);
  await c.run(second);
  assert.equal((await c.trigger()).accepted, false);
  assert.deepEqual(c.visible(), [1, 1, 1]);
  assert.equal(c.count("user_macro_reviews"), 0);
  assert.deepEqual(c.batches.map((b) => b.input.companies.length), [4, 1]);
  assert.equal(c.batches[0].input.companies[0].baseline.kind, "personal");
  for (const batch of c.batches) {
    assert.deepEqual(batch.before, [0, 0, 0]);
    assert.equal(batch.stage, "user-briefing-macro-companies");
    assert.equal(batch.input.macro.length, 2);
    assert.doesNotMatch(JSON.stringify(batch.input), /fictional|owner@example|10000/);
  }
  const { url, payload, at } = c.pushes[0];
  assert.equal(url, "https://api.sandbox.push.apple.com/3/device/" + token);
  assert.deepEqual(at, [1, 1, 0]);
  assert.doesNotMatch(JSON.stringify(payload), /DEMO|MISSING|订单|利润|owner@example/);
  const state = await c.targeted(payload.threadItemId);
  assert.equal(state.items.length, 1);
  assert.equal(state.items[0].itemId, payload.threadItemId);
  assert.equal(state.briefings[0].briefingId, payload.briefingId);
  assert.deepEqual(state.briefings[0].target, { kind: "thread_item", threadItemId: payload.threadItemId });
  assert.equal(state.items[0].cards.length, 2);
  const { companies } = state.items[0].cards[0].companyAnalysis;
  assert.deepEqual(companies.map((x) => x.ticker), tickers);
  assert.equal(companies.filter((x) => x.status === "analyzed").length, 5);
  assert.equal(companies.at(-1).status, "unavailable");
  assert.match(companies[0].thesis, /个人记录/);
  assert.match(companies[1].thesis, /未记录/);
  assert.equal((await c.targeted("msg_unknown")).items.length, 0);
});

test("a guest or a non-owner with a stale access flag receives only a public macro alert", async (t) => {
  for (const hasPortfolioAccess of [false, true]) {
    const c = await setup(t, { ...owner, userId: "guest", email: "guest@example.invalid", hasPortfolioAccess });
    await c.trigger();
    assert.deepEqual([c.brokerReads.length, c.batches.length, c.queue.length], [0, 0, 0]);
    assert.deepEqual(c.visible(), [1, 1, 1]);
    const state = await c.targeted(c.pushes[0].payload.threadItemId);
    assert.doesNotMatch(JSON.stringify(state), /DEMOA|订单增长抵消成本|fictional/);
    assert.equal(state.items[0].cards[0].affectedHoldings.length, 0);
  }
});

test("a personal threshold alone or overlapping the same system signal gets one reviewed notification", async (t) => {
  for (const fullSignal of [false, true]) {
    const c = await setup(t);
    await c.agent.upsertGuardrailRpc(owner, { kind: "macro_hy_oas_above", threshold: 400, enabled: true });
    const { snapshotId, asOf, valuationPack } = c.event;
    const event = fullSignal ? c.event : { kind: "macro_sync", eventKey: "sync", snapshotId, asOf, valuationPack };
    await c.agent.ingestProactiveEvent(owner, event);
    assert.deepEqual(c.visible(), [0, 0, 0]);
    await c.run();
    assert.deepEqual(c.visible(), [0, 0, 0]);
    await c.run();
    assert.equal((await c.agent.ingestProactiveEvent(owner, event)).accepted, false);
    assert.deepEqual(c.visible(), [1, 1, 1]);
    const state = await c.targeted(c.pushes[0].payload.threadItemId);
    assert.equal(state.briefings[0].category, "guardrail_breach");
    assert.equal(state.guardrails[0].lastState, "breached");
    const cards = state.items[0].cards;
    assert.equal(cards.filter((card) => card.category === "credit_stress").length, 1);
    assert.equal(cards[0].companyAnalysis.companies.length, tickers.length);
  }
});

test("revocation before or during the scheduled analysis discards the job without a message or push", async (t) => {
  for (const phase of ["before", "during"]) {
    const c = await setup(t);
    await c.trigger();
    if (phase === "before") c.env.PORTFOLIO_OWNER_EMAIL = "different@example.invalid";
    else c.duringModel = () => c.targeted("msg_revoked", { ...owner, hasPortfolioAccess: false });
    await c.run();
    assert.equal(c.batches.length, phase === "before" ? 0 : 1);
    assert.equal(c.count("user_macro_reviews"), 0);
    assert.equal(c.queue.length, 0);
    assert.deepEqual(c.visible(), [0, 0, 0]);
  }
});

async function ownerFixture(t) {
  const c = await setup(t);
  c.env.USER_AGENTS = {};
  const { runScheduledOwnerCheck } = c.local(chat + "macro-owner-test.ts");
  const db = c.shared;
  db.prepare("INSERT INTO user_agent_subscribers VALUES (?, ?, '', 1, ?)").run(owner.userId, owner.email, now);
  db.prepare("INSERT INTO macro_snapshots VALUES ('fixture', 'h', 'm', ?, 'neutral_transition', 0.5, ?, ?, '', NULL, NULL, NULL, ?)")
    .run(date, JSON.stringify(c.event.valuationPack), JSON.stringify({ signals: [c.event.signal, ...c.event.relatedSignals] }), now);
  const tick = () => runScheduledOwnerCheck(c.env);
  const read = () => {
    const row = db.prepare("SELECT action, status_json FROM macro_owner_check").get();
    assert.doesNotMatch(row.status_json, /DEMO|owner@|local-owner|msg_|brf_|fictional/);
    return { action: row.action, ...JSON.parse(row.status_json) };
  };
  const start = () => db.exec("INSERT OR IGNORE INTO macro_owner_check(id,action) VALUES(1,'start')");
  return Object.assign(c, { db, tick, read, start });
}

test("one owner-only trial survives duplicate cron and can send a previously skipped push exactly once", async (t) => {
  const c = await ownerFixture(t);
  c.db.exec("DELETE FROM macro_push_devices");
  await c.tick();
  assert.equal(c.brokerReads.length, 0);
  c.start();
  await Promise.all([c.tick(), c.tick()]);
  assert.equal(c.queue.length, 1);
  assert.equal(c.read().phase, "reviewing");
  assert.equal(c.read().positions, tickers.length);
  assert.equal(c.count("user_event_cooldowns"), 0);
  await c.run();
  assert.equal(c.read().reviewed, 4);
  assert.deepEqual(c.visible(), [0, 0, 0]);
  c.restart();
  await c.run();
  assert.deepEqual(c.visible(), [1, 1, 0]);
  const result = c.read();
  assert.equal(result.phase, "completed");
  assert.equal(result.action, "done");
  assert.equal(result.companies, tickers.length);
  assert.equal(result.analyzed, 5);
  assert.equal(result.failed, 1);
  assert.equal(result.apns.skipped, 1);
  assert.equal(result.pushState, "waiting");
  c.start();
  await c.tick();
  const { updateMacroPushDevice } = c.local(chat + "macro-push.ts");
  for (const [id, byte] of [["guest", "ff"], [owner.userId, "ac"], [owner.userId, "ad"]]) {
    await updateMacroPushDevice(c.env, c.env.DB, id, "PUT", {
      installationId: crypto.randomUUID(), deviceToken: byte.repeat(32), environment: "sandbox",
    });
  }
  c.db.exec("UPDATE macro_owner_check SET action='push'");
  await Promise.all([c.tick(), c.tick()]);
  assert.deepEqual(c.visible(), [1, 1, 1]);
  assert.match(c.pushes[0].url, /\/device\/a[cd]/);
  assert.match(c.pushes[0].payload.aps.alert.title, /测试/);
  const state = await c.targeted(c.pushes[0].payload.threadItemId);
  assert.match(state.briefings[0].title, /测试/);
  assert.equal(c.read().apns.accepted, 1);
  assert.equal(c.read().openedAt, null);
  await c.agent.updateBriefing(state.briefings[0].briefingId, { read: true });
  assert.ok(c.read().openedAt);
  for (const action of ["start", "push"]) {
    c.db.prepare("UPDATE macro_owner_check SET action=?").run(action);
    await c.tick();
  }
  assert.deepEqual(c.visible(), [1, 1, 1]);
  assert.equal(c.batches.length, 2);
  assert.equal(c.count("user_event_cooldowns"), 0);
});

test("the privileged owner check rejects ambiguous subscriber identity and revoked access", async (t) => {
  const c = await ownerFixture(t);
  c.db.prepare("INSERT INTO user_agent_subscribers VALUES ('other', ?, '', 0, ?)").run(owner.email.toUpperCase(), now);
  c.start();
  await c.tick();
  assert.equal(c.read().phase, "owner_unavailable");
  assert.equal(c.brokerReads.length, 0);
  c.db.exec("DELETE FROM user_agent_subscribers WHERE user_sub='other'; UPDATE macro_owner_check SET action='start'");
  await c.tick();
  c.db.exec("UPDATE user_agent_subscribers SET has_portfolio_access=0");
  await c.run();
  assert.equal(c.batches.length, 0);
  assert.deepEqual(c.visible(), [0, 0, 0]);
});

async function splitBrokerFixture(t) {
  const c = await ownerFixture(t);
  const staleAt = new Date(Date.now() - 8 * 86_400_000).toISOString();
  const { normalizePersonalPortfolio } = c.local(portfolio + "engine.ts");
  const account = (id, positionsAsOf, symbols, kind, net) => ({
    account: { id, kind: "investment", connection_id: id },
    balances: { net_value: { amount: net, currency: "USD" }, cash: [{ currency: "USD", amount: 500 }],
      data_freshness: { as_of: positionsAsOf } },
    positionsAsOf, recentOrders: [],
    positions: symbols.map((symbol) => ({ instrument: { kind, symbol }, currency: "USD", units: 10, price: 100 })),
  });
  const partialFailures = [{ scope: "orders", accountId: "old", message: "fixture" }];
  const normalized = normalizePersonalPortfolio({
    baseCurrency: "USD", fxRatesToBase: { USD: 1 },
    fetched: { retrievedAt: now, partialFailures,
      connections: [
        { id: "old", brokerage: { display_name: "Interactive Brokers" }, disabled: true },
        { id: "other", brokerage: { display_name: "Charles Schwab" }, disabled: false },
      ],
      accounts: [
        account("old", staleAt, ["OLD"], "stock", 1500),
        account("other", now, ["FUNDA", "FUNDB"], "etf", 2500),
      ] },
  });
  c.dashboard = { ...c.dashboard, ...normalized, partialFailures };
  const replacement = {
    asOf: now, netEquity: 7500, cash: 2400,
    positions: [
      ...tickers.slice(0, 5).map((ticker) => ({ ticker, assetType: "equity", quantity: 10, price: 100, value: 1000 })),
      { ticker: "DEMOA", assetType: "option", optionType: "put", quantity: -1, price: 2, value: -200, multiplier: 100, strike: 85 },
      { ticker: "MISSING", assetType: "option", optionType: "call", quantity: 1, price: 3, value: 300, strike: 60 },
    ],
  };
  const queue = (data) => c.db.prepare("INSERT INTO macro_owner_check (id, action, input_json) VALUES (1, 'start', ?)")
    .run(JSON.stringify(data));
  const cleared = () => Boolean(c.db.prepare("SELECT input_json IS NULL AS cleared FROM macro_owner_check").get().cleared);
  return Object.assign(c, { replacement, staleAt, submit: queue, cleared });
}

test("the owner trial replaces only stale IBKR, keeps both Schwab funds and clears input before analysis", async (t) => {
  const c = await splitBrokerFixture(t);
  const original = structuredClone(c.dashboard);
  c.submit(c.replacement);
  await Promise.all([c.tick(), c.tick()]);
  assert.ok(c.cleared());
  assert.equal(c.queue.length, 1);
  assert.equal(c.read().positions, 9);
  assert.equal(c.read().companies, 6);
  assert.equal(c.batches.length, 0);
  assert.deepEqual(c.dashboard, original);
  await c.run();
  c.restart();
  await c.tick();
  await c.run();
  assert.equal(c.read().analyzed, 5);
  assert.deepEqual(c.visible(), [1, 1, 1]);
  const state = await c.targeted(c.pushes[0].payload.threadItemId);
  const card = state.items[0].cards[0];
  assert.match(card.portfolioImpact, /IBKR.*截至.*Schwab.*截至/);
  assert.match(card.portfolioImpact, /现金占比 29%/);
  assert.doesNotMatch(card.portfolioImpact, /保证金占用约/);
  assert.match(card.portfolioImpact, /行权价近似/);
  assert.equal(card.companyAnalysis.companies.find((item) => item.ticker === "DEMOA").weightPct, 8);
  assert.doesNotMatch(JSON.stringify(card.companyAnalysis), /OLD|FUNDA|FUNDB/);
  assert.doesNotMatch(JSON.stringify(c.batches), /netEquity|accountId|multiplier|strike|IBKR|Schwab/);
  c.restart();
  c.db.exec("UPDATE macro_owner_check SET action='start'");
  await c.tick();
  assert.deepEqual(c.visible(), [1, 1, 1]);
  assert.equal(c.batches.length, 2);
  assert.deepEqual(c.dashboard, original);
});

test("invalid, outdated or mis-scoped temporary input cannot override holdings or expose raw input in status", async (t) => {
  for (const reason of ["invalid_input", "invalid_input_time", "account_mismatch", "schwab_unavailable"]) {
    const c = await splitBrokerFixture(t);
    if (reason === "invalid_input") c.replacement.positions[0].value = -100;
    if (reason === "invalid_input_time") c.replacement.asOf = c.staleAt;
    if (reason === "account_mismatch") {
      c.dashboard.accounts[0].isStale = false;
      c.dashboard.connections[0].disabled = false;
    }
    if (reason === "schwab_unavailable") c.dashboard.accounts[1].isStale = true;
    c.submit(c.replacement);
    await c.tick();
    assert.ok(c.cleared());
    assert.equal(c.read().phase, reason);
    assert.equal(c.queue.length, 0);
    assert.equal(c.batches.length, 0);
    assert.deepEqual(c.visible(), [0, 0, 0]);
  }
});

async function failedOwner(t) {
  const c = await splitBrokerFixture(t);
  const model = c.model;
  c.model = async (...args) => { await model(...args); throw new Error("fixture"); };
  c.submit(c.replacement);
  await c.tick();
  await c.run();
  await c.run();
  assert.deepEqual(c.visible(), [1, 1, 0]);
  assert.equal(c.read().pushState, "review_failed");
  assert.deepEqual(c.read().failureCounts, { model: 5, missingReport: 1, validation: 0, other: 0 });
  const retry = () => c.db.prepare("UPDATE macro_owner_check SET action='start',input_json=?").run(JSON.stringify(c.replacement));
  return Object.assign(c, { retry, goodModel: model });
}

test("owner recovery updates one cached item with a new sequence, even across duplicate schedules", async (t) => {
  const c = await failedOwner(t);
  const prior = (await c.targeted("msg_unknown")).briefings[0];
  const old = await c.targeted(prior.threadItemId);
  c.model = c.goodModel;
  c.db.exec("UPDATE macro_owner_check SET action='push'");
  await c.tick();
  assert.deepEqual(c.visible(), [1, 1, 0]);
  c.retry();
  await Promise.all([c.tick(), c.tick()]);
  assert.equal(c.read().reviewed, 0);
  assert.equal(c.read().recovery, true);
  assert.ok(c.cleared());
  assert.equal(c.queue.length, 1);
  await c.run();
  assert.equal(c.read().reviewed, 4);
  assert.equal(c.read().phase, "reviewing");
  c.restart();
  const last = c.queue.shift();
  await Promise.all([c.run(last), c.run(last)]);
  assert.deepEqual(c.visible(), [1, 1, 1]);
  assert.equal(c.pushes[0].payload.threadItemId, prior.threadItemId);
  assert.equal(c.pushes[0].payload.briefingId, prior.briefingId);
  assert.equal(c.read().analyzed, 5);
  assert.equal(c.read().apns.accepted, 1);
  assert.equal(c.count("user_event_cooldowns"), 0);
  c.db.exec("DELETE FROM macro_snapshots");
  const page = await c.agent.readState(owner, { afterSeq: old.lastSeq });
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].itemId, prior.threadItemId);
  assert.ok(page.items[0].seq > old.lastSeq);
  assert.equal(page.items[0].cards[0].companyAnalysis.companies[0].status, "analyzed");
  assert.equal(page.briefings[0].briefingId, prior.briefingId);
  assert.notEqual(page.briefings[0].summary, prior.summary);
});

test("zero verified results never push, and the one recovery cannot be repeated", async (t) => {
  const c = await failedOwner(t);
  c.model = async (...args) => {
    const result = await c.goodModel(...args);
    for (const row of result.companies) row.evidence = "并不存在的财报告摘录";
    return result;
  };
  c.retry();
  await c.tick();
  await c.run();
  await c.run();
  assert.equal(c.read().failureCounts.validation, 5);
  assert.equal(c.read().pushState, "review_failed");
  c.restart();
  c.retry();
  await c.tick();
  assert.ok(c.cleared());
  assert.equal(c.queue.length, 0);
  assert.equal(c.batches.length, 4);
  assert.deepEqual(c.visible(), [1, 1, 0]);
});

test("recovery requires both an operator command and proof of a skipped delivery", async (t) => {
  const c = await failedOwner(t);
  c.retry();
  c.db.exec("UPDATE macro_owner_check SET status_json=json_set(status_json,'$.pushState','waiting')");
  await c.tick();
  assert.equal(c.queue.length, 0);
  c.storage.sql.exec("UPDATE user_macro_owner_test SET result=?", JSON.stringify({ failed: 1, accepted: 0, skipped: 0, removed: 0 }));
  c.retry();
  await c.tick();
  assert.equal(c.queue.length, 0);
  assert.deepEqual(c.visible(), [1, 1, 0]);
});

test("only the explicitly armed production build can reopen the original owner analysis once", async (t) => {
  const c = await ownerFixture(t);
  c.start();
  await c.tick();
  await c.run();
  await c.run();
  const first = c.pushes[0].payload;
  const verify = (build) => c.agent.macroOwnerTest({ verifyOpenOnBuild: build });
  await verify("100");
  assert.equal(c.pushes.length, 1);
  c.db.exec(`UPDATE macro_owner_check SET status_json=json_set(status_json,'$.openCheck',json('{"state":"armed","build":"100"}'))`);
  await verify("100"); // still a sandbox device
  c.env.APNS_KEY_ID = "TESTPROD01";
  c.env.APNS_PRIVATE_KEY = localKey;
  c.db.exec("UPDATE macro_push_devices SET environment='production'");
  await verify("99");
  assert.equal(c.pushes.length, 1);
  const batches = c.batches.length;
  await Promise.all([verify("100"), verify("100")]);
  c.restart();
  await verify("100");
  assert.deepEqual(c.visible(), [1, 1, 2]);
  assert.equal(c.read().openCheck.state, "sent");
  assert.equal(c.pushes[1].payload.threadItemId, first.threadItemId);
  assert.equal(c.pushes[1].payload.briefingId, first.briefingId);
  assert.equal(c.batches.length, batches);
});
