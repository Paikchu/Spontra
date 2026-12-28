import test from "node:test";
import assert from "node:assert/strict";
import { calculate, type ModelCase } from "./calculator.ts";
import { draftHash, prepareDraft, checkLabels, type ReviewedModel, type Proposal } from "./model.ts";
import { sampleInputs } from "./test-fixture.ts";
import { renderValuation, valuationExplanation } from "./report.ts";
import { impliedHurdle, valuationScreen, type SourceState } from "./view.ts";

const enabled: SourceState = {
  businessId: "pub_business_DEMO_1",
  earningsId: null,
  accession: null,
  disclosedAt: null,
  financialChanged: 0,
  latestRun: "completed",
  lastStart: null,
};
const quote = { price: 18, currency: "USD", day: "2026-12-01", source: "https://example.test/close" };
const date = new Date("2026-12-02");
async function sample(configure?: (proposal: Proposal) => void): Promise<ReviewedModel> {
  const data = sampleInputs();
  configure?.(data.proposal);
  const d = await prepareDraft(data.proposal, data.basis, data.documents, null);
  return {
    ...d,
    schemaVersion: "valuation.v1",
    review: {
      digest: await draftHash(d),
      reviewedAt: d.basis.asOf,
      round: 1,
      checks: checkLabels.map((key) => ({ key, pass: true, reason: "核对原始资料" })),
    },
  };
}
test("reprice a locked forecast without changing any published value, with valid implied roots", async () => {
  const model = await sample();
  const { input, value } = model.scenarios.base;
  assert.equal(input.kind, "operating");
  for (const growth of [-0.04, 0.05, 0.18, 0.49]) {
    const target = calculate({ ...input, growth }, "dcf");
    const view = valuationScreen(model, enabled, { ...quote, price: target.price }, date);
    assert.ok(Math.abs(view.comparison!.required! - growth) < 1e-10);
    assert.equal(view.prices.base, value.price);
    assert.equal(view.comparison!.unit, "percent");
  }
  const negativeFirst = { ...input, capex: [0.6, 0.1, 0.1, 0.1, 0.1] };
  const shifted = calculate(negativeFirst, "dcf");
  assert.ok(Math.abs(impliedHurdle(negativeFirst, shifted, shifted.price).required! - 0.05) < 1e-10);
  const ambiguous = { ...input, capex: [0.1, 0.6, 0.1, 0.1, 0.1] };
  assert.equal(impliedHurdle(ambiguous, calculate(ambiguous, "dcf"), 20).required, null);
  assert.equal(impliedHurdle(input, value, 1e20).required, null);
});
test("residual income and SOTP reverse to their own operating condition", async () => {
  for (const roe of [-0.1, 0.03, 0.115, 0.36]) {
    const financial: ModelCase = {
      kind: "financial",
      roe,
      payout: [0.15, 0.2, 0.25, 0.3, 0.3],
      book: 200,
      shares: 10,
      discount: 0.11,
      perpetualGrowth: 0.02,
      terminalReturn: 0.14,
    };
    const v = calculate(financial, "residual");
    assert.ok(Math.abs(impliedHurdle(financial, v, v.price).required! - roe) < 1e-9);
  }
  const { input } = (await sample()).scenarios.base;
  assert.equal(input.kind, "operating");
  const split: ModelCase = {
    ...input,
    segments: [
      { name: "服务", metric: "evRevenue", growth: 0.1, revenue: 500, multiple: 3 },
      { name: "销售", metric: "evRevenue", growth: 0, revenue: 500, multiple: 2 },
    ],
  };
  const v = calculate(split, "sotp");
  assert.ok(Math.abs(impliedHurdle(split, v, v.price).required! - 1050) < 1e-8);
});
test("stale, missing and mismatched prices never produce relative valuations", async () => {
  const model = await sample();
  for (const q of [
    null,
    { ...quote, currency: "EUR" },
    { ...quote, day: "2025-10-01" },
    { ...quote, day: "2026-12-03" },
    { ...quote, price: 0 },
  ]) {
    assert.equal(valuationScreen(model, enabled, q, date).comparison, null);
  }
  for (const patch of [
    { financialChanged: 1 },
    { businessId: "changed" },
    { earningsId: "other" },
    { disclosedAt: "2026-12-01T21:15:00Z" },
  ]) {
    const view = valuationScreen(model, { ...enabled, ...patch }, quote, date);
    assert.equal(view.state, "pending");
    assert.equal(view.comparison, null);
  }
  const failed = valuationScreen(
    model,
    { ...enabled, latestRun: "failed", lastStart: "2026-12-01T22:00:00Z" },
    quote,
    date,
  );
  assert.equal(failed.state, "failed");
  assert.equal(failed.comparison, null);
  assert.equal(valuationScreen(model, null, quote, date).state, "historical");
  assert.equal(valuationScreen(model, enabled, quote, new Date("2027-04-01")).state, "expired");
});

test("an after-hours announcement needs a later completed quote even after the model is reviewed", async () => {
  const model = await sample();
  const released = "2026-12-01T18:30:00.000Z";
  model.basis.disclosure = { accession: "new", publishedAt: released, needsCheck: false };
  const state = { ...enabled, disclosedAt: released, accession: "new" };
  assert.equal(valuationScreen(model, state, quote, date).comparison, null);
  assert.equal(valuationScreen(model, state, { ...quote, closedAt: "2026-12-01T18:00:00Z" }, date).comparison, null);
  assert.ok(valuationScreen(model, state, { ...quote, closedAt: "2026-12-01T21:00:00Z" }, date).comparison);
  assert.ok(valuationScreen(model, state, { ...quote, day: "2026-12-02" }, date).comparison);
  assert.equal(valuationScreen(model, { ...state, accession: "late revision" }, quote, date).state, "pending");
});

test("each scenario re-solves the operating hurdle and price parity is computed only inside the supported range", async () => {
  const model = await sample((p) => {
    p.analysis = [
      { id: "margin", driver: 1, reason: "折扣影响营业利润" },
      { id: "discount", driver: 1, reason: "检验远期回款对折现的敏感程度" },
    ];
    p.bear.terminal!.discount = 0.115;
    p.bull.terminal!.discount = 0.09;
  });
  const before = JSON.stringify(model);
  const { input } = model.scenarios.base;
  assert.equal(input.kind, "operating");
  for (const [id, field, level] of [
    ["margin", "margin", 0.213],
    ["discount", "discount", 0.1035],
  ] as const) {
    const price: number = calculate({ ...input, [field]: level }, "dcf").price;
    const view = valuationScreen(model, enabled, { ...quote, price }, date);
    const parity = view.analysis.find((a) => a.id === id)!.parity!;
    assert.ok(Math.abs(parity.value - level) < 1e-7);
    assert.equal(view.comparison?.sensitivity.length, 3);
    for (const [i, k] of (["bear", "base", "bull"] as const).entries()) {
      const row = view.scenarios[i]!;
      const own = model.scenarios[k].input;
      assert.equal(own.kind, "operating");
      assert.ok(Math.abs(row.comparison!.reference - Number(own.growth)) < 1e-9);
      assert.ok(Math.abs(calculate({ ...own, growth: row.comparison!.required! }, "dcf").price - price) < 1e-6);
      assert.equal(row.relative, row.price / price - 1);
    }
  }
  const far = valuationScreen(model, enabled, { ...quote, price: 1e6 }, date);
  assert.ok(far.analysis.every((a) => !a.parity));
  for (const state of [
    { ...enabled, businessId: "stale" },
    { ...enabled, financialChanged: 1 },
  ]) {
    const view = valuationScreen(model, state, { ...quote, price: model.scenarios.base.value.price }, date);
    assert.ok(view.analysis.every((a) => !a.parity));
    assert.ok(view.scenarios.every((s) => s.comparison === null && s.relative === null));
  }
  assert.equal(before, JSON.stringify(model));
});
test("an archived report without components and a deliberate empty selection both keep the fixed analysis", async () => {
  for (const model of [
    await sample(),
    await sample((p) => {
      p.analysis = [];
    }),
  ]) {
    const screen = valuationScreen(model, null, quote, date);
    assert.deepEqual(screen.analysis, []);
    assert.equal(screen.scenarios.length, 3);
    assert.ok(screen.comparison);
    assert.equal(screen.previousPublishedAt, null);
    assert.equal(screen.attribution, null);
  }
});

test("reader explanations translate model fields without rewriting a reviewed draft or an English source", async () => {
  const model = await sample(p => {
    p.risks = "缺乏可比数据，交叉验证为null。已在interest与shareGrowth中反映。";
    p.capitalNote = "负债以外另扣otherClaims，加回nonOperatingAssets。原文 net interest income。";
    p.selection.reason = "估值区间依据经营情景，crossCheck 留空。";
  });
  const original = JSON.stringify(model);
  const view = valuationScreen(model, enabled, quote, date);
  const body = renderValuation(model);
  assert.equal(view.risks, "缺乏可比数据，交叉验证未提供。已在利息费用与稀释股数增速中反映。");
  assert.ok(view.reason.includes("辅助估值"));
  const link = "https://example.test/data/shareGrowth";
  assert.equal(valuationExplanation(link), link);
  assert.equal(valuationExplanation("null hypothesis"), "null hypothesis");
  assert.equal(valuationExplanation("本期capex增加三百万"), "本期资本开支增加三百万");
  assert.ok(body.includes(view.risks));
  assert.ok(body.includes("负债以外另扣其他扣减项，加回非经营性资产。原文 net interest income。"));
  assert.equal(JSON.stringify(model), original);
});
