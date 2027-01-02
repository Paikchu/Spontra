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
const impactRequests = [];
const comparisons = [];
let edition = "original";
const increase = "The manufacturer announced today that the order has doubled.";
const issuer = "https://ir.example.org/announcements/order";
const excerpt = "We signed a five-year contract for the supply of industrial components.";
const story = { subject: "工业零部件五年供应合同", milestone: "正式签约", scope: "shared" };
const webRequests = [];
const now = new Date().toISOString();
let editionAt = now;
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
        const copy = edition === "copy";
        const title = copy ? "Manufacturer secures five-year industrial component contract" : "New supply agreement for five-year industrial components";
        const summary = edition === "increase" ? increase : "Industrial parts maker signs a five-year manufacturing and supply order.";
        const link = copy ? "https://second.example.org/rewritten" : url + "-new";
        return new Response(
          `<rss><channel><item><title>${title}</title><description>${summary}</description><link>${link}</link><pubDate>${editionAt}</pubDate></item></channel></rss>`,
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
      const analysis = input.messages[0].content.includes("你是 Spontra 个人助手");
      const compare = input.messages[0].content.includes("你是新闻事件比对员");
      (compare ? comparisons : analysis ? impactRequests : requests).push(input);
      const messages = JSON.stringify(input.messages);
      const followup = !analysis && !compare && messages.includes(increase);
      const investigate = !analysis && !compare && !followup && messages.includes("New supply agreement");
      const looping = messages.includes("Loop fixture");
      const budgetCase = ["AMZN", "SPCX", "SPCX-tight", "AVGO"].find(name => messages.includes("Budget " + name + " fixture"));
      const finalOnly = input.tool_choice === "none";
      const budgetTurn = budgetCase ? requests.filter(r => JSON.stringify(r.messages).includes("Budget " + budgetCase + " fixture")).length : 0;
      // Sanitized production usage shapes. Force the old 2400-token final cap to truncate:
      // a compliant provider returns tools during research and a complete JSON only in final mode.
      const traces = {
        AMZN: [[6172,358], [7682,456], [9546,470], [14387,2400]],
        SPCX: [[6465,186], [11368,372], [12681,398], [13349,2400]],
        "SPCX-tight": [[6465,191], [13656,1008], [17723,2400]],
        AVGO: [[6305,455], [10201,481], [16820,2400]],
      };
      const cap = input.max_tokens ?? input.max_completion_tokens;
      const budgetTruncated = Boolean(budgetCase && finalOnly && cap < 2800);
      const malformed = messages.includes("Malformed fixture");
      const alwaysMalformed = messages.includes("Always malformed fixture");
      const brokenJson = alwaysMalformed || (malformed && !messages.includes("上次结论 JSON 不完整或格式有误"));
      const toolResults = input.messages.filter((m) => m.role === "tool");
      const hasSearchResult = toolResults.some((m) => String(m.content).includes(issuer));
      const hasFetchResult = toolResults.some((m) => String(m.content).includes(excerpt));
      const needsTool = looping || (budgetCase && !finalOnly) || (investigate && !hasFetchResult);
      const action = looping
        ? finalOnly
          ? {
              index: 0,
              id: "call_" + requests.length,
              type: "function",
              function: { name: "web_search", arguments: JSON.stringify({ query: "this must not execute in final mode" }) },
            }
          : {
              index: 0,
              id: "call_" + requests.length,
              type: "function",
              function: { name: "read", arguments: JSON.stringify({ path: "/workspace/in/news.json", offset: 1, limit: 5 }) },
            }
        : !hasSearchResult
          ? {
              index: 0,
              id: "call_" + requests.length,
              type: "function",
              function: { name: "web_search", arguments: JSON.stringify({ query: "DEMO supply agreement" }) },
            }
          : !hasFetchResult
            ? {
                index: 0,
                id: "call_" + requests.length,
                type: "function",
                function: { name: "web_fetch", arguments: JSON.stringify({ url: issuer }) },
              }
            : {
                index: 0,
                id: "call_" + requests.length,
                type: "function",
                function: { name: "read", arguments: JSON.stringify({ path: "/workspace/in/news.json", offset: 1, limit: 5 }) },
              };
      const content = JSON.stringify(
        compare ? {
          results: JSON.parse(input.messages[1].content).pairs.map(({ id }) => ({
            id, decision: edition === "copy" ? "same" : "update"
          })),
        } : followup ? {
          title: "供应协议采购量翻倍", summary: "制造商表示采购量增加。", change: "订单规模从原计划增加至两倍。",
          verdict: "reported", story: { ...story, milestone: "采购量翻倍" },
          freshness: { sourceId: "article", basis: "first_report", excerpt: increase },
        } : analysis ? {
          companies: [
            { ticker: "XBUY", relevant: true, impact: "采购承诺可能压缩短期现金流。", watchFor: "采购付款节奏" },
            { ticker: "DEMO", relevant: true, impact: "供应方的收入将随交付确认。", watchFor: "首批交付时间" },
          ],
        } : investigate || budgetCase ? {
          story, verdict: "confirmed", freshness: { sourceId: issuer, basis: "disclosure" },
          participants: [{ticker:"DEMO",role:"供应商"},{ticker:"XBUY",role:"采购方"}],
          title: "公司签订供应合同",
          summary: "公司签署了五年期零部件供应协议。",
          preview: { title: "签下五年期供应合同", body: "协议涵盖工业零部件，收入将随交付确认。" },
          impact: "收入将随交付确认。",
          watchFor: "首批交付时间",
          sources: [{ id: issuer, quote: excerpt }],
        } : { verdict: "unchanged", summary: "本次报道复述已披露结果，没有新增事实。" },
      );
      const delta = needsTool
        ? { role: "assistant", tool_calls: [action] }
        : { role: "assistant", content: brokenJson || budgetTruncated ? '{"verdict":"unchanged","summary":"' : content };
      const chunk = {
        id: "offline",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: input.model,
        choices: [{ index: 0, delta, finish_reason: needsTool ? "tool_calls" : brokenJson || budgetTruncated ? "length" : "stop" }],
        usage: budgetCase ? {
          prompt_tokens: traces[budgetCase][Math.min(budgetTurn - 1, traces[budgetCase].length - 1)][0],
          completion_tokens: needsTool ? traces[budgetCase][Math.min(budgetTurn - 1, traces[budgetCase].length - 1)][1] : budgetTruncated ? cap : 600,
          prompt_tokens_details: { cached_tokens: 3840 },
        } : { prompt_tokens: 125, completion_tokens: 60, total_tokens: 185 },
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
    .prepare("INSERT INTO macro_push_devices (installation_id, device_token, environment, user_sub, binding_id, registered_at, macro_enabled, portfolio_news_enabled, companion_enabled) VALUES ('local','abab','production','example','binding',?,0,1,0)")
    .bind(Date.parse(now))
    .run();
  const ask = async (path) => {
    const response = await runtime.dispatchFetch("http://localhost/" + path);
    if (!response.ok) throw new Error((await response.text()).slice(0, 1000));
    return response.json();
  };
  const scan = await ask("scan");
  assert.equal(scan.started, 1, JSON.stringify(scan));
  const fingerprint = createHash("sha256").update(url + "-new").digest("hex");
  const jobs = await db
    .prepare("SELECT run_id, ticker FROM research_runs WHERE skill_id='news' AND trigger_mode='auto' AND source_fingerprint=? ORDER BY ticker")
    .bind(fingerprint)
    .all();
  assert.deepEqual(jobs.results.map(row => row.ticker), ["DEMO"]);
  const checked = await wait(jobs.results[0].run_id);
  assert.equal(checked.status, "completed", JSON.stringify(checked));
  assert.deepEqual(webRequests, ["search", "read"]);
  assert.equal(checked.model_calls, 3);
  assert.equal(checked.searches_used, 1);
  const finding = JSON.parse(
    (await db.prepare("SELECT result_json FROM research_news_results WHERE run_id=?").bind(checked.run_id).first()).result_json,
  );
  assert.deepEqual(finding.story, story);
  assert.equal(finding.related, undefined);
  assert.equal(finding.research.verdict, "confirmed");
  assert.equal(finding.research.sources[0].url, issuer);
  assert.equal(finding.research.sources[0].kind, "company");
  assert.equal(finding.research.sources[0].quote, excerpt);
  const researchInputs = requests.slice(1).map(input => JSON.stringify(input.messages));
  assert.equal(researchInputs.length, 3);
  assert.ok(researchInputs.every(text => text.includes("New supply agreement") && !text.includes("XBUY")));
  assert.ok(researchInputs.some(text => text.includes(excerpt)));
  const duplicate = await launch({ ...news, url: url + "-new", ticker: "XBUY" });
  assert.equal(duplicate.run.runId, checked.run_id);
  assert.equal(duplicate.reused, true);
  assert.equal(requests.length, 4);
  const envelope = await db
    .prepare("SELECT detail FROM pipeline_outbox WHERE type='news.researched' AND json_extract(detail,'$.runId')=?")
    .bind(checked.run_id)
    .first();
  assert.deepEqual(JSON.parse(envelope.detail), { runId: checked.run_id });
  await Promise.all(Array.from({length:4}, () => ask("event?id=" + checked.run_id)));
  assert.equal(impactRequests.length, 1);
  assert.deepEqual(JSON.parse(impactRequests[0].messages[1].content).tickers, ["DEMO","XBUY"]);
  assert.equal(impactRequests[0].tools, undefined);
  assert.equal((await db.prepare("SELECT count(*) n FROM ai_usage WHERE run_id=? AND stage='user-briefing-news-impacts'").bind(checked.run_id).first()).n, 1);
  console.log("Shared event: one public job, one search and one original, one private request for two issuers.");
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
  assert.match(bubbles[0], /事件核查 · 已核实/);
  assert.doesNotMatch(bubbles[1], /已核实|已澄清/);
  assert.deepEqual(tickers.toSorted(), ["DEMO", "XBUY"]);
  const [supplierSection, buyerSection] = bubbles[1].split(/(?=XBUY)/);
  assert.match(supplierSection, /DEMO.*收入将随交付确认.*多头.*8\.37%.*首批交付时间/s);
  assert.match(buyerSection, /XBUY.*采购承诺可能压缩短期现金流.*空头.*4\.62%.*采购付款节奏/s);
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
  assert.doesNotMatch(JSON.stringify([requests,impactRequests]), /8\.37|4\.62|synthetic@example|local-private-account|synthetic-secret/);
  console.log("Delivery: two issuer impacts, one personalized thread item, one briefing and one simulated APNs push.");
  const manual = await wait((await launch(news, "admin")).run.runId);
  assert.equal(manual.status, "completed");
  assert.notEqual(manual.run_id, run.run_id);
  assert.equal((await db.prepare("SELECT count(*) n FROM pipeline_outbox WHERE type='news.researched'").first()).n, 2);
  const before = requests.length;
  const webBeforeLoop = webRequests.length;
  const capped = await wait((await launch({ ...news, title: "Loop fixture", url: url + "-loop" })).run.runId);
  assert.equal(capped.status, "failed", JSON.stringify(capped));
  assert.ok(requests.length > before && requests.length - before <= 4);
  assert.equal(requests.at(-1).tool_choice, "none");
  assert.equal(webRequests.length, webBeforeLoop);
  assert.equal((await db.prepare("SELECT count(*) n FROM pipeline_outbox WHERE type='news.researched'").first()).n, 2);
  console.log(
    "Limits: manual request isolated, looping model stopped without delivery after",
    requests.length - before,
    "turns.",
  );
  const baselineCalls = requests.length;
  edition = "copy";
  editionAt = new Date().toISOString();
  assert.equal((await ask("scan")).started, 0);
  assert.equal(comparisons.length, 1);
  assert.equal((await ask("scan")).started, 0);
  assert.equal(comparisons.length, 1);
  assert.equal(requests.length, baselineCalls);
  assert.equal(pushes.length, 1);
  assert.equal(impactRequests.length, 1);
  edition = "increase";
  editionAt = new Date().toISOString();
  assert.equal((await ask("scan")).started, 1);
  const revision = await db.prepare("SELECT run_id FROM research_runs WHERE json_extract(reference_inputs_json,'$[0].content') LIKE '%order has doubled%'").first();
  assert.ok(revision?.run_id);
  const latest = await wait(revision.run_id);
  assert.equal(latest.status, "completed", JSON.stringify(latest));
  assert.notEqual(latest.source_fingerprint, checked.source_fingerprint);
  const supplement = JSON.parse((await db.prepare("SELECT result_json FROM research_news_results WHERE run_id=?").bind(revision.run_id).first()).result_json);
  assert.equal(supplement.change, "订单规模从原计划增加至两倍。");
  assert.equal(supplement.research.verdict, "reported");
  assert.ok(Date.parse(supplement.developmentAt) > Date.parse(finding.developmentAt));
  assert.equal(requests.length,baselineCalls+1);
  const followupPrompt = JSON.stringify(requests.at(-1).messages);
  assert.ok(followupPrompt.includes("正式签约"));
  assert.ok(!followupPrompt.includes(checked.run_id));
  assert.equal((await ask("scan")).started,0);
  await ask("event?id=" + revision.run_id);
  assert.equal(pushes.length, 2);
  assert.match((await ask("read")).items.at(-1).bubbles[0],/本次变化.*两倍/);
  assert.deepEqual(webRequests, ["search", "read"]);
  console.log("Intake: two media versions shared a single investigation; only the new contract terms triggered a one-turn follow-up.");
  const repairStart = requests.length;
  const repaired = await wait((await launch({ ...news, title: "Malformed fixture", url: url + "-malformed" }, "admin")).run.runId);
  assert.equal(repaired.status, "completed", JSON.stringify(repaired));
  assert.equal(requests.length - repairStart, 2);
  assert.equal((await db.prepare("SELECT count(*) n FROM research_news_results WHERE run_id=?").bind(repaired.run_id).first()).n, 1);
  const brokenStart = requests.length;
  const broken = await wait((await launch({ ...news, title: "Always malformed fixture", url: url + "-always-malformed" }, "admin")).run.runId);
  assert.equal(broken.status, "failed", JSON.stringify(broken));
  assert.equal(requests.length - brokenStart, 2);
  assert.match(broken.error_message, /JSON 不完整或格式无效/);
  assert.equal((await db.prepare("SELECT count(*) n FROM research_news_results WHERE run_id=?").bind(broken.run_id).first()).n, 0);
  assert.equal(requests[repairStart + 1].tool_choice, "none");
  assert.ok((requests[repairStart + 1].max_tokens ?? requests[repairStart + 1].max_completion_tokens) > 2400);
  console.log("Truncated output: one bounded repair; persistent malformed output fails closed without publication.");
  for (const ticker of ["AMZN", "SPCX", "SPCX-tight", "AVGO"]) {
    const start = requests.length;
    const job = await wait((await launch({ ...news, title: "Budget " + ticker + " fixture", url: url + "-budget-" + ticker }, "admin")).run.runId);
    const calls = requests.slice(start);
    assert.equal(job.status, "completed", JSON.stringify(job));
    assert.ok(calls.length >= 2 && calls.length <= 4);
    assert.equal(calls.at(-1).tool_choice, "none");
    assert.ok((calls.at(-1).max_tokens ?? calls.at(-1).max_completion_tokens) >= 2800);
    assert.equal(calls.slice(0, -1).every(c => c.tool_choice !== "none"), true);
    const saved = await db.prepare("SELECT result_json FROM research_news_results WHERE run_id=?").bind(job.run_id).first();
    assert.ok(saved);
    const checked = JSON.parse(saved.result_json);
    assert.equal(checked.research.verdict, "confirmed");
    assert.equal(checked.research.sources[0]?.url, issuer);
    assert.equal(checked.research.sources[0]?.quote, excerpt);
    const trace = await db.prepare("SELECT detail_json FROM research_steps WHERE run_id=? AND step_type='tool_activity' AND json_extract(detail_json,'$.stopReason') IS NOT NULL ORDER BY seq").bind(job.run_id).all();
    const last = JSON.parse(trace.results.at(-1).detail_json);
    assert.equal(last.plan.phase, "final");
    assert.equal(last.stopReason, "stop");
    assert.ok(last.inputTokens > 6000);
    const billed = await db.prepare("SELECT sum(input_tokens+output_tokens) AS n FROM ai_usage WHERE run_id=? AND stage LIKE 'research-news-t%'").bind(job.run_id).first();
    assert.ok(billed.n <= 48000, JSON.stringify(billed));
    console.log("Production-shaped budget fixture", ticker, calls.length, last.requestedOutputCap, last.plan.reason);
  }
} finally {
  await runtime.dispose();
}
