import assert from "node:assert/strict";
import test from "node:test";
import { companyLayerStatuses, type CompanyHealth } from "./company-status.ts";

const settings = { automaticCollection: true, generation: { filings: true, tree: true, valuation: true } };
const feature = () => ({ on: true, publishedAt: "2026-12-09", run: null, progress: [], failure: null });
const base = (): Parameters<typeof companyLayerStatuses>[0] => ({
  dataEnabled: true, latestPeriodEnd: "2026-11-01", task: null, collection: null,
  publication: { status: "ready", outdated: false, periods: ["2026-11-01","2026-08-02"], reasons: [] },
  features: { filings: feature(), tree: feature(), valuation: feature() },
});
const health: CompanyHealth = { unverifiedForm: null, valuationPeriod: "2026-11-01", valuationStatus: "ready", attemptStatus: "succeeded", attemptResult: "ready" };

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
  c.features.tree.retry = { task:"tree", attempts:2, at:"2026-12-17T09:30:00Z", reason:"业务脑图未通过发布校验。" };
  c.features.tree.run = "queued";
  const retry = companyLayerStatuses(c, settings, health).tree;
  assert.equal(retry.code, "retrying");
  assert.match(retry.detail!, /已失败 2 次/);
  assert.equal(retry.retryAt,c.features.tree.retry.at);
  c.features.tree.run = "running";
  assert.equal(companyLayerStatuses(c, settings, health).tree.code, "running");
  c.features.tree.run = null;
  assert.equal(companyLayerStatuses(c, settings, health).tree.code, "ready");
});
