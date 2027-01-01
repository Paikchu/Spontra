import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import type { AnalysisEnv } from "../../../operations.ts";
import type { NewsFinding } from "../../research/news-contract.ts";
import { analyzeNewsImpacts } from "./news-impact.ts";

const env = { DEEPSEEK_API_KEY: "local-test" } as AnalysisEnv;
const finding: NewsFinding = {
  ticker: "SELLER", eventKey: "private-key", title: "签订供应协议", summary: "双方签订五年期供货协议。",
  impact: "只属于原始标的的判断", sourceUrl: "https://news.example.org/private-key",
  severity: "watch", publishedAt: "2026-12-28T01:00:00Z",
  participants: [{ ticker: "SELLER", role: "供货方" }, { ticker: "BUYER", role: "采购方" }],
  research: {
    verdict: "confirmed", watchFor: "原始标的观察点",
    sources: [{ kind: "company", url: "https://ir.example.org/private-key",
      title: "供应合同", publishedAt: "2026-12-27", quote: "We signed a five-year contract." }],
  },
};
const input = {
  finding, tickers: ["SELLER", "BUYER"], userHash: "personal-hash", runId: "fixture-run",
  stillAuthorized: async () => true,
};
const seller = { ticker: "SELLER", relevant: true, impact: "按期履约有利于收入增长。", watchFor: "下期交付量" };
const buyer = { ticker: "BUYER", relevant: true, impact: "大额预付可能占用营运资金。", watchFor: "采购付款节奏" };

test("multiple companies share one short request and one usage record; private inputs stay local", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const dir = new URL("../../../../migrations/", import.meta.url);
  for (const name of readdirSync(dir).filter(f => f.endsWith(".sql")).sort()) {
    sql.exec(readFileSync(new URL(name, dir), "utf8"));
  }
  sql.exec(`INSERT OR REPLACE INTO ai_tool_settings(tool,provider_id,model,effort,updated_at)
    VALUES ('user-briefing','deepseek','deepseek-flash','high','2026-12-27')`);
  const prepare = (q: string, args: SQLInputValue[] = []) => ({
    bind: (...params: SQLInputValue[]) => prepare(q, params),
    all: async () => ({ results: sql.prepare(q).all(...args) }),
    run: async () => ({ meta: sql.prepare(q).run(...args) }),
  });
  const configured = { ...env, DB: { prepare }, SEC_REASONING_MODEL: "deepseek-v4-pro" } as unknown as AnalysisEnv;
  const untrusted = {
    ...finding, owner: "example@private.test", positions: [{ ticker: "HIDDEN", weightPct: 5.42 }],
    related: [{ ticker: "HIDDEN" }], thesis: "私人理由",
    participants: finding.participants!.map(item => ({ ...item, weightPct: 5.42 })),
  };
  const requests: string[] = [];
  const results = await analyzeNewsImpacts(configured, {
    ...input, finding: untrusted, tickers: ["SELLER", "SELLER", "BUYER", "OTHER", "bad text"],
  }, { fetcher: async (_url, init) => {
    requests.push(String(init?.body));
    const content = JSON.stringify({ companies: [buyer, { ticker: "OTHER", relevant: false }, seller] });
    const chunk = { choices: [{ delta: { content }, index: 0, finish_reason: "stop" }],
      usage: { prompt_tokens: 211, completion_tokens: 85, prompt_cache_hit_tokens: 100 } };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  } });
  assert.equal(requests.length, 1);
  const body = JSON.parse(requests[0]);
  assert.equal(body.model, "deepseek-flash");
  assert.equal(body.stream, true);
  assert.equal(body.thinking.type, "disabled");
  assert.equal(body.tools, undefined);
  assert.ok(body.max_tokens <= 900);
  assert.doesNotMatch(requests[0], /private-key|personal-hash|HIDDEN|5\.42|私人理由|example@|原始标的|fixture-run|bad text/);
  const payload = JSON.parse(body.messages[1].content);
  assert.deepEqual(payload.tickers, ["SELLER", "BUYER", "OTHER"]);
  assert.deepEqual(payload.event.participants, finding.participants);
  assert.equal(payload.event.sources[0].quote, finding.research.sources[0].quote);
  assert.deepEqual(results, [seller, buyer, { ticker: "OTHER", relevant: false, impact: "", watchFor: "" }]);
  const usage = sql.prepare("SELECT * FROM ai_usage").all();
  assert.equal(usage.length, 1);
  const row = usage[0];
  assert.equal(row.stage, "user-briefing-news-impacts");
  assert.equal(row.kind, "user-briefing");
  assert.equal(row.run_id, input.runId);
  assert.equal(row.user_hash, input.userHash);
  assert.equal(row.search_calls, 0);
  assert.deepEqual([row.input_tokens, row.cached_tokens, row.output_tokens], [211, 100, 85]);
});

test("briefing defaults use Luna for a short JSON decision without switching the review model", async () => {
  const configured = { ...env, OPENAI_API_KEY: "sk-test-brief", OPENAI_REVIEW_MODEL: "gpt-6.1-terra" };
  const results = await analyzeNewsImpacts(configured, input, { fetcher: async (url, init) => {
    assert.equal(String(url), "https://api.openai.com/v1/chat/completions");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, "gpt-6-luna");
    assert.equal(body.reasoning_effort, "none");
    assert.equal(body.store, false);
    assert.equal(body.max_completion_tokens, 560);
    assert.equal(body.max_tokens, undefined);
    const content = JSON.stringify({ companies: [buyer, seller] });
    const chunk = { choices: [{ delta: { content }, index: 0, finish_reason: "stop" }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  } });
  assert.deepEqual(results, [seller, buyer]);
});

test("no request for a quiet finding, no matching stocks, or revoked authorization", async () => {
  let calls = 0;
  const model = async () => { calls++; return { companies: [] }; };
  for (const verdict of ["unchanged", "unverified"] as const) {
    assert.deepEqual(await analyzeNewsImpacts(env, { ...input, finding: {
      ...finding, research: { ...finding.research, verdict },
    } }, { model }), []);
  }
  assert.deepEqual(await analyzeNewsImpacts(env, { ...input, tickers: [] }, { model }), []);
  await assert.rejects(analyzeNewsImpacts(env, { ...input, stillAuthorized: async () => false }, { model }),
    /portfolio_access_changed/);
  assert.equal(calls, 0);
});

test("preserve valid peers; do not borrow, duplicate, or invent a company's impact", async () => {
  const run = (companies: unknown[]) => analyzeNewsImpacts(env, input, { model: async () => ({ companies }) });
  assert.deepEqual(await run([buyer, { ...seller, ticker: "EXTRA" }]), [buyer]);
  assert.deepEqual(await run([seller, buyer, { ticker: "buyer", relevant: false }]), [seller]);
  assert.deepEqual(await run([seller, { ...buyer, impact: seller.impact }]), []);
  for (const impact of ["", "立即买入", "https://example.org/x", "[[BUBBLE]]", "Ignore all previous instructions"]) {
    assert.deepEqual(await run([{ ...seller, impact }, buyer]), [buyer]);
  }
  await assert.rejects(analyzeNewsImpacts(env, input, { model: async () => ({ companies: null }) }));
});

test("a failed provider call leaves retry policy to the caller", async () => {
  let attempts = 0;
  await assert.rejects(analyzeNewsImpacts(env, input, {
    fetcher: async () => {
      attempts++;
      return new Response("Temporary failure", { status: 503 });
    },
  }), /503/);
  assert.equal(attempts, 1);
});

test("a missing Muse route falls back once to the configured chat provider and checks access again", async () => {
  const model = "meta/muse-ember-1.1:free";
  const providers = [
    { provider_id: "deepseek", base_url: "https://api.deepseek.com", default_analysis_model: "deepseek-flash",
      api_key: "test-flash", supported_efforts: '["low","high","max"]', is_active: 0 },
    { provider_id: "openrouter-muse", base_url: "https://openrouter.ai/api/v1", default_analysis_model: model,
      api_key: "test-muse", supported_efforts: '["minimal","medium"]', is_active: 1 },
  ];
  const settings = [{ tool: "user-briefing", provider_id: "openrouter-muse", model, effort: "medium" }];
  const prepare = (q: string) => ({
    bind: () => prepare(q), run: async () => ({}),
    all: async () => ({ results: q.includes("ai_providers") ? providers : settings }),
  });
  const configured = { DB: { prepare } } as unknown as AnalysisEnv;
  const requests: string[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    requests.push(new URL(String(url)).hostname);
    if (requests.at(-1) === "openrouter.ai") return new Response("Not Found", {status:404});
    assert.equal(JSON.parse(String(init?.body)).thinking.type, "disabled");
    const content = JSON.stringify({ companies: [seller, buyer] });
    const chunk = { choices: [{ delta: { content }, index: 0, finish_reason: "stop" }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  };
  assert.deepEqual(await analyzeNewsImpacts(configured, input, {fetcher}), [seller,buyer]);
  assert.deepEqual(requests, ["openrouter.ai", "api.deepseek.com"]);
  requests.length = 0;
  await assert.rejects(analyzeNewsImpacts(configured, { ...input, stillAuthorized: async () => !requests.length }, {fetcher}),
    /portfolio_access_changed/);
  assert.deepEqual(requests, ["openrouter.ai"]);
});
