import { test } from "node:test";
import assert from "node:assert/strict";
import { pastedTable } from "./visual-tables.ts";
import { checkedSurface, validData, visualSurface, type VisualData } from "./visual-spec.ts";
import { displayedFacts, layoutInput, resolveLayout, TurnVisuals } from "./visual-layout.ts";
import { adaptUserAgentSseEventForClient, adaptUserAgentStateForClient } from "./macro-impact.ts";
import type { CompositionCard, UserAgentStateResponse } from "./contract.ts";

const data = pastedTable(
  [
    "两项业务毛利率的变化",
    "|季度|甲公司(%)|乙公司(%)|",
    "|---|---|---|",
    "|2025 Q1|20|30|",
    "|2025 Q2|28|32|",
    "|2025 Q3|32|32|",
    "|2025 Q4|39|38|",
  ].join("\n"),
)!;
const source = { data, requiresPortfolio: false };
const line = { component: "LineChart", source: "d1" };
const table = { component: "Table", source: "d1", last: 2 };
const plan = { singleValue: false, widgets: [line, table] };
const visual = (...widgets: unknown[]) => resolveLayout([source], { singleValue: false, widgets });

test("a sampled interval keeps its dates and extrema, never a tail of sampled rows", () => {
  const series: VisualData = {
    title: "观测值", axis: "time", key: "日期", columns: [{ name: "变化", unit: "%" }],
    rows: [4, 6, 3, -1, 7, 6, 4, 2, 2, 1].map((v, i) => ({
      label: "2026-11-" + String(i * 3 + 1).padStart(2, "0"), values: [v],
    })),
  };
  const interval = { data: series, requiresPortfolio: false, window: { range: "1m", frequency: "daily", observations: 22 } };
  const input = layoutInput("这段时间的高低点", [interval]).datasets[0]!;
  assert.equal(input.window?.start, "2026-11-01");
  assert.equal(input.window?.end, "2026-11-28");
  assert.deepEqual(input.columns.map(c => c.index), [0]);
  assert.ok(input.options.includes("extremes") && !input.options.includes("last"));
  assert.ok(!input.allowed.includes("Table"));
  const build = (...widgets: unknown[]) => resolveLayout([interval], { singleValue: false, widgets });
  const extremes = { component: "MetricPair", source: "d1", extremes: true };
  const result = build(line, extremes)!;
  assert.deepEqual(result.blocks[0]?.data, series);
  assert.deepEqual(result.blocks[1]?.data.rows, [
    { label: "最低 2026-11-10", values: [-1] },
    { label: "最高 2026-11-13", values: [7] },
  ]);
  assert.equal(build({ ...line, last: 3 }), undefined);
  assert.equal(build(line, { ...table, columns: [0, 1] }), undefined);
  assert.equal(build(line, { component: "Table", source: "d1" }), undefined);
  assert.equal(build({ ...line, extremes: true }), undefined);
  assert.equal(visual(extremes), undefined);
});

test("a new metric needs no new scenario, the model chooses order and unmodified input rows", () => {
  assert.ok(validData(data));
  const first = visual(line, table)!;
  assert.deepEqual(
    first.blocks.map((b) => b.component),
    ["LineChart", "Table"],
  );
  assert.deepEqual(first.blocks[0]!.data.rows, data.rows);
  assert.deepEqual(first.blocks[1]!.data.rows, data.rows.slice(-2));
  const second = visual(table, { component: "BarChart", source: "d1", difference: true })!;
  assert.deepEqual(
    second.blocks.map((b) => b.component),
    ["Table", "BarChart"],
  );
  assert.deepEqual(
    second.blocks[1]!.data.rows.map((r) => r.values[0]),
    [-10, -4, 0, 1],
  );
  assert.deepEqual(second.blocks[1]!.data.columns, [{ name: "甲公司 − 乙公司", unit: "百分点" }]);
  assert.equal(visual({ ...line, columns: [1] })!.blocks[0]!.data.rows[0]!.values[0], 30);
  assert.equal(
    visual({ component: "MetricPair", source: "d1", columns: [0] })!.blocks[0]!.data.rows.at(-1)!.values[0],
    39,
  );
  assert.equal(data.rows.length, 4);
  const [facts, details] = displayedFacts(first);
  assert.ok(facts && "last" in facts && facts.gap && details && "displayedPeriods" in details);
  assert.deepEqual(
    facts.last.values.map((c) => [c.name, c.value]),
    [
      ["甲公司", 39],
      ["乙公司", 38],
    ],
  );
  assert.equal(facts.gap.lastLeftMinusRight, 1);
  assert.equal(facts.gap.unit, "百分点");
  assert.equal(facts.gap.absoluteGapChange, -9);
  assert.equal(facts.gap.reversed, true);
  assert.equal(facts.gap.firstHigher, "乙公司");
  assert.equal(facts.gap.lastHigher, "甲公司");
  assert.deepEqual(details.displayedPeriods, ["2025 Q3", "2025 Q4"]);
  assert.ok(!JSON.stringify(layoutInput("对比", [source])).includes("userId"));
});

test("bad or excessive plans never insert raw data, labels, executable content or partial cards", () => {
  for (const bad of [
    { ...line, rows: [1, 2] },
    { ...line, style: { color: "red" } },
    { ...line, summary: "test" },
    { ...line, href: "https://invalid.example" },
    { ...line, component: "Button" },
    { ...line, source: "d2" },
    { ...line, columns: [1, 1] },
    { ...line, columns: [-1] },
    { ...line, columns: [2] },
    { ...line, last: 3.14 },
    { ...line, last: 55 },
    { ...line, component: "DonutChart" },
    { ...line, component: "AreaChart" },
    { ...line, component: "Progress" },
    { ...line, source: "/private" },
  ])
    assert.equal(visual(table, bad), undefined);
  assert.equal(visual(line, line), undefined);
  assert.equal(visual(line, table, line), undefined);
  assert.equal(visual(), undefined);
  assert.equal(resolveLayout([source], { ...plan, singleValue: true }), undefined);
  assert.equal(resolveLayout([source], { ...plan, explanation: "copy" }), undefined);
  const mixed = structuredClone(source);
  mixed.data.columns[0]!.unit = "USD";
  assert.equal(resolveLayout([mixed], plan), undefined);
  assert.equal(resolveLayout([mixed], { ...plan, widgets: [{ ...table, difference: true }] }), undefined);
});

test("pasted tables preserve signs, explicit units, order and gaps and reject arbitrary content", () => {
  const other = pastedTable("地区,净收入(万元),占比\n东北,-1,20%\n中部,2,25%\n西部,,55%")!;
  assert.equal(other.axis, "category");
  assert.equal(other.rows[0]!.values[0], -1);
  assert.equal(other.rows[2]!.values[0], null);
  assert.equal(other.columns[1]!.unit, "%");
  for (const raw of [
    "2024,1\n2025,2",
    "季,比重\nQ1,22%",
    "季,毛利\nQ1,12%\nQ2,14",
    "年,收入\n2025,99\n2024,12",
    "组,毛利\n甲,4\n甲,8",
    "组,利润\n乙,1\n甲,NaN",
    "组,利润\n甲,=1+2\n乙,4",
    "公司,收入\n<img>,5\n乙,8",
    "公司,收入\n甲,5\n乙,8,9",
    "公司,收入\nhttps://example.test,2\n乙,8",
    "数据如上，无结构化结果。",
  ])
    assert.equal(pastedTable(raw), undefined, raw);
});

test("wire validation accepts exactly reconstructed bindings and enforces byte cap", () => {
  const snapshot = visual(line, table)!;
  const wire = visualSurface("viz_ok", snapshot)!;
  assert.deepEqual(checkedSurface(wire), wire);
  const mess = structuredClone(wire);
  mess.createSurface.components[1]!.data["@path"] = "/plot1";
  assert.equal(checkedSurface(mess), undefined);
  const extra = structuredClone(wire);
  Object.assign(extra.createSurface.dataModel.plot0!, { caption: "bad" });
  assert.equal(checkedSurface(extra), undefined);
  for (const x of [
    true,
    null,
    "",
    {},
    [],
    { ...wire, version: "0.9" },
    { ...wire, createSurface: { ...wire.createSurface, sendDataModel: true } },
  ]) {
    assert.equal(checkedSurface(x), undefined);
  }
  const large: VisualData = {
    ...data,
    rows: Array.from({ length: 48 }, (_, i) => ({ label: "市".repeat(35) + i, values: [1, 2] })),
  };
  assert.ok(validData(large));
  assert.equal(
    visualSurface("viz_large", {
      requiresPortfolio: false,
      blocks: [
        { component: "LineChart", data: large },
        { component: "LineChart", data: { ...large, title: "其他" } },
      ],
    }),
    undefined,
  );
});

test("one layout per turn, no double charge, no stale layout after cancellation, conflict or error", async () => {
  let calls = 0;
  const run = new TurnVisuals("compare", async () => {
    calls++;
    return plan;
  });
  assert.equal(await run.plan(), undefined);
  run.add(source);
  run.add(source);
  const [a, b] = await Promise.all([run.plan(), run.plan()]);
  assert.equal(calls, 1);
  assert.deepEqual(a, b);
  assert.equal(a?.blocks.length, 2);
  const bad = new TurnVisuals("compare", async () => {
    throw Error("provider offline");
  });
  bad.add(source);
  assert.equal(await bad.plan(), undefined);
  const stopped = new TurnVisuals("compare", async (_payload, signal) => {
    await Promise.resolve();
    assert.ok(signal.aborted);
    return plan;
  });
  stopped.add(source);
  const pending = stopped.plan();
  stopped.cancel();
  assert.equal(await pending, undefined);
  const changed = new TurnVisuals("compare", async () => plan);
  changed.add(source);
  const inFlight = changed.plan();
  changed.add({ data: { ...data, title: "新查询" }, requiresPortfolio: false });
  assert.equal(await inFlight, undefined);
  assert.equal(await changed.plan(), undefined);
});

test("writer guidance stays out of the question and compares ends without implying a steady trend", async () => {
  const question = "核对两项业务，列出明细";
  const turn = new TurnVisuals(question, async (input) => {
    assert.equal(input.question, question);
    return plan;
  });
  const uneven = structuredClone(source);
  uneven.data.rows[1]!.values[0] = 18;
  turn.add(uneven);
  const prompt = turn.writerRequest("context\n" + question);
  assert.ok(prompt.startsWith("context\n<question>" + question + "</question>"));
  const [facts] = turn.observations();
  assert.ok(facts && "change" in facts);
  assert.equal(facts.change[0]!.monotonic, false);
  assert.equal(facts.change[0]!.falls, 1);
  assert.equal(facts.change[0]!.rises, 2);
  assert.equal(facts.gap?.lastHigher, "甲公司");
  const layout = await turn.plan();
  assert.equal(layout?.blocks.length, 2);
  assert.doesNotMatch(JSON.stringify(layout), /question|monotonic|lastHigher/);
});

test("capability and current access gate the entire live and replayed composite", () => {
  const snapshot = resolveLayout([source, { data: { ...data, title: "账号" }, requiresPortfolio: true }], {
    singleValue: false,
    widgets: [line, { ...table, source: "d2" }],
  })!;
  const card: CompositionCard = { kind: "composition", cardId: "viz_demo", snapshot };
  const options = {
    supportsA2UI: true,
    supportsComposition: true,
    supportsCompanionV1: true,
    supportsPrivateResearch: true,
    supportsMacroSignalCard: true,
    hasPortfolioAccess: true,
  };
  const state = {
    hasPortfolioAccess: true,
    briefings: [],
    items: [{ status: "completed", origin: "chat", cards: [card, card] }],
  } as unknown as UserAgentStateResponse;
  const project = (o = options) =>
    adaptUserAgentSseEventForClient({ type: "card", operationId: "demo", card }, o);
  for (const deny of [{ hasPortfolioAccess: false }, { supportsComposition: false }, { supportsA2UI: false }]) {
    assert.equal(project({ ...options, ...deny }), null);
  }
  const event = project();
  assert.ok(event?.type === "card" && event.card.kind === "composition");
  assert.equal(event.card.snapshot, undefined);
  assert.ok(event.card.requiresPortfolio);
  assert.deepEqual(adaptUserAgentStateForClient(state, options).items[0]!.cards, [event.card]);
  assert.deepEqual(
    adaptUserAgentStateForClient({ ...state, hasPortfolioAccess: false }, options).items[0]!.cards,
    [],
  );
  state.items[0]!.status = "failed";
  assert.deepEqual(adaptUserAgentStateForClient(state, options).items[0]!.cards, []);
});

test("independent tool calls join comparable metric columns in question order with real period gaps", async () => {
  let menus = 0;
  const turn = new TurnVisuals("先比较 BETA 和 ALPHA 的利润率", async (input) => {
    menus++;
    assert.equal(input.datasets.length, 1);
    assert.deepEqual(
      input.datasets[0]!.columns.map((c) => c.name),
      ["BETA", "ALPHA"],
    );
    return plan;
  });
  const series = (name: string, start: number): VisualData => ({
    title: "营业利润率",
    key: "季末",
    axis: "time",
    columns: [{ name, unit: "%" }],
    rows: [1, 2, 3, 4].map((i) => ({ label: "2026-0" + (i + start), values: [start + i] })),
  });
  turn.add({ data: series("ALPHA", 1), requiresPortfolio: false });
  turn.add({ data: series("BETA", 0), requiresPortfolio: false });
  const snapshot = await turn.plan();
  assert.equal(menus, 1);
  assert.deepEqual(
    snapshot!.blocks[0]!.data.rows.map((r) => r.values),
    [
      [1, null],
      [2, 2],
      [3, 3],
      [4, 4],
      [null, 5],
    ],
  );
  const invalid = new TurnVisuals("compare", async () => plan);
  invalid.add({ data: series("A", 1), requiresPortfolio: false });
  invalid.add({ data: { ...series("B", 1), columns: [{ name: "B", unit: "USD" }] }, requiresPortfolio: false });
  assert.equal(await invalid.plan(), undefined);
});
