import assert from "node:assert/strict";
import test from "node:test";
import { checkFinancialInputs, companyLayerStatuses, type CompanyHealth } from "./company-status.ts";

const settings = { automaticCollection: true, generation: { filings: true, tree: true, valuation: true } };
const feature = () => ({ on: true, publishedAt: "2026-12-09", run: null, progress: [], failure: null });
const base = (): Parameters<typeof companyLayerStatuses>[0] => ({
  dataEnabled: true, latestPeriodEnd: "2026-11-01", task: null, collection: null,
  publication: { status: "ready", outdated: false, periods: ["2026-11-01","2026-08-02"], reasons: [] },
  features: { filings: feature(), tree: feature(), valuation: feature() },
});
const health: CompanyHealth = { unverifiedForm: null, valuationPeriod: "2026-11-01", valuationStatus: "ready", attemptStatus: "succeeded", attemptResult: "ready" };

test("a prior publication cannot hide a failed reading of the current statement source", () => {
  const c = base();
  const failed = { ...health, failedDisclosure:"10-Q", failedDisclosureDate:"2026-12-15" };
  const status = () => companyLayerStatuses(c,settings,failed).filings;
  assert.equal(status().code,"partial");
  assert.match(status().detail!, /2026-12-15 10-Q.*此前发布/);
  assert.equal(companyLayerStatuses(c,settings,health).filings.code,"ready");
  c.features.filings.publishedAt = null;
  assert.equal(status().code,"failed");
  c.features.filings.run = "running";
  assert.equal(status().code,"running");
  c.features.filings.run = null;
  c.features.filings.on = false;
  assert.equal(status().code,"disabled");
});

test("publication and valuation dates are checked even after a successful collection", () => {
  const c = base();
  assert.equal(companyLayerStatuses(c, settings, health).map.code, "ready");
  c.latestPeriodEnd = "2027-02-01";
  const states = companyLayerStatuses(c, settings, health);
  assert.equal(states.map.code, "outdated");
  assert.match(states.map.detail!, /2027-02-01.*2026-11-01/);
  assert.equal(states.valuation.code, "outdated");
  c.features.valuation.run = "running";
  assert.equal(companyLayerStatuses(c, settings, health).valuation.code, "running");
});

test("a failed formal replacement, an incomplete assessment and an earlier partial baseline stay visible", () => {
  const states = companyLayerStatuses(base(), settings, { ...health, unverifiedForm:"10-Q", attemptStatus:"empty", attemptResult:"insufficient" });
  assert.equal(states.map.code, "partial");
  assert.match(states.map.detail!, /10-Q/);
  assert.equal(states.valuation.code, "partial");
  assert.match(states.valuation.detail!, /保留.*2026-11-01/);
  const missing = companyLayerStatuses(base(), settings, {...health, valuationMissing:"cash,capex_ttm"});
  assert.match(missing.valuation.detail!, /期末现金、近四季资本开支/);
  assert.equal(companyLayerStatuses(base(), settings, {...health, valuationStatus:"insufficient"}).valuation.code, "partial");
});

test("a scheduled retry identifies the failed branch and never overrides a new active run", () => {
  const c = base();
  c.features.tree.retries = [{ task:"business-guide", attempts:2, at:"2026-12-17T09:30:00Z", reason:"公司业务未通过发布校验。" }];
  c.features.tree.run = "queued";
  const retry = companyLayerStatuses(c, settings, health).tree;
  assert.equal(retry.code, "retrying");
  assert.match(retry.detail!, /已失败 2 次/);
  assert.equal(retry.retryAt,c.features.tree.retries[0]!.at);
  c.features.tree.run = "running";
  assert.equal(companyLayerStatuses(c, settings, health).tree.code, "running");
  c.features.tree.run = null;
  assert.equal(companyLayerStatuses(c, settings, health).tree.code, "ready");
});

test("a live financial check distinguishes missing, prior period, unaudited and supplementary inputs", () => {
  const cash = { id:"cash",label:"Cash",unit:"USD",currency:"USD",periodEnd:"2026-09-30",periodStart:null,
    periodType:"instant" as const,basis:"reported" as const,formula:null,rationale:null,sourceRefs:["test"],value:1 };
  const actual = checkFinancialInputs({currency:"USD",financialPeriodEnd:cash.periodEnd, missing:["finance_leases","finance_leases: unknown"],
    facts:[cash,{...cash,id:"debt",periodEnd:"2026-06-30"}, {...cash,id:"capex_ttm",currency:"CAD"},
      {...cash,id:"net_income_ttm",sourceRefs:[]}, {...cash,id:"revenue_ttm",periodType:"ttm",sourceRefs:["424B4:table-0"]}]});
  assert.deepEqual(actual.supplemental,["近四季营收"]);
  assert.deepEqual(actual.leases,["融资租赁"]);
  assert.deepEqual(actual.missing,["近四季营业利润","近四季净利润","近四季经营现金流","近四季资本开支","期末借款","当季稀释股数"]);
});
