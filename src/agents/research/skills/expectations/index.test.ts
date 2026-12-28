import assert from "node:assert/strict";
import test from "node:test";
import { getResearchSkill } from "../registry.ts";
import { buildFallbackPlan } from "../../planner.ts";
import { buildDefaultSkillConfig } from "../../store/skills.ts";
import type { FrozenSnapshot } from "./snapshot.ts";

const base: FrozenSnapshot = {
  ticker: "DEMO", name: "示例公司", currency: "USD", asOf: "2026-11-06T23:00:00Z",
  quote: {
    symbol: "DEMO", currency: "USD", price: 54, day: "2026-11-06", low: 49, high: 56,
    count: 3, startDay: "2026-11-04", url: "https://example.test/prices",
  },
  closes: [{ date: "2026-11-04", close: 49 }, { date: "2026-11-05", close: 56 }, { date: "2026-11-06", close: 54 }],
  financials: "periodEnd,currency,revenue\n2026-09-30,USD,12345", filings: [],
  prior: { id: "prior", publishedAt: "2026-10-20", watch: "验收是否如期完成？" },
  context: "上期财报提到项目进度。",
};

async function prepare(snapshot: FrozenSnapshot) {
  const skill = getResearchSkill("expectations");
  return skill.prepareWorkspace({} as never, {
    ticker: "demo", objective: "当前股价计入了什么预期？", referenceInputs: [], runId: "research",
    journal: {
      get: key => key === "snapshot" ? JSON.stringify(snapshot) : null,
      putOnce: () => { throw new Error("cannot replace input during recovery"); },
    },
    restoring: true,
  });
}

test("planning and writing both start with price, history and prior research available", async () => {
  const prepared = await prepare(base);
  assert.match(prepared.contextSummary, /54 USD/);
  assert.match(prepared.contextSummary, /49–56 USD/);
  assert.match(prepared.contextSummary, /验收是否如期完成/);
  const files = new Map(prepared.workspaceFiles.map(f => [f.path, String(f.content)]));
  const market = JSON.parse(files.get("/workspace/in/market.json")!);
  assert.deepEqual(market.quote, base.quote);
  assert.deepEqual(market.closes, base.closes);
  assert.equal(market.asOf, base.asOf);
  assert.match(files.get("/workspace/in/research-context.md")!, /上期财报提到项目进度/);
  assert.equal(prepared.initialSources[0]?.url, base.quote?.url);
  assert.equal(prepared.dataAsOf, base.asOf);
  const defaults = buildDefaultSkillConfig({} as never, "expectations");
  assert.match(defaults.defaultObjective, /当前股价/);
  assert.match(defaults.instructionsMd, /report\.md/);
  assert.match(buildFallbackPlan("expectations", "DEMO", defaults.defaultObjective).items[0]!.goal, /收盘价/);
});

test("historical closes and simulated single quotes keep distinct provenance on recovery", async () => {
  const real = await prepare({ ...base, quote: { ...base.quote!, simulated: false } });
  assert.match(real.contextSummary, /Yahoo Finance 已收盘日线，共 3 个交易日/);
  assert.doesNotMatch(real.contextSummary, /模拟/);
  const example = await prepare({ ...base, quote: { ...base.quote!, simulated: true }, closes: [] });
  assert.match(example.contextSummary, /模拟报价/);
  assert.doesNotMatch(example.contextSummary, /收盘价区间/);
  assert.equal(example.initialSources.some(s => s.sourceType === "web"), false);
});

test("missing prices leave a research question, not an artificial price or a blocked task", async () => {
  const prepared = await prepare({ ...base, quote: null, closes: [], prior: null });
  assert.match(prepared.contextSummary, /查找带日期/);
  assert.equal(prepared.initialSources.some(s => s.sourceType === "web"), false);
  const market = JSON.parse(String(prepared.workspaceFiles.find(f => f.path.endsWith("/market.json"))!.content));
  assert.equal(market.quote, null);
  assert.deepEqual(market.closes, []);
});

test("a quoted capital-intensive business can start from capital sources without a valuation template", async () => {
  const capital = "原始资本结构 · 同期期末现金及融资租赁";
  const files = (await prepare({ ...base, capital })).workspaceFiles;
  assert.equal(files.find(f=>f.path.endsWith("/capital.md"))?.content,capital);
  assert.match((await prepare({ ...base, capital })).contextSummary,/融资租赁/);
  assert.equal((await prepare(base)).workspaceFiles.some(f=>f.path.endsWith("/capital.md")),false);
});
