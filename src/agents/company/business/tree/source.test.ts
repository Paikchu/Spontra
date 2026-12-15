import assert from "node:assert/strict";
import test from "node:test";
import type { AnalysisEnv } from "../../../../operations.ts";
import { treeLibrary } from "./source.ts";

test("a blocked amendment does not replace an issuer's full annual business section", async () => {
  const ref = { ticker: "TEST", accession: "annual", version: "a" };
  const filing = { documentUrl: "https://www.sec.gov/annual", form: "10-K", reportDate: "2025-12-31", filedAt: "2026-01-25" };
  const rows = [
    { status: "blocked", filing: { ...filing, accession: "amendment", form: "10-K/A", filedAt: "2026-04-30" } },
    { status: "ready", filing: { ...filing, accession: "annual" }, ref },
  ];
  const env = {
    DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: rows.map(row => ({ payload: JSON.stringify(row) })) }) }) }) },
    SEC_FILINGS: { get: async () => ({ text: async () => JSON.stringify({ ref, filing, blocks: [] }) }) },
  } as unknown as AnalysisEnv;
  const entries = await treeLibrary(env, "TEST", []).documents();
  assert.deepEqual(entries.map(e => e.title), ["10-K filed 2026-01-25"]);
});
