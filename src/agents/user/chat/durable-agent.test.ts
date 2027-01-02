import assert from "node:assert/strict";
import * as modules from "node:module";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { after, test, type TestContext } from "node:test";
import { parseUserChatMessage } from "./guard.ts";
import { sha256 } from "../../../lib/sha256.ts";
import { ensureInquiryLinks, steeringTargets } from "./inquiry.ts";
import { registerUserAgentSubscriber } from "./events.ts";
import type { UserAgentCallerContext } from "./durable-agent.ts";

// Node cannot load cloudflare:workers. Isolate the platform adapters in this
// test process while keeping the real UserAgent, SQL, guard and SSE paths.
const fakes: Record<string, string> = {
  "agents": "export class Agent { constructor(ctx, env) { this.ctx = ctx; this.env = env; this.lifecycle = { use() {} } } }",
  "agents/harness/pi": "export class PiHarness {}; export const ROOT_SESSION = 'root'",
  "../portfolio-risk/index.ts": "export const readPortfolioDashboard = async env => ({ dashboard: env.dashboard })",
};
const resolve: modules.ResolveHookSync = function resolve(id, context, next) {
  if (context.parentURL?.endsWith("/durable-agent.ts") && Object.hasOwn(fakes, id)) {
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(fakes[id]!) };
  }
  return next(id, context);
};
if (modules.registerHooks) {
  const hooks = modules.registerHooks({ resolve });
  after(() => hooks.deregister());
} else {
  // Node 22.13–22.14 predates registerHooks.
  modules.register("data:text/javascript," + encodeURIComponent(`const fakes=${JSON.stringify(fakes)};export ${resolve}`));
}

const caller: UserAgentCallerContext = {
  userId: "test", email: "test@example.com", displayName: "Test", watchlist: [], hasPortfolioAccess: false,
};
const attachment = { kind: "macro_monitor", label: "宏观监控" };

async function fixture(t: TestContext, dashboard?: unknown) {
  const { UserAgent } = await import("./durable-agent.ts");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const sql = {
    exec(query: string, ...params: SQLInputValue[]) {
      const rows = db.prepare(query).all(...params);
      return { toArray: () => rows };
    },
  };
  const ctx = { storage: { sql, transactionSync<T>(callback: () => T): T {
    db.exec("BEGIN");
    try {
      const result = callback();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } }, waitUntil() {} };
  const agent = new UserAgent(ctx as unknown as DurableObjectState, { dashboard, OPENROUTER_API_KEY: "test-only" } as unknown as Env);
  const aborted: string[] = [];
  const submitted: string[] = [];
  const session = {
    async submit(_prompt: string, options: { operationId: string }) { submitted.push(options.operationId); },
    async abort(id: string) { aborted.push(id); return true; },
    async wait(id: string, signal: AbortSignal) { signal.throwIfAborted(); return { status: "done", text: "reply " + id }; },
    async watch() { return { start() {}, async stop() {} }; },
  };
  Object.assign(agent, {
    piHarness: { session: () => session },
    configureRootModel: async () => ({ providerId: "offline", model: "stub", effort: "off" }),
    buildTurnContextPrefix: async () => "",
  });
  const send = (clientMessageId: string, payload: object = { attachments: [attachment] }) =>
    agent.onRequest(new Request("https://agent.local/messages", {
      method: "POST",
      body: JSON.stringify({ caller, clientMessageId, ...payload }),
    }));
  return { agent, db, send, session, aborted, submitted };
}

test("existing private inquiries survive the idempotent text preference migration", async t => {
  const { agent, db } = await fixture(t);
  db.exec("CREATE TABLE user_inquiries(id TEXT PRIMARY KEY, topic TEXT NOT NULL, requested_at INTEGER NOT NULL)");
  db.exec("INSERT INTO user_inquiries VALUES('pr_legacy','测试',42)");
  const sql = agent["db"]();
  ensureInquiryLinks(sql);
  const row = db.prepare("SELECT * FROM user_inquiries").get();
  assert.deepEqual({ ...row }, { id: "pr_legacy", topic: "测试", requested_at: 42, text_only: 0 });
});

test("idle polls skip metadata writes without delaying permission changes or subscriber heartbeats", async (t) => {
  const { agent, db } = await fixture(t);
  await agent.readState(caller);
  const changes = () => db.prepare("SELECT total_changes() AS n").get()?.n;
  const first = changes();
  await agent.readState(caller, { afterSeq: 1 });
  assert.equal(changes(), first);
  await agent.readState({ ...caller, watchlist: ["ALPHA"] }, { afterSeq: 1 });
  assert.notEqual(changes(), first);

  db.exec("CREATE TABLE user_agent_subscribers (user_sub TEXT PRIMARY KEY, email TEXT, display_name TEXT, has_portfolio_access INTEGER, last_seen_at TEXT)");
  const d1 = {
    prepare(query: string) {
      return { bind: (...params: SQLInputValue[]) => ({ run: async () => db.prepare(query).run(...params) }) };
    },
  } as unknown as D1Database;
  const seen = () => db.prepare("SELECT last_seen_at FROM user_agent_subscribers").get()?.last_seen_at;
  const poll = (seconds: number, access = false, incremental = true) =>
    registerUserAgentSubscriber(d1, { ...caller, hasPortfolioAccess: access }, new Date(seconds * 1000).toISOString(), incremental);
  await poll(0);
  assert.equal(seen(), new Date(0).toISOString());
  const before = changes();
  await poll(25);
  await poll(50);
  assert.equal(changes(), before);
  await poll(75);
  assert.equal(seen(), new Date(75_000).toISOString());
  await poll(76, true);
  assert.equal(db.prepare("SELECT has_portfolio_access FROM user_agent_subscribers").get()?.has_portfolio_access, 1);
  await poll(77, true, false);
  await poll(1, false);
  assert.equal(seen(), new Date(77_000).toISOString());
});

test("beforeSeq returns the previous window in ascending order, including the first message", async (t) => {
  const { agent, db } = await fixture(t);
  await agent.readState(caller);
  db.exec(`WITH RECURSIVE seq(n) AS (SELECT 2 UNION ALL SELECT n+1 FROM seq WHERE n < 101)
    INSERT INTO user_thread_items SELECT n, 'm'||n, NULL, 'assistant', 'chat', 'completed',
    '[]', '[]', '[]', '[]', '2026-12-20', NULL FROM seq;
    UPDATE user_thread_meta SET last_seq = 101`);
  const latest = await agent.readState(caller, { limit: 100 });
  assert.equal(latest.items[0]?.seq, 2);
  const first = await agent.readState(caller, { beforeSeq: latest.items[0]!.seq, limit: 100 });
  assert.deepEqual(first.items.map((item) => item.seq), [1]);
  assert.equal(first.lastSeq, 101);
  assert.deepEqual((await agent.readState(caller, { beforeSeq: 1 })).items, []);
  assert.deepEqual((await agent.readState(caller, { beforeSeq: 5, limit: 2 })).items.map((item) => item.seq), [3, 4]);
  assert.deepEqual((await agent.readState(caller, { afterSeq: 4, limit: 2 })).items.map((item) => item.seq), [5, 6]);
  await assert.rejects(agent.readState(caller, { afterSeq: 1, beforeSeq: 3 }), RangeError);
  await assert.rejects(agent.readState(caller, { beforeSeq: 1.5 }), RangeError);
});

test("the first reachable unread follows conversation order beyond the recent briefing window", async (t) => {
  const { agent, db } = await fixture(t);
  const welcome = (await agent.readState(caller)).items[0]!;
  const message = db.prepare(`INSERT INTO user_thread_items VALUES (?, ?, NULL, 'assistant', 'proactive_event',
    'completed', ?, ?, '[]', '[]', '2026-12-26', NULL)`);
  const briefing = db.prepare(`INSERT INTO user_briefings VALUES (?, ?, 'market', 'info', 'notice', '', NULL,
    ?, ?, NULL, NULL, ?)`);
  for (let n = 1; n <= 40; n++) {
    const id = n === 1 ? welcome.itemId : "m" + n;
    if (n > 1) message.run(n, id, '[{"text":"notice"}]', "[]");
    // The second reachable message has an earlier briefing timestamp and a legacy target-only link.
    const time = n === 9 ? 7 : n;
    briefing.run("b" + n, n === 5 ? "broker-disabled:c" : "event" + n,
      JSON.stringify({ kind: "thread_item", threadItemId: id }), n === 9 ? null : id, new Date(time * 1000).toISOString());
  }
  db.exec(`UPDATE user_thread_meta SET last_seq = 40;
    UPDATE user_briefings SET read_at = 'read' WHERE briefing_id IN ('b2', 'b10');
    UPDATE user_briefings SET dismissed_at = 'dismissed' WHERE briefing_id = 'b3';
    DELETE FROM user_thread_items WHERE seq IN (4, 37);
    UPDATE user_thread_items SET bubbles_json = '[{"text":"  \\n "}]' WHERE seq = 6;
    UPDATE user_thread_items SET bubbles_json = '[]' WHERE seq = 9;
    UPDATE user_thread_items SET cards_json = '[{"kind":"brokerage_status","status":"disconnected"}]' WHERE seq = 7;
    UPDATE user_thread_items SET cards_json = '[{"kind":"report_link"}]' WHERE seq = 9`);

  const state = await agent.readState(caller, { limit: 2 });
  assert.deepEqual(state.items.map(item => item.seq), [39, 40]);
  assert.equal(state.lastSeq, 40);
  assert.equal(state.unreadBriefingsCount, 31);
  const recent = Array.from({ length: 30 }, (_, index) => "b" + (40 - index));
  assert.deepEqual(state.briefings.map(b => b.briefingId), [...recent, "b8"]);
  assert.equal(state.briefings.at(-1)?.threadSeq, 8);
  const expired = state.briefings.find(b => b.briefingId === "b37")!;
  assert.equal(expired.threadItemUnavailable, true);
  assert.equal(expired.threadSeq, undefined);
  assert.deepEqual(expired.target, { kind: "thread_item", threadItemId: "m37" });

  const next = await agent.updateBriefing("b8", { read: true });
  assert.deepEqual(next.briefings.map(b => b.briefingId), [...recent, "b9"]);
  assert.equal(next.briefings.at(-1)?.threadSeq, 9);
  const inside = await agent.updateBriefing("b9", { read: true });
  assert.deepEqual(inside.briefings.map(b => b.briefingId), recent);
  assert.equal(inside.unreadBriefingsCount, 30);
  assert.equal(inside.briefings.at(-1)?.threadSeq, 11);
  const cleared = await agent.markAllBriefingsRead();
  assert.equal(cleared.unreadBriefingsCount, 0);
  assert.deepEqual(cleared.briefings.map(b => b.briefingId), recent);
});

test("the initial diagnosis links real risk content, never the greeting", async (t) => {
  const dashboard = { diagnosis: { diagnosisId: "d", riskRating: "high", headline: "集中度偏高", summary: "请检查单一持仓。" } };
  const { agent, db } = await fixture(t, dashboard);
  const owner = { ...caller, hasPortfolioAccess: true };
  const state = await agent.readState(owner);
  const [welcome, notice] = state.items;
  const [briefing] = state.briefings;
  assert.equal(state.items.length, 2);
  assert.equal(briefing!.threadItemId, notice!.itemId);
  assert.ok(notice!.bubbles[0]!.text.includes(briefing!.title));
  assert.ok(notice!.bubbles[0]!.text.includes(briefing!.summary));
  assert.equal((await agent.readState(owner)).items.length, 2);

  db.prepare("UPDATE user_briefings SET thread_item_id = ?, target_json = ?").run(
    welcome!.itemId, JSON.stringify({ kind: "thread_item", threadItemId: welcome!.itemId }),
  );
  const legacy = await agent.readState(owner);
  assert.equal(legacy.briefings[0]!.threadItemId, null);
  assert.deepEqual(legacy.briefings[0]!.target, { kind: "portfolio" });
  assert.equal(legacy.unreadBriefingsCount, 1);
});

test("a disabled broker stays silent on first use, subsequent syncs and reconnection", async (t) => {
  const connection = { connectionId: "c", brokerageName: "Test Broker", disabled: true };
  const owner = { ...caller, hasPortfolioAccess: true };
  const { agent, db, submitted } = await fixture(t, { connections: [connection], snapshot: null });
  const initial = await agent.readState(owner);
  assert.equal(initial.items.length, 1);
  assert.deepEqual(initial.briefings, []);
  for (const [index, disabled] of [true, true, false, true].entries()) {
    connection.disabled = disabled;
    const delivery = await agent.ingestProactiveEvent(owner, {
      kind: "portfolio_sync", eventKey: "sync-" + index, payloadHash: "snapshot-" + index, syncedAt: new Date().toISOString(),
    });
    assert.equal(delivery.accepted, false);
  }
  assert.deepEqual(submitted, []);
  const latest = await agent.readState(owner);
  assert.deepEqual(latest.items, initial.items);
  assert.equal(latest.unreadBriefingsCount, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_briefings").get()!.n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_event_cooldowns WHERE event_key LIKE 'broker-disabled:%'").get()!.n, 0);
});

test("legacy disconnect notices stay out of pages, unread counts and context without erasing requested cards", async (t) => {
  const { agent, db, send } = await fixture(t);
  const welcome = (await agent.readState(caller)).items[0]!;
  const card = JSON.stringify([{ kind: "brokerage_status", status: "disconnected" }]);
  const item = db.prepare(`INSERT INTO user_thread_items VALUES (?, ?, NULL, 'assistant', ?, 'completed', ?, ?, '[]', '[]', '2026-12-26', NULL)`);
  const brief = db.prepare(`INSERT INTO user_briefings VALUES (?, ?, 'portfolio_risk', 'high', 'notice', '', NULL, '{}', ?, NULL, NULL, '2026-12-26')`);
  brief.run("legacy", "initial-broker-disabled:old", welcome.itemId);
  item.run(2, "initial", "proactive_event", '[{"text":"hidden-initial"}]', "[]");
  brief.run("initial", "initial-broker-disabled:c", "initial");
  item.run(3, "requested", "chat", '[{"text":"requested"}]', card);
  item.run(4, "disabled", "proactive_event", '[{"text":"hidden-sync"}]', card);
  brief.run("disabled", "broker-disabled:c:2026-12-26T12", "disabled");
  item.run(5, "risk", "proactive_event", '[{"text":"risk"}]', "[]");
  brief.run("risk", "guardrail:r", "risk");
  db.exec("UPDATE user_thread_meta SET last_seq = 5");
  const latest = await agent.readState(caller, { limit: 2 });
  assert.deepEqual(latest.items.map(i => i.itemId), ["requested", "risk"]);
  assert.equal(latest.lastSeq, 5);
  assert.equal(latest.unreadBriefingsCount, 1);
  assert.deepEqual(latest.briefings.map(b => b.briefingId), ["risk"]);
  assert.deepEqual((await agent.readState(caller, { beforeSeq: 3 })).items, [welcome]);
  assert.deepEqual((await agent.readState(caller, { afterSeq: 1, limit: 2 })).items, latest.items);
  assert.deepEqual((await agent.readState(caller, { threadItemId: "disabled" })).items, []);
  assert.equal((await send("hidden", { replyToItemId: "disabled", text: "为什么？" })).status, 400);
  assert.doesNotMatch(agent["recentGuardContext"]().join(" "), /hidden/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_thread_items").get()!.n, 5);
});

test("oversized submissions are rejected before writing or acknowledging anything", async (t) => {
  const { send, submitted, agent } = await fixture(t);
  const text = "😀".repeat(3_000);
  const attachments = Array.from({ length: 6 }, () => attachment);
  assert.deepEqual(parseUserChatMessage({ text, attachments }), { text, attachments });
  for (const body of [{ text: text + "!" }, { attachments: [...attachments, attachment] }]) {
    assert.ok("error" in parseUserChatMessage(body));
    assert.equal((await send("oversize", body)).status, 400);
  }
  assert.deepEqual(submitted, []);
  assert.equal((await agent.readState(caller)).items.length, 1);
});

test("a queued retry is coalesced and a late stop cannot abort the next turn", { timeout: 5_000 }, async (t) => {
  const { agent, send, session, aborted, submitted } = await fixture(t);
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const began = Promise.withResolvers<void>();
  session.wait = async (id) => {
    if (id === "a") await first.promise;
    if (id === "b") { began.resolve(); await second.promise; }
    return { status: "done", text: id };
  };
  const a = (await send("a")).text();
  const b = (await send("b")).text();
  const retry = send("b").then((r) => r.text());
  const c = (await send("c")).text();
  assert.equal((await agent.abortTurn("c")).aborted, true);
  first.resolve();
  await began.promise;
  assert.equal((await agent.abortTurn("a")).aborted, false);
  assert.deepEqual(aborted, []);
  second.resolve();
  assert.match(await a, /event: done/);
  assert.match(await b, /event: done/);
  assert.match(await retry, /event: done/);
  assert.match(await c, /event: error/);
  assert.deepEqual(submitted, ["a", "b"]);
  const state = await agent.readState(caller);
  assert.equal(state.items.filter((item) => item.clientMessageId === "b").length, 2);
  assert.equal(state.items.filter((item) => item.role === "assistant" && item.clientMessageId === "c").length, 0);
});

test("stopping the current reply lets the next user message finish without stale output", { timeout: 5_000 }, async (t) => {
  const { agent, send, session, aborted, submitted } = await fixture(t);
  const began = Promise.withResolvers<void>();
  session.wait = async (id, signal) => {
    if (id === "a") {
      began.resolve();
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    }
    return { status: "done", text: "reply " + id };
  };
  const first = (await send("a")).text();
  await began.promise;
  const second = (await send("b")).text();
  assert.equal((await agent.abortTurn("a")).aborted, true);
  assert.match(await first, /event: error/);
  assert.match(await second, /event: done/);
  assert.deepEqual(aborted, ["a"]);
  assert.deepEqual(submitted, ["a", "b"]);
  const state = await agent.readState(caller);
  assert.equal(state.items.some((row) => row.role === "assistant" && row.clientMessageId === "a"), false);
  assert.equal(state.items.filter((row) => row.clientMessageId === "b").length, 2);
});

test("a proactive risk turn waits for the same Pi session without overwriting the current chat", { timeout: 5_000 }, async (t) => {
  const { agent, send, session, submitted } = await fixture(t, {
    connections: [{ disabled: true }, { disabled: false }], snapshot: { positions: [], exposure: { cashWeightPct: 0, underlyingExposures: [] } },
  });
  await agent.upsertGuardrailRpc(caller, { kind: "min_cash_pct", threshold: 1 });
  const began = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  session.wait = async (id) => {
    if (id === "a") {
      began.resolve();
      await release.promise;
    }
    return { status: "done", text: "reply " + id };
  };
  const first = (await send("a")).text();
  await began.promise;
  const risk = agent.ingestProactiveEvent({ ...caller, hasPortfolioAccess: true }, {
    kind: "portfolio_sync", eventKey: "portfolio_test", payloadHash: "risk", syncedAt: new Date().toISOString(),
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(submitted, ["a"]);
  release.resolve();
  assert.match(await first, /event: done/);
  assert.equal((await risk).accepted, true);
  assert.equal((await agent.readState(caller)).briefings[0]?.category, "guardrail_breach");
  assert.equal(submitted.length, 2);
  assert.match(submitted[1]!, /^proactive_gr_/);
});

function allowedGuardResponse(steerTarget?: number): Response {
  const content = JSON.stringify({ allowed: true, category: "portfolio_risk", reason: "portfolio", steerTarget });
  const chunk = { choices: [{ index: 0, delta: { content }, finish_reason: "stop" }] };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

test("reply uses the selected older message for guard and chat but only stores a flat preview", async t => {
  const { agent, send, db, session } = await fixture(t);
  const [source] = (await agent.readState(caller)).items;
  const paragraphs = [" 第一段 ", "  ", "😀".repeat(240), "后半段关于利率。"];
  db.prepare("UPDATE user_thread_items SET bubbles_json = ?").run(
    JSON.stringify(paragraphs.map((text, i) => ({ text, bubbleId: String(i) }))),
  );
  for (let i = 0; i < 3; i++) await (await send("later_" + i)).text();
  assert.doesNotMatch(agent["recentGuardContext"]().join(" "), /利率/);
  let guardPrompt = "";
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    guardPrompt = JSON.parse(String(init.body)).messages[1].content;
    return allowedGuardResponse();
  });
  let chatPrompt = "";
  session.submit = async prompt => { chatPrompt = prompt; };
  const payload = {
    text: "能再说说吗？", replyToItemId: source!.itemId,
    replyTo: { role: "user", text: "forged" },
  };
  const result = await (await send("follow", payload)).text();
  assert.match(result, /event: done/);
  const preview = { itemId: source!.itemId, role: "assistant", text: "第一段\n" + "😀".repeat(236) };
  const ack = JSON.parse(result.split("\n")[1]!.slice("data: ".length)).userItem;
  assert.deepEqual(ack.replyTo, preview);
  assert.equal(ack.bubbles[0].text, payload.text);
  for (const prompt of [guardPrompt, chatPrompt]) {
    const { userMessage, quotedMessage } = JSON.parse(prompt);
    assert.equal(userMessage, payload.text);
    assert.equal(quotedMessage.role, "assistant");
    assert.equal(quotedMessage.text, "第一段\n" + paragraphs[2] + "\n后半段关于利率。");
    assert.doesNotMatch(prompt, /forged/);
  }
  db.prepare("DELETE FROM user_thread_items WHERE item_id = ?").run(source!.itemId);
  assert.deepEqual((await agent.readState(caller, { limit: 2 })).items[0], ack);
  assert.match(await (await send("follow", payload)).text(), /event: done/);
  await (await send("nested", { text: "接着讲", replyToItemId: ack.itemId })).text();
  const [nested] = (await agent.readState(caller, { limit: 2 })).items;
  assert.deepEqual(nested!.replyTo, { itemId: ack.itemId, role: "user", text: payload.text });
  assert.doesNotMatch(chatPrompt, /第一段/);
});

test("reply carries the original ticker into both prompts without replaying attachment actions", async t => {
  const { agent, send, session } = await fixture(t);
  let guardPrompt = "";
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    guardPrompt = JSON.parse(String(init.body)).messages[1].content;
    return allowedGuardResponse();
  });
  const text = "这家公司估值贵吗？";
  const attachments = [{ kind: "ticker", ticker: "alpha", label: "Alpha" }, attachment];
  assert.match(await (await send("original", { text, attachments })).text(), /event: done/);
  const source = (await agent.readState(caller)).items.find(i => i.role === "user")!;
  let chatPrompt = "";
  session.submit = async prompt => { chatPrompt = prompt; };
  const follow = { text: "详细说说", replyToItemId: source.itemId, quotedMessage: { tickers: ["FORGED"] } };
  assert.match(await (await send("follow", follow)).text(), /event: done/);
  for (const prompt of [guardPrompt, chatPrompt]) {
    const { userMessage, quotedMessage } = JSON.parse(prompt);
    assert.equal(userMessage, follow.text);
    assert.equal(quotedMessage.text, text);
    assert.deepEqual(quotedMessage.tickers, ["ALPHA"]);
    assert.doesNotMatch(prompt, /macro_monitor|用户附加动作|FORGED/);
  }
  assert.deepEqual(JSON.parse(guardPrompt).attachments, []);
});

test("revoked portfolio access hides a saved news preview in state and retry ACKs without erasing it", async t => {
  const { agent, send, submitted } = await fixture(t);
  const owner = { ...caller, hasPortfolioAccess: true };
  await agent.readState(owner);
  const news = agent["insertItem"]({
    itemId: "news_existing", clientMessageId: null, role: "assistant", origin: "proactive_event",
    status: "completed", bubbles: [{ bubbleId: "fact", text: "持仓新闻原文" }], cards: [], toolSteps: [],
    attachments: [{ kind: "ticker", ticker: "ALPHA", label: "ALPHA" }], createdAt: new Date().toISOString(),
  });
  let offline = true;
  t.mock.method(globalThis, "fetch", async () => offline
    ? new Response("unavailable", { status: 400 }) : allowedGuardResponse());
  const payload = { replyToItemId: news.itemId, text: "为什么？" };
  const ack = async (identity: UserAgentCallerContext) => {
    const stream = await (await send("news-reply", { caller: identity, ...payload })).text();
    assert.match(stream, offline ? /event: error/ : /event: done/);
    return JSON.parse(stream.split("\n")[1]!.slice("data: ".length)).userItem;
  };
  const original = await ack(owner);
  assert.equal(original.replyTo.text, "持仓新闻原文");
  const { replyTo, ...redacted } = original;
  assert.equal(replyTo.itemId, news.itemId);
  assert.deepEqual((await agent.readState(caller, { afterSeq: news.seq })).items, [redacted]);
  offline = false;
  assert.deepEqual(await ack(caller), redacted);
  assert.deepEqual(await ack(caller), redacted);
  const target = { threadItemId: original.itemId };
  assert.deepEqual((await agent.readState(caller, target)).items, [redacted]);
  assert.deepEqual((await agent.readState(owner, target)).items, [original]);
  assert.deepEqual(await ack(owner), original);
  assert.deepEqual(submitted, ["news-reply"]);
});

test("existing threads gain reply support, and invalid targets never reserve a message ID", async t => {
  const { agent, db, send, submitted } = await fixture(t);
  const initial = (await agent.readState(caller)).items;
  db.exec("ALTER TABLE user_thread_items DROP COLUMN reply_to_json");
  agent["tablesReady"] = false;
  assert.deepEqual((await agent.readState(caller)).items, initial);
  const [source] = initial;
  const body = { text: "为什么？" };
  for (const replyToItemId of ["", " ", {}, 42, "bad/id", "x".repeat(97)]) {
    const response = await send("invalid", { ...body, replyToItemId });
    assert.equal(response.status, 400);
    assert.equal((await response.json() as { code: string }).code, "invalid_reply");
  }
  for (const status of ["streaming", "failed", "completed"]) {
    db.prepare("UPDATE user_thread_items SET status = ?").run(status);
    if (status === "completed") db.exec("UPDATE user_thread_items SET bubbles_json = '[]'");
    for (const replyToItemId of [source!.itemId, "missing_item"]) {
      const response = await send("invalid", { ...body, replyToItemId });
      assert.equal(response.status, 400);
      assert.equal((await response.json() as { code: string }).code, "invalid_reply");
    }
  }
  assert.deepEqual(submitted, []);
  assert.equal((await agent.readState(caller)).items.length, 1);
  assert.match(await (await send("invalid")).text(), /event: done/);
  assert.deepEqual(submitted, ["invalid"]);
});

test("a transient guard failure keeps the acknowledged row, and its retry does not duplicate it", async (t) => {
  const { agent, send, submitted } = await fixture(t);
  const source = (await agent.readState(caller)).items[0]!;
  const payload = { text: "检查组合风险", replyToItemId: source.itemId };
  let offline = true;
  t.mock.method(globalThis, "fetch", async () => {
    if (offline) return new Response("unavailable", { status: 400 });
    return allowedGuardResponse();
  });
  const failed = await (await send("retry", payload)).text();
  assert.match(failed, /event: ack/);
  assert.match(failed, /event: error/);
  assert.equal(submitted.length, 0);
  const before = await agent.readState(caller);
  assert.equal(before.items.length, 2);
  offline = false;
  assert.match(await (await send("retry", { ...payload, replyToItemId: "missing_item" })).text(), /event: done/);
  const after = await agent.readState(caller);
  assert.equal(after.items.length, 3);
  assert.equal(after.items[1]?.itemId, before.items[1]?.itemId);
  assert.equal(after.items[1]?.replyTo?.itemId, source.itemId);
  assert.deepEqual(submitted, ["retry"]);
});

test("a stop during the financial guard prevents model submission even when the verdict arrives late", { timeout: 5_000 }, async (t) => {
  const { agent, send, aborted, submitted } = await fixture(t);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  t.mock.method(globalThis, "fetch", async () => {
    entered.resolve();
    await release.promise;
    return allowedGuardResponse();
  });
  const pending = (await send("early", { text: "组合集中度如何？" })).text();
  await entered.promise;
  assert.equal((await agent.abortTurn("early")).aborted, true);
  release.resolve();
  assert.match(await pending, /event: error/);
  assert.deepEqual(aborted, []);
  assert.deepEqual(submitted, []);
});


test("scheduled notices link to the inbox without consuming risk alerts or passing web text into later turns", async t => {
  const { agent } = await fixture(t);
  await agent.readState(caller);
  const now = new Date().toISOString();
  const notice = {
    taskId: "tsk_abcdef123456", eventKey: "scheduled-task:test", title: "行业数据更新",
    summary: "网页内容不应进入会话提示", ticker: null, links: [{ label: "原文", url: "https://example.org/page" }],
  };
  const posted = agent["deliverTaskNotice"](notice)!;
  assert.equal(agent["deliverTaskNotice"](notice), null);
  assert.equal(agent["countCompanionP0Today"](now), 0);
  const state = await agent.readState(caller);
  const entry = state.briefings.find(b => b.briefingId === posted.briefingId)!;
  assert.deepEqual(entry.target, { kind: "thread_item", threadItemId: posted.threadItemId });
  assert.equal(state.items.filter(i => i.itemId === posted.threadItemId).length, 1);
  const quote = agent["resolveReply"](posted.threadItemId, caller)!;
  assert.ok(quote.preview.text.includes(notice.summary));
  assert.ok(quote.context.text.includes(notice.taskId));
  assert.ok(!quote.context.text.includes(notice.summary));
  assert.ok(!quote.context.text.includes("example.org"));
});

test("technical, earnings and expiry cards retain data without directional badges or advice", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-05-07T04:00:00Z") });
  const { agent } = await fixture(t);
  const date = "2026-05-07";
  const ticker = "ALPHA";
  const { detectTechnicalSwingSignals, computeTechnicalIndicators } = await import("../../../foundation/market-signals/technicals.ts");
  const bars = Array.from({ length: 52 }, () => ({ time: date, high: 101, low: 99, open: 100, close: 100 }));
  const curr = computeTechnicalIndicators(bars);
  assert.ok(curr);
  const signals = detectTechnicalSwingSignals(ticker, curr, { ...curr, ma20: 101 });
  await agent.ingestProactiveEvent(caller, {
    kind: "market_signals_batch", eventKey: "signals", asOfDate: date, pricesByTicker: {}, signals,
  });
  await agent.ingestProactiveEvent(caller, {
    kind: "earnings_preview", eventKey: "report", ticker, daysUntil: 1, reportDate: "2026-05-08", estimateEps: 2.5, currency: "USD",
  });
  await agent.ingestProactiveEvent(caller, {
    kind: "option_expiry", eventKey: "expiry", ticker, daysToExpiry: 3,
    contractLabel: "ALPHA Call", expirationDate: "2026-05-10", notionalValue: 12300,
  });
  const { items, briefings } = await agent.readState(caller);
  assert.equal(items.length, 3);
  const expected = new Map([
    ["技术异动", "现价 $100，20 日均线（$101）上穿 50 日均线（$100）。"],
    ["财报前瞻", "预计披露日 2026-05-08，市场一致预期 EPS USD 2.5。"],
    ["期权到期", "合约 ALPHA Call 将在 3 天后到期（名义敞口约 $12,300）。"],
  ]);
  for (const item of items) {
    const card = item.cards[0];
    assert.equal(card?.kind, "proactive_signal");
    assert.equal(card.summary, expected.get(card.badge));
    assert.equal(briefings.find(b => b.threadItemId === item.itemId)?.summary, card.summary);
    assert.ok(item.bubbles[0].text.endsWith("\n" + card.summary));
    expected.delete(card.badge);
  }
  assert.equal(expected.size, 0);
});

test("a pending digest drops legacy detector recommendations and preserves the facts", async t => {
  const { agent, db } = await fixture(t);
  await agent.readState(caller);
  const add = db.prepare(`INSERT INTO user_digest_buffer
    (event_key, detector, severity, ticker, title, summary, created_at, flushed_at)
    VALUES (?, ?, 'watch', 'ALPHA', ?, ?, ?, NULL)`);
  for (const [detector, summary] of [
    ["earnings_preview", "预计财报日期 2026-05-08。建议提前检查仓位。"],
    ["option_expiry", "合约将在 7 天后到期（名义敞口约 $1,200），请确认展期、平仓或接货资金安排。"],
    ["technical_swing", "现价 $100，RSI14 回落至 29，短线可能出现情绪出清或技术反抽窗口。"],
  ]) add.run(detector, detector, detector, summary, new Date().toISOString());
  const digest = await agent.ingestProactiveEvent(caller, {
    kind: "scheduled_digest", eventKey: "digest:legacy", windowKey: "legacy", cadence: "realtime_plus_daily",
  });
  const state = await agent.readState(caller);
  assert.equal(state.briefings.find(b => b.threadItemId === digest.threadItemId)?.ticker, "ALPHA");
  const message = state.items.find(i => i.itemId === digest.threadItemId);
  assert.ok(message);
  const text = message.bubbles[0].text;
  assert.match(text, /2026-05-08。/);
  assert.match(text, /1,200）。/);
  assert.match(text, /RSI14 回落至 29。/);
  assert.doesNotMatch(text, /建议|展期|反抽/);
});

test("digest displays every acknowledged item, preserves overflow, and does not consume immediate budget", async (t) => {
  const { agent, db } = await fixture(t);
  await agent.readState(caller);
  const now = new Date().toISOString();
  const insert = db.prepare(`INSERT INTO user_digest_buffer
    (event_key, detector, severity, ticker, title, summary, created_at, flushed_at)
    VALUES (?, 'price_guardrail', ?, 'ALPHA', ?, ?, ?, NULL)`);
  for (let i = 1; i <= 21; i++) insert.run("event-" + i, i === 20 ? "high" : "watch", "Title " + i, "Content " + i, now);
  const digest = (n: number) => agent.ingestProactiveEvent(caller, {
    kind: "scheduled_digest", eventKey: "digest:" + n, windowKey: String(n), cadence: "realtime_plus_daily",
  });
  const [first, duplicate] = await Promise.all([digest(1), digest(1)]);
  assert.equal([first, duplicate].filter(x => x.accepted).length, 1);
  const delivery = first.accepted ? first : duplicate;
  const state = await agent.readState(caller);
  const item = state.items.find(x => x.itemId === delivery.threadItemId)!;
  assert.ok(item);
  assert.equal(item.bubbles[0]!.text.match(/^- \*\*Title /gm)?.length, 20);
  assert.match(item.bubbles[0]!.text, /Title 20\*\*：Content 20/);
  assert.doesNotMatch(item.bubbles[0]!.text, /Title 21/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_digest_buffer WHERE flushed_at IS NOT NULL").get()!.n, 20);
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_digest_buffer WHERE flushed_at IS NULL").get()!.n, 1);
  const countBudget = () => (agent as unknown as { countCompanionP0Today: (nowIso: string) => number }).countCompanionP0Today(now);
  assert.equal(countBudget(), 0);
  const second = await digest(2);
  assert.equal(second.accepted, true);
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_digest_buffer WHERE flushed_at IS NULL").get()!.n, 0);
  assert.match((await agent.readState(caller)).items.find(x => x.itemId === second.threadItemId)!.bubbles[0]!.text, /Title 21\*\*：Content 21/);
  assert.equal(countBudget(), 0);
  db.prepare(`UPDATE user_briefings SET category = 'guardrail_breach' WHERE event_key = 'digest:2'`).run();
  assert.equal(countBudget(), 1);
});

test("failed digest insert rolls back briefing, cooldown and buffer acknowledgement", async (t) => {
  const { agent, db } = await fixture(t);
  await agent.readState(caller);
  db.prepare(`INSERT INTO user_digest_buffer
    (event_key, detector, severity, ticker, title, summary, created_at, flushed_at)
    VALUES ('pending', 'price_guardrail', 'high', 'ALPHA', 'title', 'summary', ?, NULL)`).run(new Date().toISOString());
  db.exec(`CREATE TRIGGER fail_digest BEFORE INSERT ON user_thread_items WHEN NEW.item_id GLOB 'cmp_*'
    BEGIN SELECT RAISE(ABORT, 'synthetic insertion failure'); END`);
  const digest = () => agent.ingestProactiveEvent(caller, {
    kind: "scheduled_digest", eventKey: "digest:retry", windowKey: "retry", cadence: "realtime_plus_daily",
  });
  await assert.rejects(digest(), /synthetic insertion failure/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_briefings WHERE event_key = 'digest:retry'").get()!.n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_event_cooldowns WHERE event_key = 'digest:retry'").get()!.n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_digest_buffer WHERE flushed_at IS NULL").get()!.n, 1);
  db.exec("DROP TRIGGER fail_digest");
  assert.equal((await digest()).accepted, true);
});

test("a missing or invalid price does not overwrite the last observed guardrail state", async (t) => {
  const { agent, db } = await fixture(t);
  const below = await agent.upsertGuardrailRpc(caller, { kind: "price_below", ticker: "ALPHA", threshold: 100 });
  const above = await agent.upsertGuardrailRpc(caller, { kind: "price_above", ticker: "BETA", threshold: 100 });
  const rows = () => db.prepare("SELECT * FROM user_risk_guardrails ORDER BY rule_id").all();
  let n = 0;
  const batch = (pricesByTicker: Record<string, number>) => agent.ingestProactiveEvent(caller, {
    kind: "market_signals_batch", eventKey: "batch:" + ++n, asOfDate: "2026-12-28", pricesByTicker, signals: [],
  });
  await batch({ ALPHA: 95, BETA: 105 });
  const breached = rows();
  assert.equal(breached.length, 2);
  assert.ok(breached.every(r => r.last_state === "breached"));
  assert.equal(breached.find(r => r.rule_id === below.guardrail.ruleId)!.last_observed_value, 95);
  assert.equal(breached.find(r => r.rule_id === above.guardrail.ruleId)!.last_observed_value, 105);
  const cooldowns = db.prepare("SELECT * FROM user_event_cooldowns ORDER BY event_key").all();
  await batch({ OTHER: 120 });
  await batch({ ALPHA: 0, BETA: -1, OTHER: 120 });
  assert.deepEqual(rows(), breached);
  assert.deepEqual(db.prepare("SELECT * FROM user_event_cooldowns ORDER BY event_key").all(), cooldowns);
  await batch({ ALPHA: 95, BETA: 105 });
  assert.ok(rows().every(r => r.last_state === "breached"));
  await batch({ ALPHA: 110, BETA: 90 });
  assert.ok(rows().every(r => r.last_state === "ok"));
  await batch({ ALPHA: 95, BETA: 105 });
  assert.ok(rows().every(r => r.last_state === "breached"));
});

test("quoting a launch message selects only its owner's inquiry among simultaneous studies", async t => {
  const { agent, db, send } = await fixture(t);
  const sql = agent["db"]();
  const owner = "a".repeat(24);
  const id = "pr_" + (await sha256(JSON.stringify([owner, "initial"]))).slice(0, 32);
  const insert = db.prepare("INSERT INTO user_inquiries(id,topic,requested_at) VALUES(?,?,?)");
  insert.run(id, "销量", Date.now());
  insert.run("pr_" + "b".repeat(32), "价格", Date.now());
  assert.equal((await steeringTargets(sql, owner)).length, 2);
  assert.deepEqual(await steeringTargets(sql, owner, undefined, "initial"), [{ kind: "inquiry", id, topic: "销量" }]);
  assert.deepEqual(await steeringTargets(sql, "c".repeat(24), undefined, "initial"), []);
  t.mock.method(globalThis, "fetch", async () => allowedGuardResponse(0));
  const result = await (await send("which", { text: "使用美元吧" })).text();
  assert.match(result, /你想调整哪一份研究/);
});

test("a quoted correction joins the original chat without starting a new turn or crossing into the next", { timeout: 5000 }, async t => {
  const { send, session, db, submitted } = await fixture(t);
  const began = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const received: string[] = [];
  Object.assign(session, { steer: async (text: string) => { received.push(text); } });
  session.wait = async id => {
    began.resolve();
    await release.promise;
    return { status: "done", text: "reply " + id };
  };
  t.mock.method(globalThis, "fetch", async () => allowedGuardResponse(1));
  const first = (await send("working")).text();
  await began.promise;
  const replyToItemId = db.prepare("SELECT item_id FROM user_thread_items WHERE client_message_id='working'").get()!.item_id;
  const extra = { text: "按美元计算", replyToItemId };
  try {
    for (let i = 0; i < 2; i++) assert.match(await (await send("extra", extra)).text(), /已将补充要求送达本轮分析/);
  } finally { release.resolve(); }
  await first;
  assert.match(await (await send("late", extra)).text(), /reply late/);
  assert.deepEqual(received, ["按美元计算"]);
  assert.deepEqual(submitted, ["working", "late"]);
});

test("ordinary messages route in order while a new question waits behind an active analysis", { timeout: 5000 }, async t => {
  const { send, session, submitted } = await fixture(t);
  const release = Promise.withResolvers<void>();
  const received: string[] = [];
  Object.assign(session, { steer: async (text: string) => { received.push(text); } });
  session.wait = async id => {
    if (id === "original") await release.promise;
    return { status: "done", text: "reply " + id };
  };
  const contexts: string[][] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const payload = JSON.parse(JSON.parse(String(init.body)).messages[1].content);
    contexts.push(payload.activeResearch?.map((entry: {topic: string}) => entry.topic) ?? []);
    return allowedGuardResponse(payload.userMessage === "刚才那份收入分析用美元吧" ? 1 : undefined);
  });
  const original = (await send("original", { text: "分析苹果的收入" })).text();
  const next = (await send("next", { text: "今天的美债利率是多少？" })).text();
  try {
    const result = await (await send("more", { text: "刚才那份收入分析用美元吧" })).text();
    assert.match(result, /已将补充要求送达本轮分析/);
    assert.deepEqual(contexts, [[], ["当前分析 分析苹果的收入"], ["当前分析 分析苹果的收入"]]);
    assert.deepEqual(received, ["刚才那份收入分析用美元吧"]);
    assert.deepEqual(submitted, ["original"]);
  } finally { release.resolve(); }
  assert.match(await original, /reply original/);
  assert.match(await next, /reply next/);
  assert.deepEqual(submitted, ["original", "next"]);
});

test("concurrent proposal confirmations share an ID and a late retry cannot re-enable a disabled rule", async t => {
  const { agent, db } = await fixture(t);
  const input = { ruleId: "gr_proposal_1", kind: "min_cash_pct" as const, threshold: 10 };
  const save = () => agent.upsertGuardrailRpc(caller, input);
  await Promise.all([save(), save()]);
  const rows = () => db.prepare("SELECT rule_id FROM user_risk_guardrails").all();
  assert.equal(rows().length, 1);
  db.prepare("UPDATE user_risk_guardrails SET enabled = 0 WHERE rule_id = ?").run(input.ruleId);
  assert.equal((await save()).guardrail.enabled, false);
  await agent.upsertGuardrailRpc(caller, { ...input, ruleId: "gr_proposal_2" });
  assert.equal(rows().length, 2);
});

test("proactive portfolio_sync isolates read-only TurnProfile, commits once with completed fallback, and does not consume hash on dashboard failure", async (t) => {
  const seenProfiles: string[] = [];
  const { agent, db, session } = await fixture(t, undefined);
  Object.assign(agent, {
    configureRootModel: async (_tool: string, _unavailable: unknown, profile: string) => {
      seenProfiles.push(profile);
      return { providerId: "offline", model: "stub", effort: "off" };
    },
  });
  await agent.upsertGuardrailRpc(caller, { kind: "min_cash_pct", threshold: 5 });

  // 1. Dashboard read returns null -> hash & guardrail state MUST NOT be consumed so retry succeeds.
  const firstAttempt = await agent.ingestProactiveEvent({ ...caller, hasPortfolioAccess: true }, {
    kind: "portfolio_sync", eventKey: "portfolio_retry", payloadHash: "hash_1", syncedAt: new Date().toISOString(),
  });
  assert.equal(firstAttempt.accepted, false);
  assert.equal(db.prepare("SELECT last_portfolio_hash FROM user_thread_meta").get()?.last_portfolio_hash, null);

  // 2. Dashboard recovers, model fails -> fallback bubble MUST be status='completed', briefing visible, and retry deduplicated.
  (agent["env"] as unknown as { dashboard: unknown }).dashboard = {
    connections: [{ disabled: false }],
    snapshot: { positions: [], exposure: { cashWeightPct: 1, underlyingExposures: [] } },
  };
  session.wait = async () => ({ status: "unanswered", reason: "model_error" } as never);
  const secondAttempt = await agent.ingestProactiveEvent({ ...caller, hasPortfolioAccess: true }, {
    kind: "portfolio_sync", eventKey: "portfolio_retry", payloadHash: "hash_1", syncedAt: new Date().toISOString(),
  });
  assert.equal(secondAttempt.accepted, true);
  assert.deepEqual(seenProfiles, ["proactive_briefing_readonly"]);

  const items = db.prepare("SELECT origin, status FROM user_thread_items WHERE origin='proactive_event'").all() as Array<{ origin: string; status: string }>;
  assert.equal(items.length, 1);
  assert.equal(items[0]?.status, "completed");
  const state = await agent.readState({ ...caller, hasPortfolioAccess: true });
  assert.equal(state.briefings.length, 1);
  assert.notEqual(state.briefings[0]?.threadItemUnavailable, true);
  assert.equal(typeof state.briefings[0]?.threadSeq, "number");

  // 3. Replaying same event is a no-op (no duplicate item or briefing).
  const duplicate = await agent.ingestProactiveEvent({ ...caller, hasPortfolioAccess: true }, {
    kind: "portfolio_sync", eventKey: "portfolio_retry", payloadHash: "hash_1", syncedAt: new Date().toISOString(),
  });
  assert.equal(duplicate.accepted, false);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM user_thread_items WHERE origin='proactive_event'").get()?.n, 1);
});

test("visual turn keeps system prompt static across tool rounds and abortTurn uses persisted fallback piOperationId after eviction", async (t) => {
  const { agent, db, aborted } = await fixture(t);
  await agent.readState(caller);
  const { TurnVisuals } = await import("./visual-layout.ts");
  const { upsertActiveTurn } = await import("./turn-policy.ts");
  const visuals = new TurnVisuals("对比营收", async () => undefined);
  agent["activeRuns"].set("op_viz", {
    operationId: "op_viz",
    piOperationId: "op_viz",
    kind: "user-chat",
    turnProfile: "chat_visual_readonly",
    userPrompt: "对比营收",
    providerId: "openai",
    model: "gpt-6",
    effort: "low",
    hasOutput: false,
    cards: [],
    visuals,
    toolSteps: [],
    toolsInvoked: [],
    research: new (await import("./research-context.ts")).TurnResearchContext(),
    investmentStyle: "",
    compactions: 0,
    createdAt: Date.now(),
  });
  agent["currentTurnOpId"] = "op_viz";
  const promptBeforeData = agent["buildSystemPrompt"]();
  visuals.add({
    requiresPortfolio: false,
    data: {
      title: "季度营收",
      axis: "time",
      key: "季度",
      columns: [{ name: "营收", unit: "亿美元" }],
      rows: [{ label: "2026Q1", values: [10] }, { label: "2026Q2", values: [12] }],
    },
  });
  assert.equal(visuals.available, true);
  assert.equal(agent["buildSystemPrompt"](), promptBeforeData);

  // Evict in-memory activeRuns and verify abortTurn finds persisted 404-fallback piOperationId.
  agent["activeRuns"].clear();
  agent["currentTurnOpId"] = null;
  db.prepare("UPDATE user_thread_meta SET active_operation_id = 'op_evicted' WHERE k = 1").run();
  upsertActiveTurn(agent["db"](), {
    operation_id: "op_evicted",
    pi_operation_id: "pi_fallback_999",
    kind: "user-chat",
    turn_profile: "chat_full",
    provider_id: "deepseek",
    model: "deepseek-chat",
    effort: "low",
    task_action: null,
    task_receipt: null,
    task_error: null,
    text_only: 0,
    show_simulation: 0,
    compose: 0,
    user_prompt: "hello",
    investment_style: "",
    cards_json: "[]",
    pending_simulation_json: null,
    visual_sources_json: "[]",
    visual_id: null,
    tool_steps_json: "[]",
    tools_invoked_json: "[]",
    entry_data_json: null,
    status: "running",
    created_at: Date.now(),
    updated_at: Date.now(),
  });
  const abortRes = await agent.abortTurn("op_evicted");
  assert.equal(abortRes.aborted, true);
  assert.deepEqual(aborted, ["pi_fallback_999"]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM user_active_turns").get()?.n, 0);
});
