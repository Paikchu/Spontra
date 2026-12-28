import assert from "node:assert/strict";
import test from "node:test";
import { companyLayerStatuses, type CompanyHealth } from "./company-status.ts";
import { featureRuns } from "./business-map.ts";

test("an expectations refresh cannot mark an independent valuation in progress", async () => {
  const db = { prepare: () => ({ bind: () => ({ all: async () => ({
    results: ["expectations", "valuation"].map((skill_id, i) => ({
      skill_id, ticker: "TEST" + i, status: "running", updated_at: "2026-12-01", created_at: "2026-12-01",
    })),
  }) }) }) };
  const active = await featureRuns(db as unknown as D1Database);
  assert.deepEqual([...active.keys()], ["valuation:TEST1"]);
});

const settings = { automaticCollection: true, generation: { filings: true, tree: true, valuation: false } };
const feature = () => ({ on: true, publishedAt: "2026-12-09", run: null, progress: [], failure: null });
const base = (): Parameters<typeof companyLayerStatuses>[0] => ({
  dataEnabled: true,
  latestPeriodEnd: "2026-11-01",
  task: null,
  collection: null,
  publication: { status: "ready", outdated: false, periods: ["2026-11-01", "2026-08-02"], reasons: [] },
  features: { filings: feature(), tree: feature(), valuation: { ...feature(), on: false, publishedAt: null } },
});
const health: CompanyHealth = { unverifiedForm: null, latestEarningsRun: null };

test("a prior publication cannot hide a failed earnings research run", () => {
  const c = base();
  const failed: CompanyHealth = { ...health, latestEarningsRun: "failed" };
  const status = () => companyLayerStatuses(c, settings, failed).filings;
  assert.equal(status().code, "partial");
  assert.match(status().detail!, /此前发布/);
  assert.equal(companyLayerStatuses(c, settings, health).filings.code, "ready");
  c.features.filings.publishedAt = null;
  assert.equal(status().code, "failed");
  c.features.filings.run = "running";
  assert.equal(status().code, "running");
  c.features.filings.run = null;
  c.features.filings.on = false;
  assert.equal(status().code, "disabled");
});

test("valuation honors the global pause separately from manual publications", () => {
  const c = base();
  assert.equal(companyLayerStatuses(c, settings, health).map.code, "ready");
  assert.equal(companyLayerStatuses(c, settings, health).valuation.code, "paused");
  c.latestPeriodEnd = "2027-02-01";
  const states = companyLayerStatuses(c, settings, health);
  assert.equal(states.map.code, "outdated");
  assert.match(states.map.detail!, /2027-02-01.*2026-11-01/);
  assert.equal(states.valuation.code, "paused");
  const enabled={...settings,generation:{...settings.generation,valuation:true}};
  assert.equal(companyLayerStatuses(c,enabled,health).valuation.code,"disabled");
  c.features.valuation.on=true;
  assert.equal(companyLayerStatuses(c,enabled,health).valuation.code,"pending");
});

test("an unverified formal filing remains visible as partial", () => {
  const states = companyLayerStatuses(base(), settings, { ...health, unverifiedForm: "10-Q" });
  assert.equal(states.map.code, "partial");
  assert.match(states.map.detail!, /10-Q/);
});

test("a scheduled retry identifies the failed branch and never overrides a new active run", () => {
  const c = base();
  c.features.tree.retries = [{ task: "research-business", attempts: 2, at: "2026-12-17T09:30:00Z", reason: "公司业务研究未完成。" }];
  c.features.tree.run = "queued";
  const retry = companyLayerStatuses(c, settings, health).tree;
  assert.equal(retry.code, "retrying");
  assert.match(retry.detail!, /已失败 2 次/);
  assert.equal(retry.retryAt, c.features.tree.retries[0]!.at);
  c.features.tree.run = "running";
  assert.equal(companyLayerStatuses(c, settings, health).tree.code, "running");
  c.features.tree.run = null;
  assert.equal(companyLayerStatuses(c, settings, health).tree.code, "ready");
});

test("a completed retry clears past failures, and other skills keep their own latest outcome", () => {
  const c = base();
  c.features.valuation.on = true;
  const enabled = { ...settings, generation: { ...settings.generation, valuation: true } };
  const current = { ...health, latestEarningsRun: "completed", latestValuationRun: "failed", latestBusinessRun: "failed" };
  const result = companyLayerStatuses(c, enabled, current);
  assert.equal(result.filings.code, "ready");
  assert.equal(result.valuation.code, "failed");
  assert.equal(result.tree.code, "partial");
  c.features.valuation.run = "running";
  assert.equal(companyLayerStatuses(c, enabled, current).valuation.code, "running");
});
