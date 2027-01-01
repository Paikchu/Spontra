import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { initializeRequestMeter, readMeterStatus } from "../../../../ai/pi/request-budget.ts";
import { SecModelOutputError } from "../../../../ai/model-stream.ts";
import { buildDefaultSkillConfig } from "../../store/skills.ts";
import { valuationSkill } from "./index.ts";
import { checkLabels, draftHash, prepareDraft, type Draft, type Proposal } from "./model.ts";
import { sampleInputs } from "./test-fixture.ts";
import { approveDraft, nextValuationRound, reviewLimit, reviewValuation, parseChecks, revisionFigures } from "./review.ts";
import { renderValuation } from "./report.ts";
import { decodeModel, encodeModel, isReviewedModel } from "./publication.ts";
import { trailingYear } from "./snapshot.ts";
import { valuationScreen } from "./view.ts";
import { calculate } from "./calculator.ts";
import { sha256 } from "../../../../lib/sha256.ts";

const inputs = () => sampleInputs();
const compile = async ({ proposal, basis, documents }: ReturnType<typeof inputs>) =>
  prepareDraft(proposal, basis, documents, null);
const checks = checkLabels.map((key) => ({ key, pass: true, reason: "已核对原始资料" }));

test("sum four consecutive quarters only, no mixed units, annualization or lookahead", () => {
  const csv = [
    "periodStart,periodEnd,currency,revenue,netIncome,statementSources",
    "2026-07-01,2026-09-30,USD,25,10,x",
    "2026-04-01,2026-06-30,USD,24,11,y",
    "2026-01-01,2026-03-31,USD,23,9,z",
    "2025-10-01,2025-12-31,USD,22,8,a",
  ].join("\n");
  const year = (s: string, now = "2026-10-04") => trailingYear(s, "USD", now);
  assert.equal(year(csv).revenue, 94);
  for (const s of [csv.slice(0, csv.lastIndexOf("\n")), csv.replace("USD", "EUR"), csv.replace("06-30", "06-29")])
    assert.throws(() => year(s));
  assert.throws(() => year(csv, "2026-09-25"));
  assert.throws(() => year(csv, "2027-09-25"));
  assert.equal(year(csv.replace("USD,24", "USD,NA")).revenue, null);
});

test("recover only the sealed basis. The author cannot see the prior price or estimates", async () => {
  const { basis, documents } = inputs();
  const content = JSON.stringify({
    basis,
    documents,
    filings: [],
    previous: { publicationId: "never-mount", price: 9876 },
  });
  const prepare = (json: string | null) =>
    valuationSkill.prepareWorkspace({} as never, {
      ticker: "DEMO",
      objective: "估值",
      runId: "sample",
      referenceInputs: [],
      restoring: true,
      journal: {
        get: (k) => (k === "valuation" ? json : null),
        putOnce: () => assert.fail("cannot refresh the evidence on resume"),
      },
    });
  const result = await prepare(content);
  assert.ok(result.workspaceFiles.find((f) => f.path === "/workspace/in/business.json"));
  assert.doesNotMatch(JSON.stringify(result.workspaceFiles) + result.contextSummary, /never-mount|9876|market\.json/);
  assert.match(result.contextSummary, /客户续约保持稳定/);
  assert.match(result.contextSummary, /2 · 仅限 watch/);
  await assert.rejects(prepare(null));
  await assert.rejects(prepare(content.replace("DEMO", "OTHER")));
});

test("invalid anchors, repeated drivers, unsupported assumptions, bad units and misordered outcomes fail closed", async () => {
  for (const modify of [
    (p: Proposal) => (p.currency = "EUR"),
    (p: Proposal) => (p.shares[0]!.scale = 1000),
    (p: Proposal) => (p.dilutedShares!.amount = 22),
    (p: Proposal) => (p.bridge!.debt = []),
    (p: Proposal) => (p.bridge!.cash = p.bridge!.debt),
    (p: Proposal) => (p.drivers[1]!.field = "margin"),
    (p: Proposal) => (p.drivers[1]!.id = 1),
    (p: Proposal) => (p.drivers[0]!.field = "payout"),
    (p: Proposal) => p.assumptions.pop(),
    (p: Proposal) => (p.assumptions[0]!.evidence[0]!.quote = "捏造的引文没有出现在原文"),
    (p: Proposal) => (p.base = p.bear = p.bull),
    (p: Proposal) => (p.bear = p.bull),
    (p: Proposal) => (p.base.terminal!.discount = 0.02),
    (p: Proposal) => (p.reviewAt = "2026-01-01"),
    (p: Proposal) => (p.selection.crossCheck = "dcf"),
    (p: Proposal) => Reflect.set(p, "targetPrice", 200),
  ]) {
    const data = inputs();
    modify(data.proposal);
    await assert.rejects(compile(data), String(modify));
  }
  const later = inputs();
  later.documents[0]!.date = "2030-12-31";
  await assert.rejects(compile(later));
  const wrong = inputs();
  wrong.basis.financialCompany = true;
  await assert.rejects(compile(wrong));
});

test("fixed peer evidence defines empirical quartiles, independent check and version deltas", async () => {
  const data = inputs();
  const p = data.proposal;
  p.selection.crossCheck = "pe";
  const samples = [18, 19, 20].map((value, i) => ({
    name: "peer" + i,
    date: "2026-11-03",
    value,
    sourceId: "peers",
    quote: "Issuer " + i + " forward PE " + value,
  }));
  data.documents.push({ id: "peers", title: "独立参照", text: samples.map((s) => s.quote).join("\n") });
  p.benchmarks = [{ metric: "pe", reason: "经营规模及风险相似", samples }];
  const d = await compile(data);
  assert.deepEqual(
    [d.scenarios.bear.check?.multiple, d.scenarios.base.check?.multiple, d.scenarios.bull.check?.multiple],
    [18.5, 19, 19.5],
  );
  const previous = {
    publicationId: "v1",
    version: 1,
    method: p.selection.primary,
    input: d.scenarios.base.input,
    currency: p.currency,
    periodEnd: p.periodEnd,
  };
  if ("growth" in p.base) p.base.growth = 0.07;
  const next = await prepareDraft(p, data.basis, data.documents, previous);
  assert.equal(next.attribution?.steps[0]?.label, "收入基数与增长");
  assert.equal(
    next.attribution!.steps.reduce((s, x) => s + x.impact, 0),
    next.attribution!.change,
  );
  const diff = await prepareDraft(p, data.basis, data.documents, { ...previous, method: "pe" });
  assert.equal(diff.attribution?.change, null);
  samples[1]!.date = "2031-01-01";
  await assert.rejects(compile(data));
});

test("verified investments add value without funding operating shortfalls or counting cash twice", async () => {
  const data = inputs();
  for (const key of ["bear","base","bull"] as const) {
    const scenario = data.proposal[key];
    if ("capex" in scenario) scenario.capex = [0.42, 0.1, 0.1, 0.1, 0.1];
  }
  const before = (await compile(data)).scenarios.base;
  assert.ok(before.value.fundingShortfall! > 0);
  const quote = "Equity investments at fair value | USD | 200";
  data.documents.find(d => d.id === "capital")!.text += "\n" + quote;
  data.proposal.bridge!.nonOperatingAssets = [{ sourceId: "capital", amount: 200, scale: 1, quote }];
  const next = await prepareDraft(data.proposal, data.basis, data.documents, {
    publicationId: "first", currency: "USD", version: 1, periodEnd: data.basis.periodEnd, method: "dcf", input: before.input,
  });
  const after = next.scenarios.base.value;
  assert.equal(after.enterprise, before.value.enterprise);
  assert.equal(after.fundingShortfall, before.value.fundingShortfall);
  assert.equal(after.netClaims, before.value.netClaims - 200);
  assert.ok(Math.abs(after.price - before.value.price - 2) < 1e-8);
  assert.equal(next.attribution?.steps.length, 1);
  data.proposal.bridge!.nonOperatingAssets = data.proposal.bridge!.cash;
  await assert.rejects(compile(data), /重复计入/);
});

test("a cold wake can finish an interrupted review but cannot publish, retry a verdict or exceed the limit", async () => {
  const draft = await compile(inputs());
  const digest = await draftHash(draft);
  const interrupted = { digest, round: 1, status: "started" as const, checks: [], tokens: 0, requests: 0, reviewedAt: "" };
  assert.equal(nextValuationRound(undefined, digest), 1);
  assert.equal(nextValuationRound(interrupted, digest), 2);
  await assert.rejects(approveDraft(draft, interrupted), /审查中断/);
  assert.equal(nextValuationRound({ ...interrupted, round: reviewLimit }, digest), null);
  assert.equal(nextValuationRound({ ...interrupted, status: "budget" }, "changed"), null);
  const verdict = { ...interrupted, status: "reviewed" as const, checks };
  assert.equal(nextValuationRound(verdict, digest), null);
  assert.equal(nextValuationRound(verdict, "changed"), 2);
});

test("independent reviewer is metered, completeness and final inputs are compulsory", async (t) => {
  const fixture = inputs();
  fixture.documents.push({ id: "financials", title: "单季", text: "periodEnd,revenue\n2026-09-30,250" });
  fixture.documents.push({ id: "ref-1", title: "无关材料", text: "unrelated-private-text" });
  fixture.proposal.analysis = [{ id: "margin", driver: 1, reason: "检验续约折扣对利润的影响" }];
  // Two overlapping quote windows and one far-away quote on the same source.
  fixture.documents.push({ id: "ref-overlap", title: "重叠原文", text: "A".repeat(350) + "第一项公开披露" + "B".repeat(50) + "第二项公开披露" + "C".repeat(800) + "第三项公开披露" + "D".repeat(350) });
  fixture.proposal.assumptions[0]!.evidence = [
    ...fixture.proposal.assumptions[0]!.evidence,
    ...["第一项公开披露", "第二项公开披露", "第三项公开披露"].map(quote => ({ sourceId: "ref-overlap", quote })),
  ];
  const draft = await compile(fixture);
  const figures = revisionFigures(draft);
  assert.match(figures, /base 年度盈利 .*FCFF .*最大资金缺口/);
  assert.ok(figures.includes(draft.scenarios.base.value.years.map(y => Math.round(y.fcff!)).join("、")));
  assert.ok(!figures.includes(String(draft.scenarios.base.value.price)));
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const sql = {
    exec(query: string, ...args: SQLInputValue[]) {
      const rows = db.prepare(query).all(...args);
      return { toArray: () => rows };
    },
  } as unknown as SqlStorage;
  initializeRequestMeter(sql);
  const opts = {
    env: {} as never,
    sql,
    draft,
    docs: fixture.documents,
    round: 1,
    runId: "case",
    skill: buildDefaultSkillConfig({} as never, "valuation"),
    remainingMs: 120000,
    cancelled: () => false,
  };
  const result = await reviewValuation(opts, async (_env, _fetch, stage, _system, payload, _model, _time, tuning) => {
    assert.equal(stage, "valuation-challenge");
    assert.match(JSON.stringify(payload), /Common shares outstanding/);
    assert.match(JSON.stringify(payload), /营业利润率与每股估值/);
    assert.match(JSON.stringify(payload), /2026-09-30,250/);
    assert.doesNotMatch(JSON.stringify(payload), /unrelated-private-text/);
    const excerpts = (payload as { evidence: { source: string; excerpt: string }[] }).evidence.filter(entry => entry.source === "ref-overlap");
    assert.equal(excerpts.length, 2);
    assert.equal(excerpts[0]!.excerpt, "A".repeat(340) + "第一项公开披露" + "B".repeat(50) + "第二项公开披露" + "C".repeat(340));
    assert.equal(excerpts[1]!.excerpt, "C".repeat(340) + "第三项公开披露" + "D".repeat(340));
    tuning!.onMetrics!({
      usage: { prompt_tokens: 90, completion_tokens: 21, prompt_tokens_details: { cached_tokens: 30 } },
    });
    return { checks };
  });
  assert.equal(result.tokens, 81);
  assert.equal(readMeterStatus(sql, "case", opts.skill.maxTokens).spent, 111);
  const caps: number[] = [];
  const timeouts: number[] = [];
  const retried = await reviewValuation({ ...opts, runId: "cut", remainingMs: 300_000 }, async (_env, _fetch, _stage, _system, _payload, _model, time, tuning) => {
    assert.ok(time !== undefined);
    timeouts.push(time);
    caps.push(tuning!.maxTokens!);
    const cut = caps.length === 1;
    tuning!.onMetrics!({ usage: { prompt_tokens: 90, completion_tokens: cut ? caps[0] : 21 },
      ...(cut ? { error: "output_token_limit" } : {}) });
    if (cut) throw new SecModelOutputError("output_token_limit", "truncated");
    return { checks };
  });
  assert.equal(retried.status, "reviewed");
  assert.equal(retried.requests, 2);
  assert.ok(caps[1]! > caps[0]!);
  assert.deepEqual(timeouts, [150_000, 225_000]);
  assert.equal(readMeterStatus(sql, "cut", opts.skill.maxTokens).spent, 201 + caps[0]!);
  let attempt = 0;
  const incomplete = await reviewValuation({ ...opts, runId: "incomplete" }, async () =>
    ({ checks: ++attempt === 1 ? checks.slice(0, 4) : checks }));
  assert.equal(incomplete.requests, 2);
  assert.equal(incomplete.status, "reviewed");
  const refusal = await reviewValuation({ ...opts, runId: "partial-refusal" }, async () =>
    ({ checks: [{ ...checks[0]!, pass: false }] }));
  assert.equal(refusal.requests, 1);
  await assert.rejects(approveDraft(draft, refusal));
  const stillMissing = await reviewValuation({ ...opts, runId: "short" }, async () =>
    ({ checks: checks.slice(0, 3) }));
  assert.equal(stillMissing.requests, 2);
  await assert.rejects(approveDraft(draft, stillMissing));
  assert.equal(parseChecks({ checks: checks.slice(0, 4) }), null);
  assert.equal(parseChecks({ checks: [checks[0], ...checks.slice(0, 4)] }), null);
  const declined = await reviewValuation(opts, async () => ({
    checks: checks.map((c) => ({ ...c, pass: c.key !== "capital" })),
  }));
  assert.equal(declined.requests, 1);
  await assert.rejects(approveDraft(draft, declined), /未解决/);
  const budget = await reviewValuation({ ...opts, remainingMs: 100 }, async () => assert.fail("no call"));
  assert.equal(budget.requests, 0);
  assert.equal(budget.budgetCause, "time");
  assert.ok(budget.inputBytes! > 0);
  await assert.rejects(approveDraft(draft, budget), /剩余时间不足/);
  const tokenBudget = await reviewValuation({ ...opts, runId: "token-budget", skill: { ...opts.skill, maxTokens: 1 } }, async () => assert.fail("no call"));
  assert.equal(tokenBudget.budgetCause, "tokens");
  const cancelled = await reviewValuation({ ...opts, runId: "cancel", cancelled: () => true }, async () => assert.fail("no call"));
  assert.equal(cancelled.budgetCause, "cancelled");
  const oversized = await reviewValuation({ ...opts, runId: "oversized", docs: fixture.documents.map(doc => doc.id === "financials" ? { ...doc, text: doc.text + "X".repeat(160_001) } : doc) }, async () => assert.fail("no call"));
  assert.equal(oversized.budgetCause, "input_size");
  const changed: Draft = structuredClone(draft);
  changed.scenarios.base.value.price++;
  await assert.rejects(approveDraft(changed, result));
  const altered = structuredClone(draft);
  altered.analysis![0]!.points[0]!.value++;
  await assert.rejects(approveDraft(altered, result));
  const reviewed = await approveDraft(draft, result);
  const body = renderValuation(reviewed);
  const id = { ticker: "DEMO", subjectKey: "valuation:DEMO", dataAsOf: draft.basis.asOf, body };
  assert.ok(await isReviewedModel(reviewed, id));
  const hash = await sha256(body),
    content = await encodeModel(reviewed, "pub-1", hash);
  assert.ok((await decodeModel(content, "pub-1", hash, id))?.scenarios.base);
  assert.equal(await decodeModel(content, "pub-2", hash, id), null);
  assert.equal(await decodeModel(content, "pub-1", hash, { ...id, body: body + "x" }), null);
  assert.equal(await decodeModel(content.replace("客户续约保持稳定", "已修改"), "pub-1", hash, id), null);
});

test("a new disclosure requires an actual cited passage, never the previous edition", async () => {
  const data = inputs();
  data.basis.disclosure = { accession: "001", publishedAt: "2026-11-02", needsCheck: true };
  await assert.rejects(compile(data), /引用影响本次更新的申报原文/);
  const doc = { id: "sec-001-1-0", title: "更新公告", text: "服务续签率尚未改变" };
  data.documents.push(doc);
  data.proposal.assumptions[0]!.evidence.push({ sourceId: doc.id, quote: doc.text });
  const d = await compile(data);
  assert.ok(d.references.some((ref) => ref.id === doc.id));
});
test("a weighted share count cannot stand in for spot shares, or restricted balances for available cash", async () => {
  const data = inputs();
  data.proposal.shares = [data.proposal.dilutedShares!];
  await assert.rejects(compile(data), /加权股数/);
  const other = inputs();
  other.proposal.bridge!.cash[0]!.quote = "Restricted cash 60";
  other.documents[1]!.text += "\nRestricted cash 60";
  await assert.rejects(compile(other), /受限资金/);
});

test("valuation selection works end to end for every supported family without using an issuer price", async () => {
  const withPeers = (
    fixture: ReturnType<typeof inputs>,
    metric: "pe" | "evRevenue" | "evEbitda" | "pb",
    segment?: string,
  ) => {
    const sourceId = "peers" + fixture.proposal.benchmarks.length;
    const samples = [2, 3, 4].map((value, i) => ({
      value,
      name: "peer" + i,
      date: "2026-11-01",
      quote: "Comparable " + i + " " + metric + " " + value + " times",
      sourceId,
    }));
    fixture.documents.push({ id: sourceId, title: "可比企业报告", text: samples.map((s) => s.quote).join("\n") });
    fixture.proposal.benchmarks.push({ metric, segment, reason: "同口径不同可比企业", samples });
  };
  for (const method of ["pe", "evEbitda", "evRevenue", "sotp"] as const) {
    const f = inputs();
    f.proposal.selection.primary = method;
    f.proposal.selection.crossCheck = "dcf";
    const p = f.proposal;
    if (method === "sotp") {
      const name = "硬件产品",
        other = "持续服务";
      withPeers(f, "evEbitda", name);
      withPeers(f, "evRevenue", other);
      f.documents.push({
        id: "sec-001",
        title: "收入分部",
        text: "Services revenue 600 USD. Hardware revenue 400 USD.",
      });
      p.segments = [
        {
          name,
          revenue: { amount: 400, scale: 1, sourceId: "sec-001", quote: "Hardware revenue 400 USD." },
          growth: [-0.04, 0.05, 0.1],
          margin: [0.12, 0.2, 0.24],
        },
        {
          name: other,
          revenue: { amount: 600, scale: 1, sourceId: "sec-001", quote: "Services revenue 600 USD." },
          growth: [-0.04, 0.05, 0.1],
        },
      ];
      p.assumptions[0]!.fields.push("segments");
    } else withPeers(f, method);
    p.analysis = [{ id: method === "sotp" ? "segments" : "crossCheck", driver: 1, reason: "核对不同业务的定价差异" }];
    const draft = await compile(f);
    const panel = draft.analysis![0]!;
    if (method === "sotp") {
      assert.equal(panel.id, "segments");
      assert.equal(panel.points[0]!.label, "持续服务");
      assert.ok(Math.abs(panel.points.reduce((sum, p) => sum + p.value, 0) - 1) < 1e-10);
    } else {
      assert.equal(panel.id, "crossCheck");
      assert.deepEqual(
        panel.points.map((p) => p.value),
        [draft.scenarios.base.value.price, draft.scenarios.base.check!.price],
      );
    }
    assert.equal(draft.scenarios.base.value.method, method);
    assert.equal(draft.scenarios.base.check!.method, "dcf");
    assert.ok(draft.scenarios.bear.value.price < draft.scenarios.bull.value.price);
  }
  const f = inputs();
  const p = f.proposal;
  f.basis.financialCompany = true;
  p.kind = "financial";
  p.selection.primary = "residual";
  p.selection.crossCheck = "pb";
  delete p.dilutedShares;
  delete p.bridge;
  const quote = "Common equity 900 USD";
  f.documents[1]!.text += "\n" + quote;
  p.book = { sourceId: "capital", scale: 1, quote, amount: 900 };
  const bank = (roe: number) => ({
    roe,
    payout: 0.5,
    terminal: { discount: 0.1, perpetualGrowth: 0.02, terminalReturn: 0.11 },
  });
  p.bear = bank(0.06);
  p.base = bank(0.1);
  p.bull = bank(0.15);
  p.assumptions = [
    {
      fields: ["roe", "payout", "discount", "perpetualGrowth", "terminalReturn"],
      reason: "按资本回报及分配能力估算",
      evidence: [{ sourceId: "capital", quote }],
    },
  ];
  p.drivers[0]!.field = "roe";
  withPeers(f, "pb");
  p.analysis = [{ id: "returns", driver: 1, reason: "资本回报是否高于股权成本" }];
  const approved = await compile(f);
  assert.equal(approved.analysis![0]!.reference?.value, 0.1);
  assert.deepEqual(
    approved.analysis![0]!.points.map((p) => p.value),
    Array(5).fill(0.1),
  );
  assert.equal(approved.scenarios.base.check!.price, 27);
  assert.ok(approved.scenarios.base.value.price > 0);
  p.base = { ...bank(0.1), roe: [0.06, 0.075, 0.1, 0.13, 0.15] };
  const varying = await compile(f);
  const verified = await approveDraft(varying, {
    status: "reviewed",
    checks,
    digest: await draftHash(varying),
    round: 1,
    tokens: 0,
    requests: 0,
    reviewedAt: f.basis.asOf,
  });
  const reference = valuationScreen(
    verified,
    null,
    { day: "2026-12-01", currency: "USD", source: "test", price: 10 },
    new Date("2026-12-02"),
  ).comparison!;
  const { input, value } = varying.scenarios.base;
  assert.equal(input.kind, "financial");
  assert.notEqual(reference.reference, 0.06);
  assert.match(reference.referenceLabel, /等效/);
  assert.ok(Math.abs(calculate({ ...input, roe: reference.reference }, "residual").price - value.price) < 1e-7);
  const cyclic = inputs();
  cyclic.proposal.kind = "cyclical";
  cyclic.proposal.analysis = [{ id: "cycle", driver: 1, reason: "盈利周期是否在预测期恢复" }];
  const cycle = await compile(cyclic);
  assert.equal(cycle.scenarios.base.value.method, "dcf");
  assert.deepEqual(
    cycle.analysis![0]!.points.map((p) => p.value),
    Array(5).fill(0.25),
  );
  cyclic.proposal.selection.primary = "pe";
  cyclic.proposal.selection.crossCheck = "dcf";
  withPeers(cyclic, "pe");
  await assert.rejects(compile(cyclic), /周期企业/);
});

test("an unsolicited reviewer summary cannot approve a draft or hide explicit objections", () => {
  const refused = checks.map((item) => ({ ...item, pass: item.key !== "forecast" }));
  assert.equal(
    parseChecks({ checks: refused, status: "存在证据缺口" })?.find((c) => c.key === "forecast")?.pass,
    false,
  );
  assert.equal(parseChecks({ checks, status: "存在证据缺口" }), null);
});

test("a securities investment may be valued separately but cannot fund a cash shortfall", async () => {
  for (const caption of ["Non-marketable securities", "Marketable equity securities", "Equity investments at fair value", "NonMarketableSecurities"]) {
    const data = inputs();
    const entry = { sourceId: "capital", quote: caption + " | USD | 60", amount: 60, scale: 1 as const };
    data.documents[1]!.text += "\n" + entry.quote;
    data.proposal.bridge!.cash = [entry];
    await assert.rejects(compile(data), /投资.*现金/);
    data.proposal.bridge!.cash = inputs().proposal.bridge!.cash;
    data.proposal.bridge!.nonOperatingAssets = [entry];
    await compile(data);
  }
  const eligible = inputs();
  const quote = "Marketable debt securities | USD | 60";
  eligible.documents[1]!.text += "\n" + quote;
  eligible.proposal.bridge!.cash[0]!.quote = quote;
  await compile(eligible);
});
