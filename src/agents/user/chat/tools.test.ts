import assert from "node:assert/strict";
import { test } from "node:test";
import { publishedResearchFixture } from "../../../interface/services/research.test-fixture.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { UserAgentCard, UserRiskGuardrail, UserToolProgress } from "./contract.ts";
import { TurnVisuals } from "./visual-layout.ts";
import { toolOutcome } from "./tool-progress.ts";
import { buildUserAgentTools, type UserAgentToolContext } from "./tools.ts";

function chatWithoutPortfolio(env = {} as AnalysisEnv, display: Pick<UserAgentToolContext, "visuals" | "textOnly" | "turnPolicy"> = {}) {
  const rules = new Map<string, UserRiskGuardrail>();
  const cards: UserAgentCard[] = [];
  const progress: string[] = [];
  const events: Array<{ state: string; detail?: string; step?: UserToolProgress }> = [];
  let portfolioReads = 0;
  const tools = buildUserAgentTools({
    env,
    ...display,
    userHash: "local-user",
    hasPortfolioAccess: false,
    watchlist: ["TEST"],
    operationId: "local-turn",
    readGuardrails: () => [...rules.values()],
    upsertGuardrail: rule => rules.set(rule.ruleId, rule),
    deleteGuardrail: id => rules.delete(id),
    emitCard: card => cards.push(card),
    onToolProgress: (_name, _label, state, detail, step) => {
      progress.push(state);
      events.push({ state, detail, step });
    },
    getCachedPortfolio: async () => {
      portfolioReads++;
      return null;
    },
  });
  async function run(name: string, input: unknown) {
    const tool = tools.find(tool => tool.name === name);
    assert.ok(tool, name);
    return JSON.parse(await tool.execute(input));
  }
  return { tools, run, cards, progress, events, rules, portfolioReads: () => portfolioReads };
}

test("portfolio pagination is optional in the model-facing tool schema, matching its zero default", () => {
  const { tools } = chatWithoutPortfolio();
  const schema = tools.find(t => t.name === "get_portfolio_snapshot")!.parameters;
  const required = Array.isArray(schema.required) ? schema.required : [];
  assert.equal(required.includes("positionOffset"), false);
  assert.equal((schema.properties as Record<string, { default?: number }>).positionOffset?.default, 0);
});

test("macro history can discover an exact ID after a miss without fabricating a data series", async () => {
  const sample = { enabled: 1, status: "ok", latest_date: "2026-10-01" };
  const rows = [
    { ...sample, series_id: "macro_us_ust_10y", title_zh: "美债 10 年期收益率" },
    { ...sample, series_id: "macro_us_unemployment_rate", title_zh: "美国失业率" },
    { ...sample, series_id: "macro_us_ust_2y", enabled: 0 },
    { ...sample, series_id: "macro_us_ust_5y", status: "error" },
    { ...sample, series_id: "unknown_id", title_zh: "not in the catalog" },
  ];
  const env = { DB: { prepare(sql: string) {
    assert.match(sql, /FROM macro_series/);
    return { all: async () => ({ results: rows }) };
  } } } as unknown as AnalysisEnv;
  const visuals = new TurnVisuals("季度变化", async () => ({}));
  const chat = chatWithoutPortfolio(env, { visuals });
  for (const seriesId of [undefined, "macro_us_treasury_10y"]) {
    const response = await chat.run("read_macro_monitor", { focus: "series", seriesId, range: "3m" });
    assert.equal(response.available, false);
    assert.equal(response.reason, seriesId ? "unknown_series" : "series_id_required");
    assert.deepEqual(response.series, {
      macro_us_ust_10y: "美债 10 年期收益率",
      macro_us_unemployment_rate: "美国失业率",
    });
    assert.equal(visuals.available, false);
  }
  assert.deepEqual(chat.cards, []);
});

test("the rebalance tool accepts actions without asking the model for captions", () => {
  const { tools } = chatWithoutPortfolio();
  const schema = tools.find(t => t.name === "simulate_position_change")!.parameters;
  assert.doesNotMatch(JSON.stringify(schema), /"summary"|"note"|"appliedSummary"/);
});

test("a report attachment cannot replace a requested curve or a text-only answer", async () => {
  const link = { kind: "company_stream", ticker: "TEST", badge: "公司", title: "近期动态" };
  const visuals=new TurnVisuals("对比",async()=>({}));
  visuals.add({requiresPortfolio:false,data:{title:"收益率",key:"期限",axis:"ordered",columns:[{name:"收益率",unit:"%"}],
    rows:[{label:"1年",values:[3]},{label:"2年",values:[4]}]}});
  for (const display of [{ visuals }, { textOnly: true }]) {
    const chat = chatWithoutPortfolio(undefined, display);
    const result = await chat.run("attach_report_card", { ...link, summary: "不应出现" });
    assert.equal(result.attached, false);
    assert.deepEqual(chat.cards, []);
  }
  const chat = chatWithoutPortfolio();
  assert.equal((await chat.run("attach_report_card", link)).attached, true);
  assert.equal(chat.cards[0]?.kind, "report_link");
});

test("an unlinked account cannot load positions or simulate trades, even on forced refresh", async () => {
  const chat = chatWithoutPortfolio();
  for (const options of [undefined, { forceRefresh: true }]) {
    const snapshot = await chat.run("get_portfolio_snapshot", options);
    assert.equal(snapshot.available, false);
    assert.deepEqual(snapshot.watchlist, ["TEST"]);
  }
  const simulation = await chat.run("simulate_position_change", {
    actions: [{ ticker: "TEST", action: "trim_pct", value: 25 }],
  });
  assert.match(simulation.error, /未接入/);
  assert.equal(chat.portfolioReads(), 0);
  assert.equal(chat.cards.length, 0);
});

test("a macro rule proposal is inert, apply and delete change only the personal rule store", async () => {
  const chat = chatWithoutPortfolio();
  const rule = { kind: "macro_hy_oas_above", threshold: 450 };
  const tool = "manage_risk_guardrails";
  const proposal = await chat.run(tool, { ...rule, operation: "propose" });
  assert.equal(proposal.proposed, true);
  assert.equal(chat.cards[0]?.kind, "guardrail_proposal");
  assert.equal(chat.cards[0].rationale, "");
  assert.match(chat.cards[0].guardrail.ruleId ?? "", /^gr_proposal_/);
  assert.equal(chat.rules.size, 0);
  const rationale = "按用户指定的利差阈值设置。";
  const saved = await chat.run(tool, { ...rule, operation: "apply", rationale });
  assert.equal(saved.applied, true);
  assert.equal(chat.cards[1]?.kind, "guardrail_proposal");
  assert.equal(chat.cards[1].rationale, rationale);
  assert.equal(chat.rules.size, 1);
  const list = await chat.run(tool, { operation: "list" });
  assert.equal(list.guardrails[0].threshold, rule.threshold);
  const deleted = await chat.run(tool, { operation: "delete", ruleId: saved.guardrail.ruleId });
  assert.equal(deleted.removed, true);
  assert.equal(chat.rules.size, 0);
  assert.equal(chat.portfolioReads(), 0);
});

test("visual requests can inspect guardrails but cannot mutate preferences or open an action flow", async () => {
  const chat = chatWithoutPortfolio(undefined, { visuals: new TurnVisuals("比较", async () => ({})) });
  const tool = "manage_risk_guardrails";
  const rule = { kind: "macro_hy_oas_above", threshold: 450 };
  assert.deepEqual((await chat.run(tool, { operation: "list" })).guardrails, []);
  for (const operation of ["apply", "propose", "delete"]) {
    assert.match((await chat.run(tool, { ...rule, operation, ruleId: "id" })).error, /仅允许读取/);
  }
  for (const name of ["manage_watchlist", "save_investment_profile", "present_onboarding_choices", "prompt_brokerage_connection", "manage_scheduled_task"]) {
    assert.match((await chat.run(name, {})).error, /仅允许读取/);
  }
  assert.equal(chat.rules.size, 0);
  assert.deepEqual(chat.cards, []);
});

test("only supported destinations can create new report cards", async t => {
  const { env, business } = publishedResearchFixture(t);
  const chat = chatWithoutPortfolio(env);
  const report = { ticker: "ALPHA", badge: "报告", title: "业务分析", summary: "收入来源" };
  const rejected = await chat.run("attach_report_card", { ...report, kind: "valuation" });
  assert.ok(rejected.error);
  const news = await chat.run("attach_report_card", {
    ...report, kind: "research_publication", publicationId: business, skillId: "news",
  });
  assert.ok(news.error);
  assert.equal(chat.cards.length, 0);
  assert.deepEqual(chat.progress, ["running", "error", "running", "error"]);
  const added = await chat.run("attach_report_card", {
    ...report, kind: "research_publication", publicationId: business, skillId: "business",
  });
  assert.equal(added.attached, true);
  const card = chat.cards[0];
  assert.ok(card?.kind === "report_link" && card.target.kind === "research_publication");
  assert.equal(card.target.publicationId, business);
  assert.equal(card.target.skillId, "business");
  assert.deepEqual(chat.progress.slice(-2), ["running", "done"]);
});

test("SDK web tools expose pagination schemas, block SEC URLs, and report missing configuration", async () => {
  const chat = chatWithoutPortfolio();
  const searchTool = chat.tools.find((t) => t.name === "web_search");
  const fetchTool = chat.tools.find((t) => t.name === "web_fetch");
  assert.ok(searchTool && fetchTool);
  assert.equal(searchTool.replay, "safe");
  assert.equal(fetchTool.replay, "safe");
  assert.ok("limit" in (searchTool.parameters.properties as Record<string, unknown>));
  assert.ok("offset" in (fetchTool.parameters.properties as Record<string, unknown>));
  assert.ok("format" in (fetchTool.parameters.properties as Record<string, unknown>));

  const searchMissing = await searchTool.executeResult!({ query: "earnings" }, { conversationId: 1, callId: "s1" });
  assert.equal(searchMissing.isError, true);
  assert.match(searchMissing.text, /web_search_unauthorized/);
  assert.match(String((searchMissing.details as { message?: string } | undefined)?.message), /not configured/);

  const fetchMissing = await fetchTool.executeResult!({ url: "https://ir.example.com/news" }, { conversationId: 1, callId: "f1" });
  assert.equal(fetchMissing.isError, true);
  assert.match(String((fetchMissing.details as { message?: string } | undefined)?.message), /not configured/);

  const secBlocked = await fetchTool.executeResult!(
    { url: "https://www.sec.gov/Archives/edgar/data/1/10k.htm" },
    { conversationId: 1, callId: "f2" },
  );
  assert.equal(secBlocked.isError, true);
  assert.equal((secBlocked.details as { code?: string } | undefined)?.code, "web_fetch_disallowed_url");
  assert.match(String((secBlocked.details as { message?: string } | undefined)?.message), /read_sec_filing/);
  assert.deepEqual(chat.events.map(e => e.step?.callId), ["s1", "s1", "f1", "f1", "f2", "f2"]);
  assert.ok(chat.events.every(e => !e.step?.analysis));
});

test("SDK web progress follows actual filtered items and page windows while keeping their contents private", async t => {
  const url = "https://ir.example.com/private";
  const env = { DEEPSEEK_API_KEY: "mock" } as AnalysisEnv;
  let searches = 0;
  t.mock.method(globalThis, "fetch", async (input: string) => {
    if (input.endsWith("/search")) {
      const hit = { title: "private result", snippet: "private data", date: null, rerank_score: 1 };
      return Response.json({ results: [{ ...hit, url: searches++ ? "https://www.sec.gov/Archives/1.htm" : url }] });
    }
    assert.ok(input.endsWith("/fetch"));
    return Response.json({ content: "private document ".repeat(10) });
  });
  const { tools, events } = chatWithoutPortfolio(env, { turnPolicy: { profile: "chat_full" } });
  const search = tools.find(t => t.name === "web_search")!;
  const fetchPage = tools.find(t => t.name === "web_fetch")!;
  const first = await search.executeResult!({ query: "private query" }, { conversationId: 1, callId: "a" });
  assert.match(first.text, /private result/);
  const empty = await search.executeResult!({ query: "private query" }, { conversationId: 1, callId: "b" });
  assert.equal(empty.isError, undefined);
  assert.doesNotMatch(empty.text, /private result/);
  assert.match(await fetchPage.execute({ url }, undefined, "c"), /private document/);
  assert.deepEqual(events.map(e => e.step?.callId), ["a", "a", "b", "b", "c", "c"]);
  assert.deepEqual(events.filter(e => e.state === "done").map(e => e.step?.analysis?.title), [
    "正在筛选搜索结果", undefined, "正在分析网页资料",
  ]);
  assert.doesNotMatch(JSON.stringify(events), /private|example\.com/i);
  const denied = chatWithoutPortfolio(env, { turnPolicy: null });
  const blocked = await denied.tools.find(t => t.name === "web_search")!.executeResult!(
    { query: "private query" }, { conversationId: 1, callId: "d" });
  assert.equal(blocked.isError, true);
  assert.equal(searches, 2);
  assert.deepEqual(denied.progress, ["running", "error"]);
  assert.ok(denied.events.every(e => e.step?.title === "正在检查请求" && !e.step.analysis));
});

test("invalid guardrail kinds and rebalance actions fail tool schema validation", async () => {
  const chat = chatWithoutPortfolio();
  const invalidGuardrail = await chat.run("manage_risk_guardrails", {
    operation: "apply",
    kind: "invalid_guardrail_kind",
    threshold: 10,
  });
  assert.ok(invalidGuardrail.error);
  assert.equal(chat.rules.size, 0);

  const invalidRebalance = await chat.run("simulate_position_change", {
    actions: [{ ticker: "TEST", action: "invalid_rebalance_action", value: 10 }],
  });
  assert.ok(invalidRebalance.error);
  assert.equal(chat.cards.length, 0);
  assert.equal(chat.portfolioReads(), 0);
  assert.deepEqual(chat.progress, ["running", "error", "running", "error"]);
});

test("parallel research calls pair by invocation and only actual data names the next analysis", async t => {
  const { env, business } = publishedResearchFixture(t);
  const { events, run } = chatWithoutPortfolio(env);
  await Promise.all([
    run("read_company_research", { ticker: "alpha", sections: ["business"] }),
    run("read_company_research", { ticker: "bravo-a", sections: ["expectations"] }),
    run("read_company_research", { ticker: "alpha", sections: ["valuation"] }),
    run("read_research_report", { publicationId: business, sectionIndex: 2 }),
  ]);
  const starts = events.filter(e => e.state === "running").map(e => e.step!);
  assert.equal(starts.length, 4);
  assert.equal(new Set(starts.map(s => s.callId)).size, 4);
  assert.deepEqual(starts.map(s => s.title), [
    "正在查阅 ALPHA 公司业务", "正在查阅 BRAVO.A 市场预期", "正在查阅 ALPHA 估值资料", "正在阅读研报章节",
  ]);
  const analyses = starts.map(start => {
    assert.equal(start.analysis, undefined);
    const matching = events.filter(e => e.step?.callId === start.callId);
    assert.deepEqual(matching.map(e => e.state), ["running", "done"]);
    return matching[1].step?.analysis?.title;
  });
  assert.deepEqual(analyses, [
    "正在分析 ALPHA 公司业务", "正在分析 BRAVO.A 市场预期", undefined, "正在分析 ALPHA 研报内容",
  ]);
  assert.equal(JSON.stringify(events).includes(business), false);
});

test("progress distinguishes actual read and write operations without copying arguments or exception text", async () => {
  const chat = chatWithoutPortfolio();
  const cases: [string, unknown, string][] = [
    ["manage_watchlist", { operation: "add", items: [{ query: "private query" }] }, "正在检查账号权限"],
    ["save_investment_profile", { maxDrawdownPct: 25 }, "正在检查账号权限"],
    ["manage_scheduled_task", { operation: "list" }, "正在查询定时任务"],
    ["manage_scheduled_task", { operation: "pause", taskId: "tsk_123456789012" }, "正在核对任务变更"],
    ["manage_risk_guardrails", { operation: "list" }, "正在检查风控规则"],
    ["manage_risk_guardrails", { operation: "delete", ruleId: "private-id" }, "正在删除风控规则"],
    ["read_sec_filing", { ticker: "abcd" }, "正在查询 ABCD 申报目录"],
    ["read_sec_filing", { ticker: "abcd", terms: ["confidential terms"] }, "正在核对 ABCD 申报原文"],
    ["read_company_research", { ticker: "ABCD", compareWith: ["PEER"], metrics: ["gross_margin"] }, "正在查询多家财务数据"],
    ["read_company_research", { ticker: "abcd", metrics: ["gross_margin"] }, "正在查询 ABCD 毛利率"],
    ["read_company_research", { ticker: "PRIVATE/MESSAGE" }, "正在检查公司代码"],
    ["read_macro_monitor", { focus: "yield_curve" }, "正在查询收益率曲线"],
    ["read_macro_monitor", { focus: "series", seriesId: "private-id" }, "正在查询指标目录"],
    ["web_search", { query: "sensitive query" }, "正在搜索财经资讯"],
    ["web_fetch", { url: "https://example.test/secret" }, "正在阅读网页正文"],
    ["get_portfolio_snapshot", {}, "正在检查持仓权限"],
    ["simulate_position_change", { actions: [{ ticker: "TEST", action: "trim_pct", value: 25 }] }, "正在检查持仓权限"],
    ["manage_risk_guardrails", { operation: "bad argument" }, "正在检查请求"],
  ];
  for (const [name, input, title] of cases) {
    // SDK tools return Markdown/plain text. Exercise the same execute path
    // without assuming every tool speaks JSON.
    await chat.tools.find(t => t.name === name)!.execute(input);
    const [running, terminal] = chat.events.splice(0);
    assert.equal(running.state, "running");
    assert.equal(running.step?.title, title);
    assert.ok(running.step!.compactTitle.length <= 8);
    assert.ok(running.step!.title.length <= 18);
    assert.equal(terminal.step?.callId, running.step?.callId);
    assert.equal(terminal.step?.analysis, undefined);
    const display = JSON.stringify([running, terminal], (key, value) => key === "callId" ? undefined : value);
    assert.doesNotMatch(display, /private|sensitive|example\.test|secret|confidential|tsk_|25|bad argument/i);
  }
});

test("watchlist progress follows the validated operation and keeps the original Pi call and turn IDs", async () => {
  const events: UserToolProgress[] = [];
  let operationId = "first-turn";
  const ctx = {
    env: { DB: { prepare() { throw new Error("private failure"); } } },
    callerIdentity: { id: "subject", email: "test@example.test" },
    get operationId() { return operationId; },
    onToolProgress(_name: string, _label: string, _state: string, detail: string | undefined, step: UserToolProgress) {
      assert.equal(detail, undefined);
      events.push(step);
    },
  } as unknown as UserAgentToolContext;
  const tool = buildUserAgentTools(ctx).find(t => t.name === "manage_watchlist")!;
  for (const [operation, title] of [["list", "正在查询自选股"], ["remove", "正在移除自选股"], ["add", "正在添加自选股"]]) {
    operationId = "first-turn";
    const pending = tool.execute({ operation, items: [{ query: "private query" }] }, undefined, "pi-call");
    operationId = "next-turn";
    await pending;
    assert.equal(events.length, 2);
    for (const step of events.splice(0)) {
      assert.equal(step.operationId, "first-turn");
      assert.equal(step.callId, "pi-call");
      assert.equal(step.title, title);
      assert.equal(step.analysis, undefined);
    }
  }
});

test("read-only restrictions and invalid data never claim a mutation or trigger analysis", async () => {
  const chat = chatWithoutPortfolio(undefined, { visuals: new TurnVisuals("test", async () => ({})) });
  await chat.run("manage_watchlist", { operation: "add", items: [{ ticker: "TEST" }] });
  await chat.run("manage_risk_guardrails", { operation: "apply", kind: "macro_hy_oas_above", threshold: 410 });
  assert.deepEqual(chat.progress, ["running", "error", "running", "error"]);
  for (const { step } of chat.events) {
    assert.equal(step?.title, "正在检查请求");
    assert.equal(step.analysis, undefined);
  }
});

test("analysis uses data presence and trusted metric names, including zero-valued observations", () => {
  function result(ticker: string, value: string | null, metric = "gross_margin") {
    return { ticker, status: "ready", series: [{ metric, available: true, points: [{ value }] }] };
  }
  const report = (...financials: unknown[]) =>
    toolOutcome("read_company_research", JSON.stringify({ financials })).analysis;
  assert.equal(report(result("TEST", null)), undefined);
  assert.equal(report(result("TEST", "0"), result("PEER", null))?.title, "正在分析 TEST 毛利率");
  assert.equal(report(result("TEST", "0"), result("PEER", "2"))?.title, "正在对比毛利率");
  assert.equal(report(result("not-a-symbol", "2", "private message"))?.title, "正在分析财务数据");
  assert.equal(toolOutcome("read_macro_monitor", '{"available":false,"seriesDetail":{}}').analysis, undefined);
  assert.equal(toolOutcome("manage_risk_guardrails", '{"evaluations":[{"observedValue":null}]}').analysis, undefined);
  assert.equal(toolOutcome("manage_risk_guardrails", '{"evaluations":[{"observedValue":0}]}').analysis?.title, "正在分析风控检查结果");
  assert.equal(toolOutcome("web_search", '{"query":"private","hits":[]}').analysis, undefined);
  assert.equal(toolOutcome("web_search", '{"hits":[{"title":"private"}]}').analysis?.title, "正在筛选搜索结果");
  assert.equal(toolOutcome("web_fetch", '{"content":"<untrusted_web_content></untrusted_web_content>"}').analysis, undefined);
  assert.equal(toolOutcome("read_sec_filing", '{"ticker":"TEST","excerpts":[{"text":"private"}]}').analysis?.title, "正在分析 TEST 申报原文");
  assert.equal(toolOutcome("read_sec_filing", '{"ticker":"TEST","excerpts":[{},{"text":" "}]}').analysis, undefined);
  assert.equal(toolOutcome("read_research_report", '{"bodyMarkdown":" ","valuationDrivers":{"drivers":[]}}').analysis, undefined);
  assert.equal(toolOutcome("read_research_report", '{"publication":{"ticker":"TEST","summary":"private"}}').analysis?.title, "正在分析 TEST 研报摘要");
  assert.deepEqual(toolOutcome("get_portfolio_snapshot", '{"error":"private"}'), { failed: true });
});

test("company and macro progress requires observations in actual tool payloads", () => {
  const company = (data: unknown) => toolOutcome("read_company_research", JSON.stringify(data)).analysis?.title;
  const macro = (data: object) => toolOutcome("read_macro_monitor", JSON.stringify({ available: true, ...data })).analysis?.title;
  const financials = (value: unknown) => [{ ticker: "TEST", status: "ready",
    series: [{ available: true, metric: "total_revenue", points: [{ value }] }] }];
  for (const value of [null, " ", "NaN", "Infinity", "1e700", false, {}]) {
    assert.equal(company({ financials: financials(value) }), undefined);
  }
  assert.equal(company({ financials: financials(0) }), "正在分析 TEST 营收");
  assert.equal(company({ events: { recent: [] } }), undefined);
  assert.equal(company({ events: { recent: [{ form: "8-K" }] } }), "正在分析公司动态");
  const valuation = { prices: { base: 10 } };
  assert.equal(company({ valuation, valuationStatus: "unavailable" }), undefined);
  assert.equal(company({ valuation, valuationStatus: "ready" }), "正在分析估值资料");
  assert.equal(macro({ yieldCurveAnalysis: { spreads: [{ spreadBps: null }] }, seriesDetail: { points: [] },
    valuationPack: { discountAnchors: { impliedErp: 4.5 } }, signals: [{ metrics: [{ value: "—" }] }] }), undefined);
  assert.equal(macro({ seriesDetail: { points: [{ value: 0 }] } }), "正在分析宏观指标");
  assert.equal(macro({ yields: [{ yieldPct: 0 }] }), "正在分析收益率曲线");
  assert.equal(macro({ observations: [{ values: [null] }] }), undefined);
  assert.equal(macro({ observations: [{ label: "2026-12-01", values: [0] }] }), "正在分析宏观指标");
  assert.equal(macro({ seriesId: "macro_us_ust_10y", title: "private", observations: [{ values: [0] }] }), "正在分析美债 10 年期收益率");
  assert.equal(macro({ seriesDetail: { series: { seriesId: "private" }, points: [{ value: 0 }] } }), "正在分析宏观指标");
  assert.equal(macro({ signals: [{ metrics: [{ value: "4.1%" }] }] }), "正在分析宏观信号");
  const header = "web_fetch: https://example.test · 200 · text/html → markdown\n";
  const page = "<untrusted_web_content>\n# Example\n</untrusted_web_content>";
  assert.equal(toolOutcome("web_fetch", JSON.stringify({ content: page })).analysis?.title, "正在分析网页资料");
  assert.equal(toolOutcome("web_fetch", header + page).analysis?.title, "正在分析网页资料");
  assert.equal(toolOutcome("web_fetch", header + page.replace("# Example", "")).analysis, undefined);
});

test("scheduled tasks preserve call ID and uninstrumented callers retain paired legacy events", async () => {
  const calls: string[] = [];
  const events: Parameters<UserAgentToolContext["onToolProgress"]>[] = [];
  const tool = buildUserAgentTools({
    reportsProgress: false,
    operationId: "test-turn",
    manageScheduledTask: async (_input, _signal, callId) => { calls.push(callId!); return { tasks: [] }; },
    onToolProgress(...event) { events.push(event); },
  } as UserAgentToolContext).find(t => t.name === "manage_scheduled_task")!;
  assert.deepEqual(JSON.parse(await tool.execute({ operation: "list" }, undefined, "pi-actual")), { tasks: [] });
  await tool.execute({ operation: "unrecognized" });
  assert.deepEqual(calls, ["pi-actual"]);
  assert.deepEqual(events.map(e => e[2]), ["running", "done", "running", "error"]);
  assert.ok(events.every(e => e[4] === undefined));
});
