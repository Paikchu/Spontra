import test from "node:test";
import assert from "node:assert/strict";
import { calculate, chooseMethods, compare, priceGap, type ModelCase } from "./calculator.ts";

const company: ModelCase = {
  kind: "operating",
  revenue: 1000,
  shares: 100,
  dilutedShares: 110,
  debt: 150,
  cash: 60,
  otherClaims: 10,
  growth: 0,
  margin: 0.25,
  tax: 0.2,
  depreciation: 0.05,
  capex: 0.1,
  workingCapital: 0.02,
  interest: 0.03,
  shareGrowth: 0,
  discount: 0.1,
  perpetualGrowth: 0,
  terminalReturn: 0.15,
  pe: 20,
  evRevenue: 5,
  evEbitda: 10,
};
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8, a + " != " + b);

test("independent five-year cash flows, equity bridge and matching per-share denominators", () => {
  const dcf = calculate(company, "dcf");
  assert.equal(dcf.years.length, 5);
  near(dcf.years[0]!.fcff!, 130);
  near(dcf.years[0]!.earnings, 176);
  near(dcf.years[0]!.eps, 1.6);
  near(dcf.price, ([1, 2, 3, 4, 5].reduce((s, y) => s + 130 / 1.1 ** y, 0) + 2000 / 1.1 ** 5 - 100) / 100);
  near(calculate(company, "pe").price, 32);
  near(calculate(company, "evRevenue").price, 49);
  near(calculate(company, "evEbitda").price, 29);
  const sensitivity = calculate({ ...company, growth: [0.2, 0.1, 0, 0, 0], shareGrowth: 0.1 }, "pe");
  near(sensitivity.years[4]!.revenue!, 1320);
  near(sensitivity.years[0]!.eps, 211.2 / 121);
});

test("SOTP applies the net bridge only once, with reconciled forward segments", () => {
  const segments = [
    { name: "订阅", revenue: 600, growth: 0.1, metric: "evRevenue" as const, multiple: 4 },
    { name: "设备", revenue: 400, growth: -0.15, metric: "evEbitda" as const, margin: 0.2, multiple: 8 },
  ];
  near(calculate({ ...company, segments }, "sotp").price, (660 * 4 + 340 * 0.2 * 8 - 100) / 100);
  assert.throws(() => calculate({ ...company, segments: segments.slice(0, 1) }, "sotp"));
  assert.throws(() => calculate({ ...company, segments, growth: 0.1 }, "sotp"));
});

test("financial institutions use book equity without treating deposits as industrial debt", () => {
  const bank: ModelCase = {
    kind: "financial",
    book: 1000,
    shares: 100,
    roe: 0.12,
    payout: 1,
    discount: 0.1,
    perpetualGrowth: 0,
    terminalReturn: 0.12,
    pb: 1.3,
  };
  near(calculate(bank, "residual").price, 12);
  near(calculate(bank, "pb").price, 13);
  assert.throws(() => calculate(bank, "evRevenue"));
  assert.throws(() => calculate(company, "residual"));
});

test("model applicability blocks invalid and underdetermined valuations", () => {
  assert.throws(() => calculate({ ...company, margin: -0.05 }, "pe"));
  assert.throws(() => calculate({ ...company, discount: 0.04, perpetualGrowth: 0.04 }, "dcf"));
  assert.throws(() => calculate({ ...company, terminalReturn: 0.02, perpetualGrowth: 0.03 }, "dcf"));
  assert.throws(() => calculate({ ...company, shares: 0 }, "evRevenue"));
  assert.throws(() => calculate({ ...company, cash: NaN }, "evRevenue"));
  assert.throws(() => calculate({ ...company, growth: [0.01, 0.02] }, "dcf"));
  assert.throws(() => calculate({ ...company, kind: "cyclical" }, "pe"));
  assert.ok(!chooseMethods({ ...company, margin: -0.1 }).includes("pe"));
});

test("price only affects implied hurdles, changes reconcile and do not absorb method changes", () => {
  const changes = compare(company, { ...company, growth: 0.1, pe: 22 }, "pe");
  near(
    changes.reduce((s, c) => s + c.impact, 0),
    38.72 - 32,
  );
  assert.equal(changes.length, 2);
  const model = calculate(company, "pe");
  for (const price of [10, 30, 100, 200]) {
    const gap = priceGap(model, price);
    near(gap.required!, price / 20);
    near(gap.relative, 32 / price - 1);
    near(gap.discount, 1 - price / 32);
    near(model.price, 32);
  }
  near(priceGap(calculate(company, "evRevenue"), 50).required!, 1020);
  assert.throws(() => priceGap(model, 0));
});

test("do not assume missing debt is zero, or charge a reinvestment funding deficit twice", () => {
  assert.throws(() => calculate({ ...company, debt: undefined }, "dcf"), /资本结构/);
  const growthProject = calculate({ ...company, capex: [0.6, 0.6, 0.05, 0.05, 0.05] }, "evRevenue");
  near(growthProject.fundingShortfall!, 680);
  near(growthProject.price, 49);
});
