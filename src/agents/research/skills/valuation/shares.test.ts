import assert from "node:assert/strict";
import test from "node:test";
import { secArchiveDocumentUrl, secArchiveRoot } from "../../../../foundation/sec-archive/sec-sources.ts";
import { extractFilingDisclosures } from "../../../../foundation/financials/runtime/disclosure-extraction.ts";
import { shareInputs } from "./shares.ts";

const accession = "0000000042-26-000001";
const start = "2026-07-01", end = "2026-09-30";
const source = { ticker: "DEMO", form: "10-Q", filedAt: "2026-11-01", accessionNumber: accession,
  documentUrl: secArchiveDocumentUrl(secArchiveRoot(42, accession), "quarter.htm"), reportDate: end };
const context = (id: string, from?: string, member?: string, to = end) =>
  '<xbrli:context id="' + id + '"><xbrli:entity><xbrli:identifier scheme="CIK">42</xbrli:identifier>' +
  (member ? '<xbrli:segment><xbrldi:explicitMember dimension="us-gaap:StatementClassOfStockAxis">us-gaap:' +
    member + '</xbrldi:explicitMember></xbrli:segment>' : '') + '</xbrli:entity><xbrli:period>' +
  (from ? '<xbrli:startDate>' + from + '</xbrli:startDate><xbrli:endDate>' + to + '</xbrli:endDate>'
    : '<xbrli:instant>' + to + '</xbrli:instant>') + '</xbrli:period></xbrli:context>';
const fact = (id: string, n: number, concept = "CommonStockSharesOutstanding") =>
  '<ix:nonFraction name="us-gaap:' + concept + '" unitRef="s" contextRef="' + id + '" decimals="-5" scale="6">'
  + n + '</ix:nonFraction>';
const weighted = "WeightedAverageNumberOfDilutedSharesOutstanding";
const read = (values: string, measure = "xbrli:shares", cik = 42) => {
  const html = '<html xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:xbrldi="http://xbrl.org/2006/xbrldi" ' +
    'xmlns:ix="http://www.xbrl.org/2013/inlineXBRL" xmlns:us-gaap="http://fasb.org/us-gaap/2026">' +
    '<xbrli:unit id="s"><xbrli:measure>' + measure + '</xbrli:measure></xbrli:unit>' +
    context("spot") + context("class", undefined, "CommonClassAMember") + context("common", undefined, "CommonStockMember")
    + context("preferred", undefined, "SeriesAPreferredStockMember") + context("cover", undefined, undefined, "2026-10-11")
    + context("q", start) + context("annual", "2025-10-01") + context("ytd", "2026-01-01") + values + "</html>";
  return shareInputs(extractFilingDisclosures(html, source), start, end, cik);
};

test("capital keeps consolidated end-of-period shares separate from class counts, cover dates and weighted periods", () => {
  const s = read(fact("spot", 420) + fact("class", 345) + fact("preferred", 3) + fact("cover", 430)
    + fact("q", 431.5, weighted) + fact("ytd", 417, weighted) + fact("annual", 402, weighted));
  assert.equal(s.shares?.amount, 420e6);
  assert.equal(s.shares?.scale, 1);
  assert.equal(s.dilutedShares?.amount, 431.5e6);
  assert.match(s.dilutedShares!.quote, /2026-07-01 至 2026-09-30/);
  assert.equal(read(fact("annual", 402, weighted)).dilutedShares?.amount, 402e6);
  assert.equal(read(fact("common", 401, "SharesOutstanding")).shares?.amount, 401e6);
});

test("ambiguous or mismatched quantities remain unfilled", () => {
  assert.equal(read(fact("spot", 420) + fact("spot", 422)).shares, undefined);
  assert.equal(read(fact("spot", 420), "iso4217:USD").shares, undefined);
  assert.equal(read(fact("spot", 420), "xbrli:shares", 41).shares, undefined);
  assert.equal(read(fact("cover", 419) + fact("class", 345) + fact("preferred", 1)).shares, undefined);
  assert.equal(read(fact("ytd", 417, weighted)).dilutedShares, undefined);
});
