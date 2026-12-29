import assert from "node:assert/strict";
import { test } from "node:test";
import { publishedResearchFixture } from "../../../interface/services/research.test-fixture.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { UserAgentCard, UserRiskGuardrail } from "./contract.ts";
import { buildUserAgentTools } from "./tools.ts";

function chatWithoutPortfolio(env = {} as AnalysisEnv) {
  const rules = new Map<string, UserRiskGuardrail>();
  const cards: UserAgentCard[] = [];
  const progress: string[] = [];
  let portfolioReads = 0;
  const tools = buildUserAgentTools({
    env,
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
  return { run, cards, progress, rules, portfolioReads: () => portfolioReads };
}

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
  assert.equal(chat.rules.size, 0);
  const saved = await chat.run(tool, { ...rule, operation: "apply" });
  assert.equal(saved.applied, true);
  assert.equal(chat.rules.size, 1);
  const list = await chat.run(tool, { operation: "list" });
  assert.equal(list.guardrails[0].threshold, rule.threshold);
  const deleted = await chat.run(tool, { operation: "delete", ruleId: saved.guardrail.ruleId });
  assert.equal(deleted.removed, true);
  assert.equal(chat.rules.size, 0);
  assert.equal(chat.portfolioReads(), 0);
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

test("web tools return a configuration error when no DeepSeek key is available", async () => {
  const chat = chatWithoutPortfolio();
  assert.match((await chat.run("web_search", { query: "earnings" })).error, /not configured/);
  assert.match((await chat.run("web_fetch", { url: "https://example.test/news" })).error, /not configured/);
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
