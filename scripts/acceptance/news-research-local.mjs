// Run the actual ResearchAgent and Pi harness in workerd with isolated D1 and no external network.
import { createHash } from "node:crypto";
import { build } from "esbuild";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const source = `
import { launchResearchRun } from "./src/agents/research/index.ts";
export { ResearchAgent } from "./src/agents/research/agent.ts";
import {configurePortfolioNews,runPortfolioNews,deliverNewsResearch} from "./src/agents/user/portfolio-risk/news.ts";
import {getUserAgentStub} from "./src/agents/user/chat/binding.ts";
export {UserAgent} from "./src/agents/user/chat/durable-agent.ts";
export default {async fetch(req, env) {
  const url = new URL(req.url);
  if (url.pathname === "/scan") {
    await configurePortfolioNews(env,true);
    return Response.json(await runPortfolioNews({...env,AI_PROVIDERS:"[]"},{manual:true}));
  }
  if (url.pathname === "/event") {
    await deliverNewsResearch(env,url.searchParams.get("id"));
    return Response.json(true);
  }
  if (url.pathname === "/read") {
    const agent=await getUserAgentStub(env,"example");
    const result=await agent.readState({userId:"example",email:env.PORTFOLIO_OWNER_EMAIL,hasPortfolioAccess:true,watchlist:[],displayName:"Example"});
    return Response.json({
      items: result.items.filter(i=>i.itemId.startsWith("news_")).map(x=>({
        id:x.itemId,bubbles:x.bubbles.map(b=>b.text),tickers:x.attachments.map(a=>a.ticker)
      })),
      briefings: result.briefings.filter(x=>x.threadItemId?.startsWith("news_"))
    });
  }
  const input = await req.json();
  return Response.json(await launchResearchRun({...env, AI_PROVIDERS:"[]"},input));
}};`;
const script = (
  await build({
    stdin: { contents: source, resolveDir: process.cwd() },
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    banner: {
      js: "import {createRequire as createNewsRequire} from 'node:module'; const require = createNewsRequire('/worker.js');",
    },
    target: "es2022",
    mainFields: ["module", "main"],
    conditions: ["workerd", "worker", "browser"],
    external: ["cloudflare:*", "node:*"],
    loader: { ".txt": "text" },
  })
).outputFiles[0].text;
const requests = [];
const issuer = "https://ir.example.org/announcements/order";
const excerpt = "We signed a five-year contract for the supply of industrial components.";
const story = { subject: "工业零部件五年供应合同", milestone: "正式签约", scope: "shared" };
const webRequests = [];
const now = new Date().toISOString();
const url = "https://news.example.org/story";
const pushes = [];
const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const portfolio = {
  APNS_TEAM_ID: "TESTTEAM01",
  APNS_KEY_ID: "TESTPROD01",
  APNS_PRIVATE_KEY: Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64"),
  PORTFOLIO_OWNER_EMAIL: "synthetic@example.org",
  SNAPTRADE_CLIENT_ID: "synthetic-id",
  SNAPTRADE_CONSUMER_KEY: "synthetic-secret",
};
const runtime = new Miniflare(
  convertV4MiniflareOptions({
    script,
    modules: true,
    compatibilityDate: "2026-12-08",
    compatibilityFlags: ["nodejs_compat"],
    bindings: { ...portfolio, DEEPSEEK_API_KEY: "local-only", SEC_ANALYSIS_MODEL: "deepseek-flash" },
    host: "127.0.0.1",
    cf: false,
    telemetry: { enabled: false },
    workerLoaders: { LOADER: {} },
    d1Databases: ["DB"],
    r2Buckets: ["SEC_FILINGS"],
    durableObjects: {
      USER_AGENTS: { className: "UserAgent", useSQLite: true },
      RESEARCH_AGENTS: { className: "ResearchAgent", useSQLite: true },
    },
    outboundService: async (req) => {
      if (new URL(req.url).hostname === "api.push.apple.com") {
        pushes.push(await req.json());
        return new Response(null, { status: 200 });
      }
      if (new URL(req.url).hostname === "feeds.finance.yahoo.com") {
        return new Response(
          `<rss><channel><item><title>New supply agreement</title><description>Pending verification</description><link>${url}-new</link><pubDate>${now}</pubDate></item></channel></rss>`,
        );
      }
      if (req.url.endsWith("/tools/search")) {
        webRequests.push("search");
        return Response.json({
          results: [
            { title: "Supply agreement", url: issuer, date: now, snippet: "Read the announcement", rerank_score: 1 },
          ],
        });
      }
      if (req.url === issuer) {
        webRequests.push("read");
        return new Response(excerpt.repeat(18), { headers: { "content-type": "text/plain" } });
      }
      if (!req.url.endsWith("/chat/completions")) return new Response("Network disabled", { status: 403 });
      const input = await req.json();
      requests.push(input);
      const messages = JSON.stringify(input.messages);
      const buyer = messages.includes("XBUY");
      const investigate = !buyer && messages.includes("New supply agreement");
      const looping = messages.includes("Loop fixture");
      const needsTool = looping || (investigate && !input.messages.some((m) => m.role === "tool"));
      const command = looping
        ? "export default async function () { return 1; }"
        : 'import { search, read } from "codemode:web"; export default async function () { const { hits } = await search("DEMO supply agreement"); return await read(hits[0].id); }';
      const action = {
        index: 0,
        id: "call_" + requests.length,
        type: "function",
        function: { name: "exec", arguments: JSON.stringify({ backend: "codemode", command }) },
      };
      const content = JSON.stringify(
        buyer ? {
          story, verdict: "reported",
          title: "采购方签订长期零部件协议",
          summary: "据报道，采购方将分批采购工业零部件。",
          impact: "采购承诺可能压缩短期现金流。",
          watchFor: "采购付款节奏",
          sources: [],
        } : investigate ? {
          story, verdict: "confirmed",
          title: "公司签订供应合同",
          summary: "公司签署了五年期零部件供应协议。",
          preview: { title: "签下五年期供应合同", body: "协议涵盖工业零部件，收入将随交付确认。" },
          impact: "收入将随交付确认。",
          watchFor: "首批交付时间",
          sources: [{ id: issuer, quote: excerpt }],
        } : { verdict: "unchanged", summary: "本次报道复述已披露结果，没有新增事实。" },
      );
      const delta = needsTool ? { role: "assistant", tool_calls: [action] } : { role: "assistant", content };
      const chunk = {
        id: "offline",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: input.model,
        choices: [{ index: 0, delta, finish_reason: needsTool ? "tool_calls" : "stop" }],
        usage: { prompt_tokens: 125, completion_tokens: 60, total_tokens: 185 },
      };
      return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", {
        headers: { "content-type": "text/event-stream" },
      });
    },
  }),
);
try {
  const db = await runtime.getD1Database("DB");
  const schema = new DatabaseSync(":memory:");
  for (const file of readdirSync("migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    schema.exec(readFileSync("migrations/" + file, "utf8"));
  }
  const selected = [
    "research_runs",
    "research_steps",
    "research_skills",
    "research_news_results",
    "research_publications",
    "portfolio_cache",
    "portfolio_news_watch",
    "portfolio_news_symbols",
    "portfolio_news_sources",
    "portfolio_diagnoses",
    "user_agent_subscribers",
    "app_profiles",
    "app_profile_watchlist",
    "macro_push_devices",
    "portfolio_news_domains",
    "pipeline_outbox",
    "ai_usage",
    "sec_cache",
    "sec_filings",
    "ai_providers",
    "web_search_cache",
  ];
  const tables = schema
    .prepare(
      "SELECT sql,tbl_name FROM sqlite_master WHERE sql IS NOT NULL AND type IN ('table','index') ORDER BY type DESC",
    )
    .all();
  for (const row of tables) if (selected.includes(row.tbl_name)) await db.prepare(row.sql).run();
  schema.close();
  const news = {
    ticker: "DEMO",
    title: "Existing guidance reiterated",
    summary: "No change to full year guidance.",
    url,
    publishedAt: now,
  };
  const launch = async (article = news, mode = "auto") => {
    const response = await runtime.dispatchFetch("http://localhost/start", {
      method: "POST",
      body: JSON.stringify({ skillId: "news", ticker: article.ticker, triggerMode: mode, news: article }),
    });
    if (!response.ok) throw new Error((await response.text()).slice(0, 1000));
    return response.json();
  };
  const wait = async (id) => {
    for (let i = 0; i < 120; i++) {
      const row = await db.prepare("SELECT * FROM research_runs WHERE run_id=?").bind(id).first();
      if (["completed", "failed", "cancelled"].includes(row.status)) return row;
      await delay(250);
    }
    throw new Error(
      "ResearchAgent timeout: " +
        JSON.stringify(
          await db.prepare("SELECT status,model_calls,progress_summary,error_message FROM research_runs").all(),
        ),
    );
  };
  const [a, b] = await Promise.all([launch(), launch()]);
  assert.equal(a.run.runId, b.run.runId);
  const run = await wait(a.run.runId);
  assert.equal(run.status, "completed", JSON.stringify(run));
  assert.equal(run.model_calls, 1);
  assert.equal(run.searches_used, 0);
  assert.equal(run.publication_id, null);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].max_tokens ?? requests[0].max_completion_tokens, 2400);
  assert.doesNotMatch(JSON.stringify(requests[0]), /15–25|完整中文 Markdown|report\.md/);
  assert.equal((await launch()).reused, true);
  assert.equal((await db.prepare("SELECT count(*) n FROM research_news_results").first()).n, 1);
  assert.equal((await db.prepare("SELECT count(*) n FROM research_publications").first()).n, 0);
  assert.equal((await db.prepare("SELECT count(*) n FROM pipeline_outbox WHERE type='news.researched'").first()).n, 1);
  console.log("Quick event: concurrent dedup, one turn, zero lookups, one result and one delivery event.", {
    tokens: run.tokens_used,
    ms: run.execution_ms,
  });
  await db
    .prepare("INSERT INTO portfolio_news_domains VALUES ('DEMO','Demo','ir.example.org','/announcements/')")
    .run();
  const ownerKey = createHash("sha256")
    .update(JSON.stringify([portfolio.PORTFOLIO_OWNER_EMAIL, portfolio.SNAPTRADE_CLIENT_ID]))
    .digest("hex");
  const snap = {
    ownerKey,
    schemaVersion: "portfolio-cache.v1",
    accounts: [{ accountId: "local-private-account" }],
    connections: [],
    partialFailures: [],
    snapshot: {
      status: "ready",
      positions: [
        { accountId: "local-private-account", ticker: "DEMO", assetType: "equity", quantity: 7, weightPct: 8.37 },
        { accountId: "local-private-account", ticker: "XBUY", assetType: "equity", quantity: -11, weightPct: -4.62 },
      ],
    },
  };
  await db
    .prepare(
      "INSERT INTO portfolio_cache(portfolio_key,schema_version,payload_json,payload_hash,retrieved_at,synced_at,expires_at,updated_at) VALUES ('owner','portfolio-cache.v1',?,'hash',?,?,?,?)",
    )
    .bind(JSON.stringify(snap), now, now, new Date(Date.now() + 600000).toISOString(), now)
    .run();
  await db
    .prepare("INSERT INTO user_agent_subscribers (user_sub, email, display_name, has_portfolio_access, last_seen_at) VALUES ('example','synthetic@example.org','Example',1,?)")
    .bind(now)
    .run();
  await db
    .prepare("INSERT INTO macro_push_devices (installation_id, device_token, environment, user_sub, binding_id, registered_at, macro_enabled, portfolio_news_enabled, companion_enabled) VALUES ('local','abab','production','example','binding',1,0,1,0)")
    .run();
  const ask = async (path) => {
    const response = await runtime.dispatchFetch("http://localhost/" + path);
    if (!response.ok) throw new Error((await response.text()).slice(0, 1000));
    return response.json();
  };
  const scan = await ask("scan");
  assert.equal(scan.started, 2, JSON.stringify(scan));
  const fingerprint = createHash("sha256").update(url + "-new").digest("hex");
  const jobs = await db
    .prepare("SELECT run_id, ticker FROM research_runs WHERE skill_id='news' AND trigger_mode='auto' AND source_fingerprint=? ORDER BY ticker")
    .bind(fingerprint)
    .all();
  assert.deepEqual(jobs.results.map(row => row.ticker), ["DEMO", "XBUY"]);
  const [checked, buyer] = await Promise.all(jobs.results.map(row => wait(row.run_id)));
  assert.equal(checked.status, "completed", JSON.stringify(checked));
  assert.equal(buyer.status, "completed", JSON.stringify(buyer));
  assert.equal(buyer.model_calls, 1);
  assert.equal(buyer.searches_used, 0);
  if (webRequests.length !== 2)
    console.error("Tool diagnostic", JSON.stringify(requests.at(-1).messages.at(-1)).slice(0, 500));
  assert.deepEqual(webRequests, ["search", "read"]);
  assert.equal(checked.model_calls, 2);
  assert.equal(checked.searches_used, 1);
  const readFinding = async row => JSON.parse(
    (await db.prepare("SELECT result_json FROM research_news_results WHERE run_id=?").bind(row.run_id).first()).result_json,
  );
  const [finding, buyerFinding] = await Promise.all([checked, buyer].map(readFinding));
  assert.equal(buyerFinding.research.verdict, "reported");
  assert.equal(buyerFinding.eventKey, finding.eventKey);
  for (const item of [finding, buyerFinding]) {
    assert.deepEqual(item.story, story);
    assert.equal(item.related, undefined);
  }
  assert.equal(finding.research.verdict, "confirmed");
  assert.equal(finding.research.sources[0].url, issuer);
  assert.equal(finding.research.sources[0].kind, "company");
  assert.equal(finding.research.sources[0].quote, excerpt);
  const researchInputs = requests.slice(1).map(input => JSON.stringify(input.messages));
  assert.equal(researchInputs.length, 3);
  assert.ok(researchInputs.every(text => text.includes("New supply agreement") && text.includes("DEMO") !== text.includes("XBUY")));
  assert.ok(researchInputs.some(text => text.includes("DEMO") && text.includes(excerpt)));
  assert.equal(researchInputs.filter(text => text.includes("XBUY")).length, 1);
  console.log("Shared event: supplier checked an original in two turns, buyer completed one turn without extra calls.", {
    supplier: { tokens: checked.tokens_used, ms: checked.execution_ms },
    buyer: { tokens: buyer.tokens_used, ms: buyer.execution_ms },
  });
  for (const row of [checked, buyer]) {
    const envelope = await db
      .prepare("SELECT detail FROM pipeline_outbox WHERE type='news.researched' AND json_extract(detail,'$.runId')=?")
      .bind(row.run_id)
      .first();
    assert.deepEqual(JSON.parse(envelope.detail), { runId: row.run_id });
  }
  await Promise.all([buyer, checked, buyer, checked].map(row => ask("event?id=" + row.run_id)));
  const receipts = await db.prepare("SELECT alert_json, delivered_at FROM portfolio_news_sources").all();
  assert.equal(receipts.results.length, 1);
  const [receipt] = receipts.results;
  assert.ok(receipt.delivered_at);
  const article = JSON.parse(receipt.alert_json);
  assert.equal(article.ticker, "DEMO");
  assert.deepEqual(article.related.map(row => row.ticker), ["XBUY"]);
  assert.doesNotMatch(receipt.alert_json, /8\.37|4\.62|synthetic@example|local-private-account/);
  const result = await ask("read");
  assert.equal(result.items.length, 1);
  assert.equal(result.briefings.length, 1);
  const [{ bubbles, tickers }] = result.items;
  assert.equal(bubbles.length, 3);
  assert.deepEqual(tickers.toSorted(), ["DEMO", "XBUY"]);
  const [supplierSection, buyerSection] = bubbles[1].split(/(?=XBUY)/);
  assert.match(supplierSection, /DEMO.*已核实.*收入将随交付确认.*多头.*8\.37%.*首批交付时间/s);
  assert.match(buyerSection, /XBUY.*尚待官方确认.*采购承诺可能压缩短期现金流.*空头.*4\.62%.*采购付款节奏/s);
  assert.doesNotMatch(supplierSection, /4\.62%|空头|采购付款节奏/);
  assert.doesNotMatch(buyerSection, /8\.37%|多头|首批交付时间/);
  assert.ok(bubbles[2].includes(issuer));
  assert.equal(bubbles[2].split(url + "-new").length, 2);
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].kind, "portfolio_news");
  assert.equal(pushes[0].threadItemId, result.items[0].id);
  assert.equal(pushes[0].briefingId, result.briefings[0].briefingId);
  assert.deepEqual(pushes[0].aps.alert, {
    title: "DEMO、XBUY｜签下五年期供应合同",
    body: "协议涵盖工业零部件，收入将随交付确认。",
  });
  assert.doesNotMatch(JSON.stringify(pushes), /8\.37|4\.62|synthetic@example|local-private-account|持仓|多头|空头|https?:/);
  assert.doesNotMatch(JSON.stringify(requests), /8\.37|4\.62|synthetic@example|local-private-account|synthetic-secret/);
  console.log("Delivery: two independent companies, one personalized thread item, one briefing and one simulated APNs push.");
  const manual = await wait((await launch(news, "admin")).run.runId);
  assert.equal(manual.status, "completed");
  assert.notEqual(manual.run_id, run.run_id);
  assert.equal((await db.prepare("SELECT count(*) n FROM pipeline_outbox WHERE type='news.researched'").first()).n, 3);
  const before = requests.length;
  const capped = await wait((await launch({ ...news, title: "Loop fixture", url: url + "-loop" })).run.runId);
  assert.equal(capped.status, "failed", JSON.stringify(capped));
  assert.ok(requests.length > before && requests.length - before <= 4);
  assert.equal((await db.prepare("SELECT count(*) n FROM pipeline_outbox WHERE type='news.researched'").first()).n, 3);
  console.log(
    "Limits: manual request isolated, looping model stopped without delivery after",
    requests.length - before,
    "turns.",
  );
} finally {
  await runtime.dispose();
}
