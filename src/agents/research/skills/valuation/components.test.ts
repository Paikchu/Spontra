import assert from "node:assert/strict";
import test from "node:test";
import { sampleInputs } from "./test-fixture.ts";
import { prepareDraft } from "./model.ts";
import { calculate } from "./calculator.ts";
import { secArchiveRoot, secArchiveDocumentUrl } from "../../../../foundation/sec-archive/sec-sources.ts";
const filingUrl = (i: number, cik = 42) =>
  secArchiveDocumentUrl(secArchiveRoot(cik, "0000000042-26-00000" + i), "filing.htm");

const pick = (id: string, driver = 1) => ({ id, driver, reason: "检验合同续约影响现金回收的幅度" });
const compile = (analysis: unknown, sample = sampleInputs()) =>
  prepareDraft({ ...sample.proposal, analysis }, sample.basis, sample.documents, null);

test("a chart on a watch-only driver reports the bad binding and eligible choices", async () => {
  await assert.rejects(compile([pick("margin", 2)]), /margin 的 driver=2，可用编号为 1。/);
});

test("the author ranks eligible components; prices and shock values are always calculated by the host", async () => {
  const d = await compile([pick("margin"), pick("cashFlow")]);
  assert.deepEqual(
    d.analysis?.map((c) => c.id),
    ["margin", "cashFlow"],
  );
  const input = d.scenarios.base.input;
  assert.equal(input.kind, "operating");
  const values = d.analysis![0]!.points.map((p) => p.value);
  assert.equal(values[2], d.scenarios.base.value.price);
  assert.equal(values[0], calculate({ ...input, margin: 0.2 }, "dcf").price);
  assert.equal(d.analysis![1]!.points[0]!.value, d.scenarios.base.value.years[0]!.fcff);
  const reversed = await compile([pick("cashFlow"), pick("margin")]);
  assert.deepEqual(
    reversed.analysis?.map((c) => c.id),
    ["cashFlow", "margin"],
  );
  assert.deepEqual(d.scenarios, reversed.scenarios);
});

test("a module cannot reference an absent driver, invent numbers or bypass method rules", async () => {
  for (const bad of [
    [pick("html")],
    [pick("A1")],
    [{ ...pick("margin"), driver: "1" }],
    [pick("returns")],
    [pick("segments")],
    [pick("retention")],
    [pick("cycle")],
    [pick("margin", 6)],
    [pick("margin", 2)],
    [pick("margin"), pick("margin")],
    [pick("margin"), pick("discount"), pick("cashFlow"), pick("funding")],
    [{ ...pick("margin"), points: [{ value: 500 }] }],
    [{ ...pick("margin"), reason: "<script>untrusted</script>" }],
  ])
    await assert.rejects(compile(bad));
});

test("a measured operating trend must come from distinct dated filing excerpts, never an invented rate", async () => {
  const f = sampleInputs();
  const observations = [
    { sourceId: "sec-001", quote: "Our net revenue retention was 106% for the quarter." },
    { sourceId: "sec-002", quote: "Our net revenue retention was 112% for the quarter." },
  ];
  for (const [i, v] of observations.entries()) {
    f.documents.push({
      id: v.sourceId,
      title: "已读申报",
      date: i ? "2026-10-15" : "2026-07-15",
      text: v.quote,
      url: filingUrl(i),
    });
  }
  const select = (obs: typeof observations) => compile([{ ...pick("retention"), observations: obs }], f);
  const d = await select(observations);
  assert.deepEqual(
    d.analysis?.[0]?.points.map((p) => p.value),
    [1.06, 1.12],
  );
  await assert.rejects(select(observations.toReversed()));
  await assert.rejects(select([observations[0]!, observations[0]!]));
  await assert.rejects(select([{ ...observations[0]!, quote: "Net retention was 120%." }, observations[1]!]));
  await assert.rejects(compile([{ ...pick("utilization"), observations }], f));
  f.documents.at(-1)!.url = filingUrl(1, 99);
  await assert.rejects(select(observations));
  f.documents.at(-1)!.url = "https://example.test/filing.htm";
  await assert.rejects(select(observations));
  f.documents.at(-1)!.url = filingUrl(1);
  f.documents.at(-1)!.date = "2026-12-10";
  await assert.rejects(select(observations));
});

test("utilization and orders require realized comparable levels, never growth, forecasts or other metrics", async () => {
  for (const [id, first, second] of [
    ["utilization", "Capacity utilization was 75%.", "Capacity utilization was 89%."],
    ["orders", "We converted 75% of opening backlog into revenue.", "We recognized 89% of backlog in revenue."],
  ] as const) {
    const f = sampleInputs();
    f.basis.business.drivers.drivers[0]!.variable = "销量";
    const obs: { sourceId: string; quote: string }[] = [first, second].map((quote, i) => ({
      sourceId: "sec-001-" + i,
      quote,
    }));
    for (const [i, o] of obs.entries())
      f.documents.push({
        id: o.sourceId,
        title: "申报材料",
        text: o.quote,
        date: i ? "2026-10-02" : "2026-07-01",
        url: filingUrl(i),
      });
    const result = await compile([{ ...pick(id), observations: obs }], f);
    assert.deepEqual(
      result.analysis![0]!.points.map((p) => [p.value, p.source]),
      [
        [0.75, filingUrl(0)],
        [0.89, filingUrl(1)],
      ],
    );
    assert.ok(result.references.some((r) => r.id === obs[0]!.sourceId));
    f.documents.at(-1)!.text = "We expect " + second;
    await assert.rejects(compile([{ ...pick(id), observations: obs }], f));
    f.documents.at(-1)!.text = "As of May 2026, " + second;
    await compile([{ ...pick(id), observations: obs }], f);
    for (const q of [
      "We expect " + second,
      "Credit card utilization was 89%.",
      "We converted 89% of opening backlog into cancellations.",
      "Capacity utilization increased by 2%.",
      "Capacity utilization exceeded at least 72%.",
      "Capacity utilization was over 72%.",
      "Capacity utilization increased 4%.",
      second.replace("89%", "189%"),
      second + " Growth was 5%.",
      second + " Year-over-year.",
      "We will convert 30% of remaining performance obligations to revenue.",
      "Utilization increased by 3%.",
      "Net customer retention was 83%.",
    ]) {
      obs[1]!.quote = f.documents.at(-1)!.text = q;
      await assert.rejects(compile([{ ...pick(id), observations: obs }], f));
    }
  }
});

test("cash requirements include opening cash, while dilution uses the change in diluted shares", async () => {
  const f = sampleInputs();
  const picks = [pick("funding"), pick("dilution")];
  await assert.rejects(compile(picks, f));
  for (const k of ["base", "bear", "bull"] as const) {
    const s = f.proposal[k];
    assert.ok("capex" in s);
    s.shareGrowth = [0.12, 0.04, 0, 0, 0];
    s.capex = [0.45, 0.35, 0.14, 0.1, 0.09];
  }
  const d = await compile(picks, f);
  const { value } = d.scenarios.base;
  const [balances, shares] = d.analysis!;
  assert.equal(balances!.points[0]!.value, 60);
  assert.equal(balances!.focus, 2);
  assert.equal(balances!.points[balances!.focus]!.value, -value.fundingShortfall!);
  assert.ok(Math.abs(shares!.points.at(-1)!.value - (1 / 1.12 / 1.04 - 1)) < 1e-12);
  assert.equal(shares!.unit, "percent");
});

test("sensitivity reuses a narrower symmetric domain when a standard step crosses a pricing boundary", async () => {
  const f = sampleInputs();
  for (const k of ["base", "bear", "bull"] as const) f.proposal[k].terminal!.discount = 0.024;
  const d = await compile([pick("discount")], f);
  const points = d.analysis![0]!.points;
  assert.equal(points.length, 5);
  assert.ok(points.every((p) => p.input! > 0.02));
  assert.equal(points[2]!.value, d.scenarios.base.value.price);
  assert.ok(Math.abs(points[0]!.input! + points[4]!.input! - 0.048) < 1e-10);
});
