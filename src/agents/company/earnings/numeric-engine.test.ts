import assert from "node:assert/strict";
import test from "node:test";
import type { DataProvenanceSourceEntry } from "../../../foundation/publishing/artifact-contract.ts";
import { computeMetrics, toStoredMetric, replayStoredMetric } from "./numeric-engine.ts";
import { indexProseAmounts, bindBlock } from "./bound-figures.ts";
import { recheckFiling } from "./recheck.ts";
import type { AnalysisEnv } from "../../../operations.ts";

const quarter = "3 months to 2026-09-30";
const last = "3 months to 2025-09-30";

function fact(ref: string, valueBase: number, unit = "USD", period = quarter, label = ref): DataProvenanceSourceEntry {
  return {
    origin: "source",
    ref,
    valueBase,
    unit,
    period,
    label,
    url: "https://example.test/filing",
    shown: String(valueBase),
  };
}

const facts = {
  revenue: fact("revenue", 1_200_000_000, "USD_millions"),
  prior: fact("prior", 1_000_000_000, "USD", last),
  profit: fact("profit", 300_000_000),
  priorProfit: fact("priorProfit", 150_000_000, "USD", last),
  ocf: fact("ocf", 440_000_000),
  capex: fact("capex", 180_000_000),
  shares: fact("shares", 100_000_000, "shares"),
  rate: fact("rate", 0.22, "percent"),
  oldRate: fact("oldRate", 0.15, "bps", last),
  ytd: fact("ytd", 660_000_000, "USD", "9 months to 2026-09-30"),
  guidance: fact("guidance", 900_000_000, "USD", "period not stated"),
};
const def = (id: string, op: string, ...refs: string[]) => ({ id, label: id, op, refs });
const formula = (expression: string, unit: string, ...refs: string[]) => ({
  ...def("custom", "formula", ...refs),
  expression,
  unit,
});

test("reported and derived values use base units exactly once, preserving trusted period and dependencies", () => {
  const plan = [
    def("g", "growth", "revenue", "prior"),
    def("delta", "change", "revenue", "prior"),
    def("gm", "margin", "profit", "revenue"),
    def("old", "margin", "priorProfit", "prior"),
    def("spread", "bps", "gm", "old"),
    def("diff", "change", "rate", "oldRate"),
    def("multiple", "ratio", "profit", "priorProfit"),
  ];
  assert.throws(() => computeMetrics(plan, facts), /Metric multiple: Inconsistent periods/);
  const result = computeMetrics(plan.slice(0, -1), facts);
  assert.equal(result.g.value, 20);
  assert.equal(result.delta.value, 200_000_000);
  assert.equal(result.delta.unit, "USD");
  assert.equal(result.gm.value, 25);
  assert.equal(result.gm.period, quarter);
  assert.equal(result.gm.inputs[1].ref, "revenue");
  assert.equal(result.gm.inputs[1].valueBase, 1_200_000_000);
  assert.equal(result.gm.inputs[1].url, facts.revenue.url);
  assert.equal(result.spread.value, 1_000);
  assert.equal(result.spread.unit, "bps");
  assert.equal(result.spread.inputs[0].ref, "gm");
  assert.equal(result.spread.inputs[0].valueBase, 0.25);
  assert.equal(result.spread.inputs[1].period, last);
  assert.equal(result.diff.unit, "percent");
  assert.ok(Math.abs(result.diff.value - 7) < 1e-10);
});

test("standard FCF accepts both cash payment sign conventions and rejects noncash amounts", () => {
  const plan = [def("cash", "fcf", "ocf", "capex")];
  assert.equal(computeMetrics(plan, facts).cash.value, 260_000_000);
  const check = (capex: DataProvenanceSourceEntry) => computeMetrics(plan, { ...facts, capex });
  assert.equal(
    check(fact("capex", -180_000_000, "USD", quarter, "Purchases of property and equipment")).cash.value,
    260_000_000,
  );
  assert.throws(() => check(fact("capex", -180_000_000, "USD", quarter, "Operating losses")), /signed outflow/);
  assert.throws(() => check(fact("capex", 180_000_000, "USD", quarter, "Unpaid capital expenditures")), /noncash/);
});

test("growth matches a tagged concept and the same segment independent of axis order", () => {
  const tagged = {
    ...facts,
    revenue: { ...facts.revenue, concept: "Revenue", dimensions: "Region=North;Product=Services" },
    prior: { ...facts.prior, concept: "Revenue", dimensions: "Product=Services;Region=North" },
  };
  const plan = [def("g", "growth", "revenue", "prior")];
  assert.equal(computeMetrics(plan, tagged).g.value, 20);
  for (const mismatch of [
    { concept: "OperatingIncome" },
    { dimensions: "" },
    { dimensions: "Region=South;Product=Services" },
  ]) {
    assert.throws(
      () => computeMetrics(plan, { ...tagged, prior: { ...tagged.prior, ...mismatch } }),
      /concept and dimensions/,
    );
  }
  assert.equal(computeMetrics(plan, { ...tagged, prior: facts.prior }).g.value, 20);
});

test("exploratory expressions use named inputs, typed units and host percentage scaling", () => {
  const plan = [
    def("sum", "add", "profit", "ocf", "capex"),
    def("avg", "mean", "profit", "ocf"),
    def("net", "subtract", "ocf", "capex"),
    def("times", "ratio", "revenue", "profit"),
    formula("(cash - spend) / rev", "percent", "ocf", "capex", "revenue"),
  ];
  const out = computeMetrics(plan, facts);
  assert.equal(out.sum.value, 920_000_000);
  assert.equal(out.avg.value, 370_000_000);
  assert.equal(out.net.value, 260_000_000);
  assert.equal(out.times.value, 4);
  assert.deepEqual(
    out.custom.inputs.map((x) => x.ref),
    ["ocf", "capex", "revenue"],
  );
  assert.ok(Math.abs(out.custom.value - 21.66666666667) < 1e-9);
  assert.match(out.custom.codeSnippet, /\* 100$/);
  assert.equal(computeMetrics([formula("profit / shares", "USD/shares", "profit", "shares")], facts).custom.value, 3);
  assert.equal(computeMetrics([formula("profit / revenue", "bps", "profit", "revenue")], facts).custom.value, 2500);
  assert.equal(computeMetrics([formula("revenue * rate", "USD", "revenue", "rate")], facts).custom.value, 264_000_000);
  assert.equal(computeMetrics([formula("1 - profit / revenue", "percent", "profit", "revenue")], facts).custom.value, 75);
});

test("a bridge has no single quarter and cannot lose that qualifier by chaining metrics", () => {
  assert.throws(() => computeMetrics([def("wrong", "margin", "profit", "ytd")], facts), /Inconsistent periods/);
  assert.throws(() => computeMetrics([def("wrong", "growth", "prior", "revenue")], facts), /strictly earlier/);
  const bridge = formula("(annual - actual) / 3", "USD", "guidance", "ytd");
  assert.throws(() => computeMetrics([bridge], facts), /periodMode/);
  const explicit = { ...bridge, periodMode: "bridge" };
  const out = computeMetrics([explicit], facts);
  assert.equal(out.custom.value, 80_000_000);
  assert.equal(out.custom.period, "cross-period bridge");
  assert.throws(() => computeMetrics([explicit, def("next", "add", "custom", "profit")], facts), /no single dated period/);
  assert.equal(
    computeMetrics([def("gm", "margin", "profit", "revenue")], {
      ...facts,
      profit: { ...facts.profit, period: "ending 2026-09-30" },
    }).gm.period,
    quarter,
  );
});

test("rejects authored values, uncontrolled constants, code, arbitrary passages and shadowing", () => {
  const plan = def("safe", "add", "ocf", "capex");
  for (const malformed of [
    { ...plan, value: 100 },
    { ...plan, unit: "USD" },
    { ...plan, expression: "x + y" },
    { ...plan, id: "ocf" },
    { ...plan, id: "__proto__" },
    { ...plan, refs: ["missing", "profit"] },
    { ...plan, refs: ["profit", "profit"] },
    { ...plan, refs: ["profit", "safe"] },
    formula("x + 475", "USD", "profit"),
    formula("x * 1e6", "USD", "profit"),
    formula("x + 1 + 1", "percent", "rate"),
    formula("(1+1)*x", "USD", "profit"),
    formula("x / 4 / 3", "USD", "profit"),
    formula("x * (1+1+1+1)", "USD", "profit"),
    formula("x * 100", "percent", "rate"),
    formula("Math.abs(x)", "USD", "profit"),
    formula("x.constructor()", "USD", "profit"),
    formula("x", "USD", "ocf", "profit"),
    formula("constructor", "USD", "profit"),
    formula("x + missing", "USD", "ocf"),
    formula("1", "USD", "profit"),
  ])
    assert.throws(() => computeMetrics([malformed], facts), /Metric/);
  assert.throws(() => computeMetrics([plan, plan], facts), /Duplicate/);
  assert.throws(() => computeMetrics([plan], { ...facts, ocf: { ...facts.ocf, valueBase: null } }), /numeric fact/);
  assert.throws(() => computeMetrics([plan], { ...facts, ocf: { ...facts.ocf, ref: "profit" } }), /numeric fact/);
  assert.throws(() => computeMetrics([plan], { ...facts, ocf: { ...facts.ocf, unit: undefined } }), /numeric fact/);
});

test("rejects nearby but incompatible units and invalid denominators", () => {
  assert.throws(
    () =>
      computeMetrics([def("x", "growth", "revenue", "prior")], {
        ...facts,
        prior: { ...facts.prior, unit: "EUR" },
      }),
    /compatible units/,
  );
  assert.throws(() => computeMetrics([def("x", "bps", "revenue", "prior")], facts), /two rates/);
  assert.throws(
    () =>
      computeMetrics([def("x", "growth", "revenue", "prior")], {
        ...facts,
        prior: { ...facts.prior, valueBase: 0 },
      }),
    /positive baseline/,
  );
  assert.throws(() => computeMetrics([formula("a / (b - b)", "percent", "profit", "revenue")], facts), /Division by zero/);
  assert.throws(() => computeMetrics([formula("a / b", "USD", "profit", "revenue")], facts), /Formula produces ratio/);
  assert.throws(() => computeMetrics([formula("a - b", "USD", "profit", "shares")], facts), /Incompatible arithmetic/);
});

test("an ex-credit margin removes net revenue once, including in chained adjustments", () => {
  const source = {
    gross: fact("gross", 3806),
    sales: fact("sales", 20560),
    credits: fact("credits", 113, "USD", quarter, "Automotive regulatory credits"),
    reversed: fact("reversed", 475, "USD", quarter, "Revenue Reversal (ProductAxis=AutomotiveRegulatoryCreditsMember)"),
  };
  const expected = computeMetrics([def("net", "marginEx", "gross", "sales", "credits")], source);
  assert.equal(expected.net.value.toFixed(2), "18.06");
  assert.deepEqual(
    expected.net.inputs.map((i) => i.ref),
    ["gross", "credits", "sales"],
  );
  const direct = {
    ...formula("(g - c + r) / (s - c + r)", "percent", "gross", "credits", "reversed", "sales"),
    label: "Gross margin ex credits and reversal",
  };
  assert.throws(() => computeMetrics([direct], source), /net regulatory credits/);
  assert.throws(
    () =>
      computeMetrics(
        [def("adjustment", "subtract", "credits", "reversed"), def("net", "marginEx", "gross", "sales", "adjustment")],
        source,
      ),
    /net regulatory credits/,
  );
});

test("counts cannot be presented as rates without an actual ratio", () => {
  const src = { people: fact("people", 5, "number"), total: fact("total", 20, "number") };
  for (const expr of ["people", "people / 2"]) {
    assert.throws(() => computeMetrics([formula(expr, "percent", "people")], src), /produces entity/);
  }
  assert.equal(computeMetrics([formula("a / b", "percent", "people", "total")], src).custom.value, 25);
  assert.equal(computeMetrics([def("totalCount", "add", "people", "total")], src).totalCount.value, 25);
  assert.throws(() => computeMetrics([
    def("totalCount", "add", "people", "total"), formula("people", "bps", "totalCount"),
  ], src), /produces entity/);
});

test("standard cash flow uses operating activities and capital purchases only when tagged", () => {
  const src = {
    ocf: { ...facts.ocf, concept: "us-gaap:NetCashProvidedByUsedInOperatingActivities" },
    capex: { ...facts.capex, concept: "us-gaap:PaymentsToAcquirePropertyPlantAndEquipment" },
  };
  const plan = [def("cash", "fcf", "ocf", "capex")];
  assert.equal(computeMetrics(plan, src).cash.value, 260_000_000);
  assert.throws(() => computeMetrics(plan, { ...src, ocf: { ...src.ocf, concept: "NetCashProvidedByUsedInFinancingActivities" } }), /first fact/);
  assert.throws(() => computeMetrics(plan, { ...src, capex: { ...src.capex, concept: "PropertyPlantAndEquipmentNet" } }), /second fact/);
});

test("segment and consolidated values are not silently combined into a margin, including via dependencies", () => {
  const src = {
    ...facts,
    revenue: { ...facts.revenue, concept: "Revenues", dimensions: "" },
    profit: { ...facts.profit, concept: "OperatingIncome", dimensions: "Region=North" },
  };
  assert.throws(() => computeMetrics([def("mix", "margin", "profit", "revenue")], src), /segment dimensions/);
  assert.throws(() => computeMetrics([
    def("adjusted", "subtract", "profit", "capex"), def("mix", "margin", "adjusted", "revenue"),
  ], src), /segment dimensions/);
  const bridge = { ...formula("segment / total", "percent", "profit", "revenue"), periodMode: "bridge" };
  assert.equal(computeMetrics([bridge], src).custom.value, 25);
});

test("stored calculations replay named expressions, scale changes and ordered IDs without trusting saved results", () => {
  const result = computeMetrics([
    def("cash", "fcf", "ocf", "capex"),
    formula("(earnings - cash) / sales", "percent", "profit", "cash", "revenue"),
    def("adjusted", "marginEx", "profit", "revenue", "capex"),
  ], facts);
  const stored = structuredClone(Object.fromEntries(Object.entries(result).map(([id, record]) => [id, toStoredMetric(record)])));
  assert.equal(replayStoredMetric("custom", stored, facts).value, result.custom.value);
  assert.equal(replayStoredMetric("adjusted", stored, facts).value, result.adjusted.value);
  assert.throws(() => replayStoredMetric("custom", stored, { ...facts, profit: { ...facts.profit, valueBase: 0 } }), /differs/);
  const changed = structuredClone(stored);
  changed.cash.value *= -1;
  assert.throws(() => replayStoredMetric("custom", changed, facts), /differs.*cash/);
  assert.equal(replayStoredMetric("adjusted", changed, facts).value, result.adjusted.value);
  const missing = structuredClone(stored);
  delete missing.cash.numericPlan;
  assert.throws(() => replayStoredMetric("custom", missing, facts), /Missing trusted plan/);
  const cycle = structuredClone(stored);
  cycle.cash.numericPlan!.definition.refs[0] = "custom";
  assert.throws(() => replayStoredMetric("custom", cycle, facts), /Cyclic/);
  const fake = structuredClone(stored);
  fake.custom.inputs.cash = 0;
  assert.throws(() => replayStoredMetric("custom", fake, facts), /differs/);
  const reordered = structuredClone(stored);
  reordered.custom.numericPlan!.definition.refs.reverse();
  assert.throws(() => replayStoredMetric("custom", reordered, facts), /differs/);
});

function replayEnv(document: object, work: object, snapshot: object) {
  return {
    DB: { prepare: () => ({ bind: () => ({
      first: async () => ({ published_version: 2, r2_key: "report", created_at: "2026-10-01" }),
      run: async () => ({}),
    }) }) },
    SEC_FILINGS: { get: async (id: string) => ({
      text: async () => JSON.stringify(id === "report" ? { document } : id.endsWith("/work.json") ? work : snapshot),
    }) },
  } as unknown as AnalysisEnv;
}

test("rechecking a bound report re-indexes original paragraphs and external texts, and verifies sparse chart values", async () => {
  const material = { ticker: "EX", accession: "acc", version: "v1" };
  const paragraph = "Revenue was $3 billion.";
  const call = "Revenue outlook is $4 billion.";
  const sources: Record<string, DataProvenanceSourceEntry> = {
    p1: { origin: "source", ref: "p1", label: "results", url: "https://example.test" },
    call: { origin: "source", ref: "call", label: "guidance", url: "https://example.test/call" },
    profit: facts.profit, priorProfit: facts.priorProfit, revenue: facts.revenue, prior: facts.prior,
  };
  const [p1, p2] = indexProseAmounts(sources, [["p1", paragraph], ["call", call]]).map(line => JSON.parse(line).ref as string);
  const metrics = computeMetrics([
    { ...formula("outlook - current", "USD", p2, p1), periodMode: "bridge" },
    def("cur", "margin", "profit", "revenue"), def("prev", "margin", "priorProfit", "prior"),
  ], sources);
  const stored = Object.fromEntries(Object.entries(metrics).map(([id, record]) => [id, toStoredMetric(record)]));
  const snapshot = {
    ref: material, filing: { form: "10-Q", reportDate: "2026-09-30", documentUrl: "https://example.test" },
    blocks: [{ id: "p1", kind: "paragraph", title: "Results", path: ["Item 2"], readingText: paragraph }],
    tables: [], facts: ["profit", "priorProfit", "revenue", "prior"].map(ref => ({
      factId: ref, value: ref === "revenue" ? 1200 : sources[ref].valueBase, unit: sources[ref].unit,
      label: ref, periodMonths: 3, periodEnd: sources[ref].period!.slice(-10),
    })),
  };
  const work = { material, periodic: {
    numericVersion: "bound-metric.v1", texts: { call }, computed: stored, chartPointRefs: { rates: { gm: ["prev", "cur"] } },
  } };
  const html = bindBlock(`<h2>Results</h2><p>{{${p1}}} {{${p2}}} {{custom}}</p>`, sources, metrics, "body");
  const series = { id: "gm", label: "Margin", unit: "percent", values: [15, null, 25], text: ["15.0%", null, "25.0%"] };
  const document = {
    version: 2, blocks: [{ id: "summary", html }], sources: Object.values(sources).map(s => ({ id: s.ref, url: s.url })),
    dataProvenance: { custom: { origin: "computed", value: 1e9 } },
    charts: [{ id: "rates", compiled: {
      periods: [{ end: "2025-09-30" }, { end: "2026-06-30" }, { end: "2026-09-30" }], series: [series],
    } }],
  };
  const verify = () => recheckFiling(replayEnv(document, work, snapshot), "EX", "acc");
  assert.equal((await verify())?.holds, 5);
  series.values[2] = 26;
  assert.equal((await verify())?.differs, 1);
  series.values[2] = 25;
  document.blocks[0].html = html.replace("$3B", "-$3B");
  assert.equal((await verify())?.differs, 1);
  document.blocks[0].html = html;
  work.periodic.texts.call = "";
  const missing = await verify();
  assert.deepEqual(missing?.items.filter(i => i.status === "unreadable").map(i => i.ref), [p2, "custom"]);
  work.periodic.texts.call = call;
  snapshot.blocks[0].readingText = "Revenue was $5 billion.";
  const changed = await verify();
  assert.deepEqual(changed?.items.filter(i => i.status === "differs").map(i => i.ref), [p1]);
  assert.deepEqual(changed?.items.filter(i => i.status === "unreadable").map(i => i.ref), ["custom"]);
});

test("legacy report without a host plan still uses its original replay contract", async () => {
  const document = {
    version: 1, blocks: [{ id: "summary", html: '<h2>Results</h2><data data-ref="legacy" value="42" data-origin="computed">42</data>' }],
    sources: [], charts: [],
  };
  const work = { periodic: { computed: { legacy: { id: "legacy", label: "Legacy", formula: "6*7", unit: "number", value: 42 } } } };
  const result = await recheckFiling(replayEnv(document, work, {}), "EX", "acc");
  assert.equal(result?.holds, 1);
});

test("direct-only bound reports replay a displayed tax percentage from its filed ratio", async () => {
  const material = { ticker: "EX", accession: "acc", version: "v1" };
  const snapshot = {
    ref: material, filing: { form: "10-Q", reportDate: "2026-09-30", documentUrl: "https://example.test" },
    blocks: [], tables: [], facts: [
      { factId: "tax", value: 0.18, unit: "ratio", label: "Effective tax rate", shown: "18", periodMonths: 3, periodEnd: "2026-09-30" },
    ],
  };
  const work = { material, periodic: { numericVersion: "bound-metric.v1", computed: {} } };
  const html = '<h2>Tax</h2><data data-ref="tax" value="18" data-origin="source" data-unit="percent">18%</data>';
  const document = { version: 2, blocks: [{ id: "summary", html }], sources: [{ id: "tax", url: "https://example.test" }], charts: [] };
  const check = () => recheckFiling(replayEnv(document, work, snapshot), "EX", "acc");
  assert.equal((await check())?.holds, 1);
  snapshot.facts[0].value = 0.19;
  assert.equal((await check())?.differs, 1);
});
