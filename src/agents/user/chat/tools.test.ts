import assert from "node:assert/strict";
import { test } from "node:test";
import { publishedResearchFixture } from "../../../interface/services/research.test-fixture.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { UserAgentCard, UserRiskGuardrail } from "./contract.ts";
import { TurnVisuals } from "./visual-layout.ts";
import { buildUserAgentTools, type UserAgentToolContext } from "./tools.ts";

function chatWithoutPortfolio(env = {} as AnalysisEnv, display: Pick<UserAgentToolContext, "visuals" | "textOnly"> = {}) {
  const rules = new Map<string, UserRiskGuardrail>();
  const cards: UserAgentCard[] = [];
  const progress: string[] = [];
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
    onToolProgress: (_name, _label, state) => progress.push(state),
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
  return { tools, run, cards, progress, rules, portfolioReads: () => portfolioReads };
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
