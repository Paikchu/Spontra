import assert from "node:assert/strict";
import test from "node:test";
import { extractFingerprint, type PeriodExtract } from "./period-extract.ts";

test("a correction to an old line or source refreshes the period extract even if ledger totals stay unchanged", async () => {
  const ticker = "TEST", periodEnd = "2026-09-30";
  const ledger: PeriodExtract["ledger"] = { periodEnd, rows: [], nodes: [], flags: [], sources: [] };
  const detail = (label: string, accession: string): PeriodExtract["data"] => ({
    quarters: [], history: null, fundamentals: null,
    capital: { ticker, schemaVersion: "capital-structure.v1", quarters: [{
      periodEnd: "2025-09-30", cashFlow: null, yearToDate: null,
      balanceSheet: { asOf: "2025-09-30", currency: "USD",
        assets: [{ id: "cash", concept: "", group: "cash", label, value: "10" }],
        liabilities: [], equity: [{ id: "retained", label: "Retained earnings", concept: "", group: "retained", value: "10" }],
        totals: { assets: "10", liabilities: "0", equity: "10", currentAssets: null, currentLiabilities: null },
        source: { accession, url: "https://example.test/statement", form: "10-Q", filedAt: "2025-10-21" },
      },
    }] },
  });
  const digest = (name: string, accession: string) => extractFingerprint(ticker, periodEnd, detail(name, accession), ledger);
  const original = await digest("Cash", "old");
  assert.equal(await digest("Cash", "old"), original);
  assert.notEqual(await digest("Cash and cash equivalents", "old"), original);
  assert.notEqual(await digest("Cash", "amended"), original);
  const data = detail("Cash", "old");
  data.history = { schemaVersion: "revenue-history.v1", ticker, quarters: [], updatedAt: "2026-10-01" };
  const before = await extractFingerprint(ticker, periodEnd, data, ledger);
  data.history.updatedAt = "2026-10-02";
  assert.equal(await extractFingerprint(ticker, periodEnd, data, ledger), before);
});
