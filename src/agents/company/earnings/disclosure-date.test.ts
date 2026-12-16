import assert from "node:assert/strict";
import test from "node:test";
import { earningsDisclosureDay, mergeCompanyFilings } from "./quarter-merge.ts";
import type { FilingReportBundleMeta, FilingReportSourceRef } from "./filings-contract.ts";
import type { SecFilingWithSummary } from "./sec/sec.ts";

const source = (form: string, filingDate: string, disclosureKind: FilingReportSourceRef["disclosureKind"]): FilingReportSourceRef =>
  ({ form, filingDate, disclosureKind, accessionNumber: form + filingDate });
const bundle = (sources: FilingReportSourceRef[]): FilingReportBundleMeta => ({
  topicId: "earnings:2026-09-30", topicKind: "earnings", periodEnd: "2026-09-30",
  artifactSubject: "earnings:2026-09-30", canonicalAccession: sources[0].accessionNumber!, sources, version: 6,
  updatedAt: "2026-12-15T23:30:00Z", headline: "Revised analysis", fiscalPeriod: null,
});
const release = source("8-K", "2026-10-21", "earnings-release");
const formal = source("10-Q", "2026-10-22", "periodic-report");
const call = source("TRANSCRIPT", "2026-12-15", "transcript");

test("a fiscal report keeps its initial earnings release day across later filings, transcripts and edits", () => {
  const topic = bundle([formal, release, call, source("10-Q/A", "2026-11-05", "amendment"), source("NEWS", "2026-10-01", "news")]);
  assert.equal(earningsDisclosureDay(topic), "2026-10-21");
  assert.equal(earningsDisclosureDay(bundle([formal, call])), "2026-10-22");
  assert.equal(earningsDisclosureDay(bundle([call])), null);
  assert.equal(earningsDisclosureDay({ ...topic, topicKind: "event" }), null);
  assert.equal(earningsDisclosureDay(bundle([formal, source("8-K", "2026-09-01", "earnings-release")])), "2026-10-22");
  const preliminary = source("8-K", "2026-10-02", "earnings-release");
  assert.equal(earningsDisclosureDay(bundle([formal, preliminary, release]), [release, formal]), "2026-10-21");
  assert.equal(earningsDisclosureDay(bundle([formal, preliminary, release]), []), "2026-10-21");
  assert.equal(earningsDisclosureDay(bundle([source("6-K", "2026-10-10", "earnings-release"), call])), "2026-10-10");
});

test("the company feed sorts the dated report once and preserves the latest-source cutoff for research", () => {
  const filings = [formal, release, source("8-K", "2026-11-01", "non-earnings-event")].map(s => ({
    accessionNumber: s.accessionNumber, ticker: "TEST", filingDate: s.filingDate, form: s.form, reportDate: "2026-09-30",
    items: s === release ? "2.02" : "", indexUrl: "https://example.test/", summary: null,
  } as SecFilingWithSummary));
  const input = { filings, persistedBundles: [bundle([formal, release, call])], fiscalPeriods: new Map(), events: [] };
  const stream = mergeCompanyFilings({ ...input, displayDisclosureDate: true });
  assert.deepEqual(stream.filings.map(f => f.filing.filingDate), ["2026-11-01", "2026-10-21"]);
  assert.equal(stream.filings[1].filing.accessionNumber, formal.accessionNumber);
  assert.equal(mergeCompanyFilings(input).filings[0].filing.filingDate, "2026-12-15");
  const persistedOnly = mergeCompanyFilings({ ...input, filings: [], displayDisclosureDate: true });
  assert.equal(persistedOnly.filings[0].filing.filingDate, "2026-10-21");
});
