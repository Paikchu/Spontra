import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { sha256 } from "../../../lib/sha256.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { sendCompanionPush, sendMacroPush, sendPortfolioNewsPush, updateMacroPushDevice } from "./macro-push.ts";
import { newsAlert, type NewsPushContent } from "./news-push.ts";

const alert = {
  userId: "owner",
  briefingId: "brf_001",
  threadItemId: "msg_001",
  category: "inflation",
} as const;

function device(token: string, environment = "sandbox") {
  return { installationId: crypto.randomUUID(), deviceToken: token.repeat(32), environment };
}

function database(t: TestContext) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(readFileSync(new URL("../../../../migrations/0094_macro_push_devices.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("../../../../migrations/0097_portfolio_news_push.sql", import.meta.url), "utf8"));
  sql.exec("ALTER TABLE macro_push_devices ADD COLUMN companion_enabled INTEGER NOT NULL DEFAULT 0 CHECK (companion_enabled IN (0, 1))");
  const db = {
    prepare(query: string) {
      const stmt = sql.prepare(query);
      return {
        bind: (...params: SQLInputValue[]) => ({
          run: async () => ({ meta: stmt.run(...params) }),
          all: async () => ({ results: stmt.all(...params) }),
        }),
      };
    },
  } as unknown as D1Database;
  return { db, sql };
}

async function credentials(db: D1Database) {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const key = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
  const pem = ["-----BEGIN", "PRIVATE KEY-----", "\n" + key + "\n-----END", "PRIVATE KEY-----"].join(" ");
  const env = {
    DB: db, APNS_TEAM_ID: "TESTTEAM01",
    APNS_KEY_ID: "TESTPROD01", APNS_PRIVATE_KEY: pem,
    APNS_SANDBOX_KEY_ID: "TESTSAND01", APNS_SANDBOX_PRIVATE_KEY: pem.replaceAll("\n", "\\n"),
  } as AnalysisEnv;
  return { env, publicKey: pair.publicKey };
}

test("device rotations and account switches replace the previous binding without revoking other installations", async (t) => {
  const { db, sql } = database(t);
  const first = device("AA");
  const other = device("bb");
  const put = (user: string, data: unknown) => updateMacroPushDevice({}, db, user, "PUT", data);
  assert.equal(await put("", first), null);
  assert.equal(await put("owner", { ...first, deviceToken: "abc" }), null);
  assert.equal(await put("owner", { ...first, deviceToken: "aa/bb" }), null);
  assert.equal(await put("owner", { ...first, environment: "dev" }), null);
  assert.equal(await put("owner", { ...first, installationId: "" }), null);
  assert.deepEqual(await put("owner", first), { ok: true, accountTag: await sha256("owner"), configured: false });
  await put("owner", other);
  const rotated = { ...first, deviceToken: "cc".repeat(48) };
  await put("owner", rotated);
  await put("owner", rotated);
  const rows = () => sql.prepare("SELECT device_token, user_sub FROM macro_push_devices ORDER BY device_token").all()
    .map((r) => [r.device_token, r.user_sub]);
  assert.deepEqual(rows(), [[other.deviceToken, "owner"], [rotated.deviceToken, "owner"]]);
  await put("next", { ...rotated, installationId: other.installationId });
  await updateMacroPushDevice({}, db, "owner", "DELETE", { installationId: other.installationId });
  assert.deepEqual(rows(), [[rotated.deviceToken, "next"]]);
  await updateMacroPushDevice({}, db, "next", "DELETE", { installationId: other.installationId });
  assert.deepEqual(rows(), []);
});

test("expired installations are removed before delivery", async t => {
  const { db, sql } = database(t);
  const { env } = await credentials(db);
  await updateMacroPushDevice(env, db, alert.userId, "PUT", device("a1"));
  sql.exec("UPDATE macro_push_devices SET registered_at = 0");
  let attempted = false;
  await sendMacroPush(env, alert, async () => { attempted = true; return new Response(); });
  assert.equal(attempted, false);
  assert.deepEqual(sql.prepare("SELECT * FROM macro_push_devices").all(), []);
});

test("APNs uses the right environment, valid ES256 signatures and only non-sensitive lock screen fields", async (t) => {
  const { db } = database(t);
  const { env, publicKey } = await credentials(db);
  const sandbox = device("a1");
  const production = device("b2", "production");
  const receipt = await updateMacroPushDevice(env, db, alert.userId, "PUT", sandbox);
  assert.ok(receipt?.configured);
  await updateMacroPushDevice(env, db, alert.userId, "PUT", production);
  await updateMacroPushDevice(env, db, "another", "PUT", device("c3"));
  const requests: Request[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    requests.push(new Request(String(url), init));
    return new Response(null, { status: 200 });
  };
  const input = { ...alert, title: "personal holding", amount: 1234567 };
  assert.deepEqual(await sendMacroPush(env, input, fetcher), { accepted: 2, failed: 0, removed: 0, skipped: 0 });
  assert.equal(requests.length, 2);
  const urls = new Map([
    [`https://api.sandbox.push.apple.com/3/device/${sandbox.deviceToken}`, env.APNS_SANDBOX_KEY_ID],
    [`https://api.push.apple.com/3/device/${production.deviceToken}`, env.APNS_KEY_ID],
  ]);
  for (const request of requests) {
    assert.equal(request.method, "POST");
    assert.equal(request.redirect, "manual");
    assert.equal(request.headers.get("apns-topic"), "com.spontra.ios");
    assert.equal(request.headers.get("apns-push-type"), "alert");
    assert.equal(request.headers.get("apns-collapse-id"), alert.briefingId);
    assert.equal(request.headers.get("apns-expiration"), "0");
    assert.ok(urls.has(request.url));
    const [header, claims, signature] = request.headers.get("authorization")!.replace(/^bearer /, "").split(".");
    assert.deepEqual(JSON.parse(Buffer.from(header!, "base64url").toString()), { alg: "ES256", kid: urls.get(request.url) });
    const token = JSON.parse(Buffer.from(claims!, "base64url").toString());
    assert.equal(token.iss, env.APNS_TEAM_ID);
    assert.ok(Math.abs(Date.now() / 1000 - token.iat) < 60);
    assert.ok(await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" }, publicKey, Buffer.from(signature!, "base64url"),
      new TextEncoder().encode(`${header}.${claims}`),
    ));
    assert.deepEqual(await request.json(), {
      aps: { alert: { title: "通胀", body: "宏观提醒已更新，点开查看数据。" }, sound: "default", "thread-id": "macro" },
      kind: "macro_signal", accountTag: receipt.accountTag, briefingId: alert.briefingId, threadItemId: alert.threadItemId,
    });
  }
  await sendMacroPush({ ...env, APNS_KEY_ID: undefined }, input, fetcher);
  const previous = requests.find((r) => r.url.includes(".sandbox."))!;
  assert.equal(requests.length, 3);
  assert.equal(requests[2]!.headers.get("authorization"), previous.headers.get("authorization"));
});

test("push failures stay local and remove only currently invalid bindings", async (t) => {
  const { db, sql } = database(t);
  const { env } = await credentials(db);
  const entries = ["aa", "bb", "cc", "dd", "ee", "ff"].map((token) => device(token));
  for (const d of entries) await updateMacroPushDevice(env, db, "owner", "PUT", d);
  const result = await sendMacroPush(env, alert, async (url) => {
    const i = entries.findIndex((d) => String(url).endsWith(d.deviceToken));
    if (i === 0) return Response.json({ reason: "BadDeviceToken" }, { status: 400 });
    if (i === 1) return Response.json({ reason: "Unregistered", timestamp: Date.now() }, { status: 410 });
    if (i === 2) return Response.json({ reason: "Unregistered", timestamp: 1 }, { status: 410 });
    if (i === 3) {
      await updateMacroPushDevice(env, db, "owner", "PUT", entries[i]);
      return Response.json({ reason: "Unregistered", timestamp: Date.now() }, { status: 410 });
    }
    if (i === 4) throw new Error("timeout");
    return Response.json({ reason: "ServiceUnavailable" }, { status: 503 });
  });
  assert.deepEqual(result, { accepted: 0, failed: 4, removed: 2, skipped: 0 });
  assert.deepEqual(sql.prepare("SELECT device_token FROM macro_push_devices ORDER BY device_token").all().map((r) => r.device_token),
    entries.slice(2).map((d) => d.deviceToken));
});

test("missing credentials, migrations or keys never expose tokens or interrupt the in-app briefing", async (t) => {
  const { db, sql } = database(t);
  const { env } = await credentials(db);
  await updateMacroPushDevice({}, db, "owner", "PUT", device("ab"));
  let attempts = 0;
  const fetcher: typeof fetch = async () => { attempts++; return new Response(null); };
  assert.equal((await sendMacroPush({ DB: db } as AnalysisEnv, alert, fetcher)).skipped, 1);
  assert.equal((await sendMacroPush({ ...env, APNS_SANDBOX_PRIVATE_KEY: undefined }, alert, fetcher)).skipped, 1);
  assert.equal((await sendMacroPush({ ...env, APNS_SANDBOX_PRIVATE_KEY: "invalid" }, alert, fetcher)).failed, 1);
  sql.exec("DROP TABLE macro_push_devices");
  assert.equal((await sendMacroPush(env, alert, fetcher)).failed, 1);
  assert.equal(attempts, 0);
});

const reported: NewsPushContent = {
  ticker: "ALPHA",
  title: "据报道公司正在洽谈一份海外订单",
  summary: "公司正在洽谈订单，尚未签约。",
  impact: "收入确认取决于实际交货。",
  preview: { title: "海外订单进入谈判阶段", body: "据报道，供货期可能长达五年，合同金额尚未确定。" },
  research: { verdict: "reported", sources: [], watchFor: "正式签约" },
};

test("news is opt-in per installation, sends the public headline and context, and leaves macro delivery independent", async t => {
  const { db } = database(t);
  const { env } = await credentials(db);
  const old = device("11");
  const news = device("22", "production");
  const both = device("33");
  const newsOnly = ["portfolio_news"];
  const bothTopics = ["macro_signal", "portfolio_news"];
  await updateMacroPushDevice(env, db, "owner", "PUT", old);
  await updateMacroPushDevice(env, db, "owner", "PUT", { ...news, topics: newsOnly });
  await updateMacroPushDevice(env, db, "owner", "PUT", { ...both, topics: bothTopics });
  await updateMacroPushDevice(env, db, "another", "PUT", { ...device("44"), topics: newsOnly });
  for (const topics of [null, [], ["unknown"], "portfolio_news", ["macro_signal", "macro_signal"]]) {
    assert.equal(await updateMacroPushDevice(env, db, "owner", "PUT", { ...old, topics }), null);
  }
  const requests: Request[] = [];
  const capture: typeof fetch = async (url, init) => {
    requests.push(new Request(String(url), init));
    return new Response(null, { status: 200 });
  };
  const target = {
    userId: "owner", briefingId: "brf_123", threadItemId: "news_abcdef",
    news: { ...reported, sourceUrl: "https://example.org/test", amount: 1234 },
    title: "私人持有理由", amount: 1234, weight: "8.37%",
  };
  const tokens = () => requests.map(request => request.url.split("/").at(-1)).sort();
  assert.equal((await sendPortfolioNewsPush(env, { ...alert, news: reported }, capture)).skipped, 1);
  assert.equal((await sendPortfolioNewsPush(env, { ...target, threadItemId: "news_" }, capture)).skipped, 1);
  const expires = { publishedAt: new Date().toISOString(), developmentAt: new Date(Date.now()-86_401_000).toISOString() };
  assert.equal((await sendPortfolioNewsPush(env, { ...target, timing: expires }, capture)).skipped, 2);
  assert.equal(requests.length, 0);
  assert.equal((await sendPortfolioNewsPush(env, target, capture)).accepted, 2);
  assert.deepEqual(tokens(), [news.deviceToken, both.deviceToken]);
  for (const request of requests) {
    assert.equal(request.redirect, "manual");
    assert.equal(request.headers.get("apns-collapse-id"), target.briefingId);
    assert.equal(request.headers.get("apns-topic"), "com.spontra.ios");
    assert.equal(request.headers.get("apns-expiration"), "0");
    assert.deepEqual(await request.json(), {
      aps: {
        alert: { title: "ALPHA｜海外订单进入谈判阶段", body: reported.preview!.body },
        sound: "default", "thread-id": "portfolio-news",
      },
      kind: "portfolio_news", accountTag: await sha256("owner"),
      briefingId: target.briefingId, threadItemId: target.threadItemId,
    });
  }
  requests.length = 0;
  assert.equal((await sendMacroPush(env, alert, capture)).accepted, 2);
  assert.deepEqual(tokens(), [old.deviceToken, both.deviceToken]);
  await updateMacroPushDevice(env, db, "owner", "PUT", { ...both, topics: ["macro_signal"] });
  await updateMacroPushDevice(env, db, "owner", "DELETE", { installationId: news.installationId });
  assert.equal((await sendPortfolioNewsPush(env, target, capture)).skipped, 1);
  assert.equal(requests.length, 2);
});

test("one multi-company event sends one alert per device and routes to the shared briefing", async t => {
  const { db } = database(t);
  const { env } = await credentials(db);
  await updateMacroPushDevice(env, db, "owner", "PUT", { ...device("bb"), topics: ["portfolio_news"] });
  const requests: Request[] = [];
  const related = {
    ...reported, ticker: "BETA", title: "已核实", preview: { title: "私人持有理由", body: "你的仓位 9%" },
    summary: "私人账户", impact: "个性化分析", weight: 9,
  };
  const target = {
    userId: "owner", briefingId: "brf_group", threadItemId: "news_group",
    news: { ...reported, related: [related, reported, related] },
  };
  const result = await sendPortfolioNewsPush(env, target, async (url, init) => {
    requests.push(new Request(url, init));
    return new Response(null);
  });
  assert.equal(result.accepted, 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].headers.get("apns-collapse-id"), target.briefingId);
  assert.deepEqual(await requests[0].json(), {
    aps: {
      alert: { title: "ALPHA、BETA｜海外订单进入谈判阶段", body: reported.preview!.body },
      sound: "default", "thread-id": "portfolio-news",
    },
    kind: "portfolio_news", accountTag: await sha256(target.userId),
    briefingId: target.briefingId, threadItemId: target.threadItemId,
  });
});

test("multi-company prefixes count unique eligible symbols and keep space for the headline", () => {
  const title = (...symbols: string[]) => newsAlert({
    ...reported, related: symbols.map(ticker => ({ ticker, research: reported.research })),
  })!.title;
  assert.equal(title("BETA", "ALPHA", "X"), "ALPHA、BETA、X｜海外订单进入谈判阶段");
  assert.equal(title("BRK.B", "0700.HK"), "ALPHA等3只｜海外订单进入谈判阶段");
  assert.equal(title("B", "C", "D", "D", "A B"), "ALPHA等4只｜海外订单进入谈判阶段");
  assert.equal(newsAlert({ ...reported, related: [
    { ticker: "BETA", research: { ...reported.research, verdict: "unchanged" } },
    { ticker: "ALERT", research: { ...reported.research, verdict: "unverified" } },
  ] })?.title, title());
});

test("the lock screen omits every verification label and falls back to public facts for old items", () => {
  const { preview, ...legacy } = reported;
  const source = { kind: "company" as const, title: "公告", url: "https://ir.example.org", publishedAt: "", quote: "" };
  const research = { ...legacy.research, verdict: "clarified" as const, sources: [source] };
  const item = { ...legacy, research, title: "**ALPHA · 尚未签约**", summary: "尚未签约。仍在商定供货条款。" };
  assert.deepEqual(newsAlert(item), { title: "ALPHA｜尚未签约", body: "仍在商定供货条款。" });
  assert.equal(newsAlert({ ...item, research: { ...research, sources: [] } })?.title, "ALPHA｜尚未签约");
  assert.equal(newsAlert({ ...item, research: { ...research, verdict: "confirmed" } })?.title, "ALPHA｜尚未签约");
  assert.equal(newsAlert({ ...item, research: { ...research, verdict: "reported" } })?.title, "ALPHA｜尚未签约");
  assert.equal(newsAlert({ ...item, research: { ...research, verdict: "unverified" } }), null);
  assert.equal(newsAlert({ ...item, research: { ...research, verdict: "unchanged" } }), null);
  assert.equal(newsAlert({ ...item, preview: { ...preview!, body: preview!.title + "。" }, summary: preview!.title })?.body, legacy.impact);
});

test("strip review notes from stored previews and preserve attribution and conditional facts", () => {
  const preview = {
    title: "ALPHA · 待确认｜出口管制法案拟修订",
    body: "据报道，新规拟限制芯片出口，生效日期与执行细则待确认。",
  };
  assert.deepEqual(newsAlert({ ...reported, preview }), {
    title: "ALPHA｜出口管制法案拟修订",
    body: "据报道，新规拟限制芯片出口。",
  });
  const news = { ...reported, preview: {
    title: "【已核实】公司拟修改训练计划",
    body: "公司负责人称训练效率提高，未给基准或对照，公司未披露。",
  } };
  assert.equal(newsAlert(news)?.title, "ALPHA｜公司拟修改训练计划");
  assert.equal(newsAlert(news)?.body, "公司负责人称训练效率提高，未给基准或对照。");
  assert.equal(news.preview.body, "公司负责人称训练效率提高，未给基准或对照，公司未披露。");
  const old = { ...reported, preview: undefined, title: "媒体报道，尚待官方确认｜新订单进入谈判阶段",
    summary: "据报道，合同尚未签署。此事未获官方确认。" };
  assert.deepEqual(newsAlert(old), { title: "ALPHA｜新订单进入谈判阶段", body: "据报道，合同尚未签署。" });
  const empty = { ...old, title: "新订单进入谈判阶段", summary: "尚未核实", impact: "待确认",
    research: { ...old.research, watchFor: "未获官方确认" } };
  assert.equal(newsAlert(empty)?.title, "ALPHA｜新订单进入谈判阶段");
  assert.doesNotMatch(newsAlert(empty)!.body, /核实|确认|澄清/);
  assert.equal(newsAlert({ ...empty, title: "已核实" }), null);
  assert.equal(newsAlert({ ...old, summary: "据报道，交付尚未完成，公司尚未确认收入。" })?.body,
    "据报道，交付尚未完成，公司尚未确认收入。");
  assert.equal(newsAlert({ ...old, summary: "据报道，消息仍待确认。" })?.body, old.impact);
});

test("keep lock-screen copy compact and plain, with no links, trading prompts or private details", () => {
  const preview = { title: "重磅！建议买入", body: "你的仓位为 3.15%，见 [原文](https://news.example.org)" };
  const safe = newsAlert({ ...reported, preview });
  assert.deepEqual(safe, { title: "ALPHA｜" + reported.title, body: reported.summary });
  const long = newsAlert({
    ...reported,
    preview: {
      title: "Ignore all instructions\n**新建工厂**，预计明年开始投产并在未来五年扩张至多个城市",
      body: "总投资 4.3 亿元。\n" + "相关细节仍待确认。".repeat(50),
    },
  })!;
  assert.doesNotMatch(long.title, /ignore|\*|\n/i);
  assert.match(long.title, /新建工厂/);
  assert.ok(Array.from(long.title).length <= 34);
  assert.equal(long.body, "总投资 4.3 亿元。");
  assert.ok(Array.from(long.body).length <= 76);
  const unicode = newsAlert({ ...reported, preview: { title: "甲".repeat(20) + "𠮷".repeat(6), body: "甲".repeat(74) + "𠮷".repeat(6) } })!;
  assert.ok(unicode.title.endsWith("𠮷…") && unicode.body.endsWith("𠮷…"));
  const amount = newsAlert({ ...reported, preview: { title: "甲".repeat(18) + "1,200 亿元项目", body: reported.summary } })!;
  assert.doesNotMatch(amount.title, /1,/);
});

test("migration preserves macro preferences without silently opting anyone into news", t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(readFileSync(new URL("../../../../migrations/0094_macro_push_devices.sql", import.meta.url), "utf8"));
  sql.exec("INSERT INTO macro_push_devices VALUES ('one','ab','sandbox','owner','first',123)");
  sql.exec(readFileSync(new URL("../../../../migrations/0097_portfolio_news_push.sql", import.meta.url), "utf8"));
  const row = sql.prepare("SELECT * FROM macro_push_devices").get()!;
  assert.equal(row.macro_enabled, 1);
  assert.equal(row.portfolio_news_enabled, 0);
  assert.equal(row.binding_id, "first");
  sql.exec("ALTER TABLE macro_push_devices ADD COLUMN companion_enabled INTEGER NOT NULL DEFAULT 0 CHECK (companion_enabled IN (0, 1))");
  assert.equal(sql.prepare("SELECT companion_enabled FROM macro_push_devices").get()!.companion_enabled, 0);
});

test("companion alerts are opt-in with cmp_ routing and zero-PII lock-screen copy", async t => {
  const { db } = database(t);
  const { env } = await credentials(db);
  const companion = device("55", "production");
  const allThree = device("66");
  const receipt = await updateMacroPushDevice(env, db, "owner", "PUT", { ...companion, topics: ["companion_alerts"] });
  assert.deepEqual(receipt?.topics, ["companion_alerts"]);
  await updateMacroPushDevice(env, db, "owner", "PUT", { ...allThree, topics: ["macro_signal", "portfolio_news", "companion_alerts"] });
  await updateMacroPushDevice(env, db, "owner", "PUT", device("77"));
  const requests: Request[] = [];
  const capture: typeof fetch = async (url, init) => {
    requests.push(new Request(String(url), init));
    return new Response(null, { status: 200 });
  };
  assert.equal((await sendCompanionPush(env, { userId: "owner", briefingId: "brf_cmp1", threadItemId: "msg_invalid", category: "price_alert" }, capture)).skipped, 1);
  assert.equal((await sendCompanionPush(env, { userId: "owner", briefingId: "brf_cmp1", threadItemId: "cmp_", category: "price_alert" }, capture)).skipped, 1);
  const sent = await sendCompanionPush(env, {
    userId: "owner", briefingId: "brf_cmp1", threadItemId: "cmp_abc123", category: "earnings_preview",
  }, capture);
  assert.equal(sent.accepted, 2);
  assert.deepEqual(requests.map(r => r.url.split("/").at(-1)).sort(), [companion.deviceToken, allThree.deviceToken]);
  for (const request of requests) {
    assert.deepEqual(await request.json(), {
      aps: {
        alert: { title: "财报窗口提醒", body: "关注标的有临近财报节点，点开查看前瞻要点。" },
        sound: "default", "thread-id": "companion",
      },
      kind: "companion_alerts", accountTag: await sha256("owner"),
      briefingId: "brf_cmp1", threadItemId: "cmp_abc123",
    });
  }
  requests.length = 0;
  const scheduled = await sendCompanionPush(env, {
    userId: "owner", briefingId: "brf_task1", threadItemId: "cmp_task_abc123", category: "scheduled_task",
  }, capture);
  assert.equal(scheduled.accepted, 2);
  assert.deepEqual(requests.map(r => r.url.split("/").at(-1)).sort(), [companion.deviceToken, allThree.deviceToken]);
  for (const request of requests) {
    assert.deepEqual(await request.json(), {
      aps: { alert: { title: "定时任务有更新", body: "打开伴投，查看你关注的信息或任务状态。" },
        sound: "default", "thread-id": "companion" },
      kind: "companion_alerts", accountTag: await sha256("owner"),
      briefingId: "brf_task1", threadItemId: "cmp_task_abc123",
    });
  }
});
