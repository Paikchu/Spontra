import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test, { type TestContext } from "node:test";
import type { AnalysisEnv } from "../../../operations.ts";
import type { PortfolioDashboardResponse } from "../portfolio-risk/index.ts";
import type { MacroSignalCard } from "./contract.ts";
import { ensureInvestmentTheses, handleThesisCommand, readInvestmentThesis } from "./investment-thesis.ts";
import { companyPositions, reviewCompanyBatch, summarizeCompanies, type CompanyPosition } from "./macro-company.ts";
import type { MacroCompanyEvidence } from "./macro-evidence.ts";
import {
  discardReview, enqueueReview, ensureReviews, finishReview, loadReview, reviewNextBatch, stalledReviews,
  type MacroDraft,
} from "./macro-review.ts";

const env = { DEEPSEEK_API_KEY: "fixture" } as AnalysisEnv;
const asOf = "2026-12-26T10:00:00.000Z";
const reason = "公司可用自有现金完成扩产";
const quote = "A substantial portion of our debt bears floating interest rates.";
const holding = (ticker: string): CompanyPosition => ({ ticker, weightPct: 10, legs: ["多头股票"] });
const card = {
  cardId: "first", category: "real_rates", severity: "alert", transition: "new",
  asOf: asOf.slice(0, 10), metrics: [{ labelZh: "实际利率", labelEn: "Real rate", value: "2.4%" }],
  portfolioImpact: "sensitive-amount", title: "sensitive-custom-label",
} as MacroSignalCard;
const draft: MacroDraft = {
  eventKey: "rate-event", category: "macro_signal", title: "实际利率预警", severity: "watch",
  summary: "压力测试", bubbles: [], cards: [card],
};
const request = {
  asOf, runId: "test", userHash: "test-hash", holdings: [holding("ALFA")], cards: [card],
};
const answer = (ticker: string) => ({
  ticker, evidence: quote, earnings: "浮息债务可能增加利息支出，压低净利润。",
  valuation: "融资成本和折现率上升可能压低估值。", thesis: "依靠自有现金扩产的假设需要复核。",
  thesisVerdict: "削弱", watch: "看经营现金流能否覆盖资本支出。",
});
async function evidence(_env: AnalysisEnv, ticker: string): Promise<MacroCompanyEvidence> {
  return {
    ticker, asOf, status: "current", gaps: [],
    latestFiling: { form: "10-Q", accessionNumber: "test", reportDate: "2026-09-30", filingDate: "2026-11-01",
      acceptedAt: null, items: "", documentUrl: "https://example.org/report", excerpt: quote },
    latestUpdate: null, business: null, earnings: null,
  };
}

function dbFor(t: TestContext) {
  const raw = new DatabaseSync(":memory:");
  t.after(() => raw.close());
  const db = { exec: (q: string, ...values: SQLInputValue[]) => {
    const rows = raw.prepare(q).all(...values);
    return { toArray: () => rows };
  } } as unknown as SqlStorage;
  ensureInvestmentTheses(db);
  ensureReviews(db);
  return db;
}

test("a private thesis requires an explicit command, is time-bound and can be deleted", (t) => {
  const db = dbFor(t);
  assert.equal(handleThesisCommand(db, "你觉得记录投资逻辑 TEST 有必要吗？", asOf), null);
  assert.match(handleThesisCommand(db, "记录投资逻辑 test-b " + reason, asOf)!, /已记录/);
  assert.equal(readInvestmentThesis(db, "TEST.B", "2026-12-25T00:00:00.000Z"), null);
  assert.equal(readInvestmentThesis(dbFor(t), "TEST.B", asOf), null);
  assert.match(handleThesisCommand(db, "查看投资逻辑 TEST.B", asOf)!, new RegExp(reason));
  assert.equal(handleThesisCommand(db, "删除投资逻辑 TEST.B 吗", asOf), null);
  assert.match(handleThesisCommand(db, "删除投资逻辑 TEST.B", asOf)!, /已删除/);
  assert.equal(readInvestmentThesis(db, "TEST.B", asOf), null);
});

test("groups all actual issuer legs and never uses ETF, watchlist, simulated, partial or stale data as a company holding", () => {
  const pos = { ticker: "ALFA", assetType: "equity", quantity: 10, price: 2, estimatedBaseMarketValue: 20 };
  const dashboard = {
    accounts: [], configured: true, partialFailures: [],
    snapshot: { status: "ready", exposure: { netEquity: 100 }, fxFallbackCurrencies: [], positions: [
      pos, { ...pos, accountId: "b", quantity: -2, estimatedBaseMarketValue: -4 },
      { ...pos, assetType: "option", optionDetails: { underlyingTicker: "ALFA", optionType: "put" }, estimatedBaseMarketValue: 1 },
      { ...pos, assetType: "option", optionDetails: { underlyingTicker: "BETA", optionType: "call" } },
      { ...pos, assetType: "etf", ticker: "FUND" }, { ...pos, assetType: "bond" },
      { ...pos, ticker: "CASH", cashEquivalent: true },
    ] },
  } as unknown as PortfolioDashboardResponse;
  const positions = companyPositions(dashboard);
  assert.deepEqual(positions.map((p) => [p.ticker, p.weightPct]), [["BETA", 20], ["ALFA", 17]]);
  assert.deepEqual(positions[1]?.legs, ["多头股票", "空头股票", "多头看跌期权"]);
  dashboard.snapshot!.fxFallbackCurrencies = ["EUR"];
  assert.equal(companyPositions(dashboard)[0]?.weightPct, null);
  assert.deepEqual(companyPositions({ ...dashboard, cache: { stale: true } as never }), []);
  assert.deepEqual(companyPositions({ ...dashboard, accounts: [{ isPaper: true } as never] }), []);
  assert.deepEqual(companyPositions({ ...dashboard, partialFailures: [{ scope: "positions" } as never] }), []);
  assert.deepEqual(companyPositions(null), []);
});

test("model receives only event facts, leg directions, weights and the correct prior baseline", async () => {
  let payload = "";
  const rows = await reviewCompanyBatch(env, { ...request, holdings: [holding("ALFA"), holding("BETA"), holding("THIRD")] },
    (ticker) => ticker === "ALFA" ? { text: reason, recordedAt: asOf } : null, {
      evidence: async (env, ticker) => ({ ...await evidence(env, ticker),
        business: ticker === "THIRD" ? null : { title: "业务研究", excerpt: "行业需求稳定", dataAsOf: asOf,
          publicationId: "id", publishedAt: "2026-10-12T00:00:00Z", accessionNumber: null } }),
      model: async (_env, _fetcher, stage, _system, body, _model, _budget, tuning) => {
        payload = JSON.stringify(body);
        assert.equal(stage, "user-briefing-macro-companies");
        assert.equal(tuning?.userHash, request.userHash);
        return { companies: [answer("BETA"), answer("THIRD"), answer("ALFA")] };
      },
    });
  assert.doesNotMatch(payload, /sensitive|test-hash|DEEPSEEK/);
  assert.match(payload, /2.4%/);
  assert.match(payload, new RegExp(reason));
  assert.match(rows[0]!.thesis, /个人记录.*削弱/);
  assert.match(rows[1]!.thesis, /站内业务研报 2026-10-12/);
  assert.match(rows[2]!.thesis, /未记录/);
  assert.equal(rows[0]!.sourceUrl, "https://example.org/report");
  assert.equal(rows[0]!.evidence, quote);
  assert.equal(rows[0]!.earnings, answer("ALFA").earnings);
  assert.equal(rows[0]!.valuation, answer("ALFA").valuation);
  assert.equal(rows[0]!.watch, answer("ALFA").watch);
  assert.match(summarizeCompanies(rows).summary, /3\/3.*ALFA/);
});

test("rejects mismatched, duplicate, invented or unsupported company results independently", async () => {
  const holdings = ["GOOD", "SWAP", "DUP", "GUESS"].map(holding);
  const results = await reviewCompanyBatch(env, { ...request, holdings }, () => null, {
    evidence, model: async () => ({ companies: [
      answer("GOOD"), { ...answer("SWAP"), evidence: "bad quote from another company" },
      answer("DUP"), answer("DUP"), { ...answer("GUESS"), valuation: "目标价 98765.43 元" },
    ] }),
  });
  assert.deepEqual(results.map((r) => r.status), ["analyzed", "unavailable", "unavailable", "unavailable"]);
  assert.doesNotMatch(JSON.stringify(results), /98765|bad quote/);
  const noFacts = await reviewCompanyBatch(env, request, () => null, {
    evidence: async (env, ticker) => ({ ...await evidence(env, ticker), latestFiling: null, status: "missing" }),
    model: async () => assert.fail("unavailable reports should never invoke inference"),
  });
  assert.equal(noFacts[0]!.earnings, "没有与最新申报匹配的财报数据或研报。");
  const failure = await reviewCompanyBatch(env, request, () => null, {
    evidence, model: async () => { throw new Error("private provider error"); },
  });
  assert.equal(failure[0]?.status, "unavailable");
  for (const result of [...results.slice(1), ...noFacts, ...failure]) {
    assert.equal(result.valuation, "");
    assert.equal(result.thesis, "");
    assert.equal(result.watch, "");
    assert.ok(result.earnings.length > 0);
  }
  assert.equal(summarizeCompanies(failure).summary, "已核对 0/1 家持仓公司。");
  assert.doesNotMatch(JSON.stringify(failure), /private provider/);
});

test("recoverable four-issuer batches cover a portfolio beyond the card limit, suppress replay and keep partial results", async (t) => {
  const db = dbFor(t);
  const holdings = Array.from({ length: 9 }, (_, i) => holding("TEST" + i));
  const plan = { draft, userId: "owner", asOf, holdings };
  const cursor = enqueueReview(db, plan)!;
  assert.ok(cursor);
  assert.equal(enqueueReview(db, plan), null);
  assert.equal(stalledReviews(db, Date.parse(asOf) + 240000).length, 1);
  const batches: number[] = [];
  let current = cursor;
  for (let i = 0; i < 3; i++) {
    const job = loadReview(db, current)!;
    assert.equal(job.draft.cards[0]!.companyAnalysis, undefined);
    const next = await reviewNextBatch(db, current, job, env, "owner-hash", async (env, input, read) => {
      batches.push(input.holdings.length);
      if (i === 1) throw new Error("mock source timeout");
      return reviewCompanyBatch(env, input, read, {
        evidence, model: async () => ({ companies: input.holdings.map((h) => answer(h.ticker)) }),
      });
    });
    assert.ok(next);
    assert.equal(loadReview(db, current), null);
    current = next;
  }
  assert.deepEqual(batches, [4, 4, 1]);
  const final = finishReview(loadReview(db, current)!);
  const analysis = final.cards[0]!.companyAnalysis!;
  assert.equal(analysis.companies.length, 9);
  assert.match(final.summary, /5\/9/);
  assert.equal(analysis.companies.at(-1)?.ticker, "TEST8");
  assert.equal(final.cards[0]!.portfolioImpact, card.portfolioImpact);
  discardReview(db, current);
  assert.equal(loadReview(db, current), null);
});

test("a pending older review publishes verified analysis without stored commentary", async () => {
  const companies = await reviewCompanyBatch(env, request, () => null, {
    evidence, model: async () => ({ companies: [answer("ALFA")] }),
  });
  const old = "旧版解读样本";
  const pending = {
    ...draft, title: old, summary: old, bubbles: [{ bubbleId: "old", text: old }],
    cards: [{ ...card, badge: "美债利率", title: old, whatItMeans: old, portfolioImpact: old,
      valuationImpact: old, affectedHoldings: [], suggestedFollowUps: [old] }],
  };
  const result = finishReview({ draft: pending, userId: "owner", asOf, holdings: request.holdings, companies });
  assert.doesNotMatch(JSON.stringify(result), new RegExp(old));
  assert.match(result.title, /实际利率 2.4%/);
  assert.equal(result.cards[0]?.companyAnalysis?.companies[0]?.earnings, answer("ALFA").earnings);
  assert.equal(pending.title, old);
});

test("rechecks portfolio permission before sending a paid request and validates the streamed JSON envelope", async () => {
  let calls = 0;
  const fetcher: typeof fetch = async (_url, init) => {
    calls++;
    const raw = JSON.stringify({ companies: [answer("ALFA")] });
    const request = JSON.parse(String(init?.body));
    assert.ok(request.stream);
    const chunk = { choices: [{ delta: { content: raw }, index: 0, finish_reason: "stop" }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  };
  const revoked = await reviewCompanyBatch(env, { ...request, stillAuthorized: () => false },
    () => null, { evidence, fetcher });
  assert.equal(revoked[0]!.status, "unavailable");
  assert.equal(calls, 0);
  const active = await reviewCompanyBatch(env, { ...request, stillAuthorized: () => true },
    () => null, { evidence, fetcher });
  assert.equal(calls, 1);
  assert.equal(active[0]!.status, "analyzed");
  assert.equal(active[0]!.evidence, quote);
});

test("filing review uses the portfolio-risk route even when a different chat briefing model is explicitly pinned", async () => {
  const configured = {
    ...env,
    AI_TOOL_SETTINGS: JSON.stringify({
      "user-briefing": { providerId: "openrouter-muse", model: "meta/muse-ember-1.1:free" },
      "portfolio-risk": { providerId: "deepseek", model: "deepseek-flash" },
    }),
  };
  const calls: string[] = [];
  const rows = await reviewCompanyBatch(configured, request, () => null, {
    evidence, model: async (_env, _fetch, _stage, _prompt, _payload, model, _limit, options) => {
      calls.push([options?.providerId, model, options?.kind].join("/"));
      return { companies: [answer("ALFA")] };
    },
  });
  assert.deepEqual(calls, ["deepseek/deepseek-flash/user-briefing"]);
  assert.equal(rows[0]!.status, "analyzed");
});

test("reviewCompanyBatch fails closed and skips LLM calls when userId lacks active AI consent", async () => {
  let modelCalls = 0;
  const rows = await reviewCompanyBatch(
    env,
    { ...request, userId: "usr_without_consent" },
    () => null,
    {
      evidence,
      model: async () => {
        modelCalls += 1;
        return { companies: [answer("ALFA")] };
      },
    },
  );
  assert.equal(modelCalls, 0);
  assert.equal(rows[0]!.status, "unavailable");
  assert.match(rows[0]!.earnings, /未开启第三方 AI 数据共享/);
});
