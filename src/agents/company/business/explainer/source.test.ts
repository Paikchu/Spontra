import assert from "node:assert/strict";
import test from "node:test";
import type { AnalysisEnv } from "../../../../operations.ts";
import { businessLibrary } from "./source.ts";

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
  const entries = await businessLibrary(env, "TEST", []).documents();
  assert.deepEqual(entries.map(e => e.title), ["10-K filed 2026-01-25"]);
});

test("a newly reorganized segment is grounded in the quarterly report when the annual uses old names", async () => {
  const { selectBusinessSection } = await import("./source.ts");
  const doc = (title: string, paragraphs: string[], form: string) => ({
    filing: { form, filedAt: form === "10-K" ? "2026-07-31" : "2026-10-30" },
    blocks: paragraphs.map((text, i) => ({ documentId: "doc", kind: "paragraph", readingText: text, sourceUrl: "https://www.sec.gov/" + form,
      title: i === paragraphs.length - 1 ? "Next section" : title })),
  }) as unknown as import("../../../../foundation/filing-material/contract.ts").MaterialSnapshot;
  const old = doc("Former business", ["Our business includes a wide range of infrastructure products.", "Other"], "10-K");
  const current = doc("Enterprise Systems", ["Our Enterprise Systems segment primarily comprises:", "•", "Data Tools, including Data Server.", "Next section"], "10-Q");
  const section = selectBusinessSection([old, current], "Enterprise Systems", 6000)!;
  assert.equal(section.url, "https://www.sec.gov/10-Q");
  assert.match(section.text, /Data Tools/);
  assert.doesNotMatch(section.text, /Next section/);
  assert.equal(selectBusinessSection([old], "Enterprise Systems", 6000), null);
});
