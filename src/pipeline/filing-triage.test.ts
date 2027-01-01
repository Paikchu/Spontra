import assert from "node:assert/strict";
import test from "node:test";
import { verifiedBrief } from "./filing-triage.ts";
import { ownershipActivity } from "./sec-activity.ts";
import { usefulTitle } from "../foundation/sec-filings/sec-events/brief.ts";
import { eventImportance } from "../foundation/sec-filings/sec-events/events-runtime.ts";
import type { CompanyEvent } from "../foundation/sec-filings/sec-events/events-contract.ts";

const f = {
  ticker: "TEST",
  cik: "11",
  accession: "0000000011-26-000123",
  filedAt: "2026-09-01",
  reportDate: "2026-08-30",
  companyName: "Example",
  form: "8-K",
  items: "5.07",
  primaryDocument: "item.htm",
  documentUrl: "",
  indexUrl: "",
};
const vote = {
  headline: "两名董事候选人当选",
  facts: "股东选举两名董事。",
  type: "vote",
  importance: "normal",
  reason: "常规董事选举。",
  evidenceIds: [1],
};
const text = "The shareholders elected two directors.";
const triage = (form: string, items: string, input: object = {}, partial = false) =>
  verifiedBrief({ ...f, form, items }, { ...vote, ...input }, text, partial, "now").decision;

test("vote controls require routine, complete, single item decisions; no automatic headline upgrade", () => {
  assert.equal(triage("8-K", "5.07")?.subtype, "vote");
  assert.equal(triage("8-K", "5.07,5.01")?.subtype, undefined);
  assert.equal(triage("8-K", "5.07,5.01")?.route, "event");
  assert.equal(triage("8-K", "5.07", { importance: "key" })?.route, "event");
  assert.equal(triage("8-K", "5.07", {}, true)?.route, "review");
  assert.equal(
    eventImportance({ class: "vote", form: "8-K", items: ["5.07"], summary: vote } as unknown as CompanyEvent),
    "normal",
  );
});
test("periodic, earnings release, nonfinancial foreign disclosure and incomplete notices route separately", () => {
  for (const form of ["10-Q", "10-K", "20-F", "40-F"])
    assert.equal(triage(form, "", { type: "other" })?.route, "earnings");
  assert.equal(triage("6-K", "", { type: "other" })?.route, "brief");
  assert.equal(triage("6-K", "", { type: "earnings" })?.route, "earnings");
  assert.equal(triage("8-K", "2.02,9.01", { type: "earnings" })?.route, "earnings");
  for (const item of ["1.03", "4.02", "2.04", "1.05", "5.01"])
    assert.equal(triage("8-K", item, { type: "other" })?.route, "event");
  assert.equal(triage("8-K", "8.01", { type: "verify", importance: "routine" })?.route, "review");
});
test("placeholder, missing evidence and invented numbers are not briefs", () => {
  for (const [form, label] of [
    ["4", "4 申报"],
    ["8-K", "8-K filing"],
    ["X", "公司发布了一份公告"],
    ["6-K", "Form 6-K"],
  ]) {
    assert.equal(usefulTitle(label, form), null);
  }
  assert.throws(() => triage("8-K", "5.07", { headline: "公司发布了一份公告" }));
  assert.throws(() => triage("8-K", "5.07", { evidenceIds: [100] }));
  assert.throws(() => triage("8-K", "5.07", { headline: "选举 999 名新董事" }));
});
test("F includes tax or exercise payment; only identified dividend units qualify for grouping", () => {
  const xml = (code: string, d: boolean, notes: string) => {
    const tag = d ? "derivativeTransaction" : "nonDerivativeTransaction";
    return `<ownershipDocument><issuer><issuerCik>11</issuerCik></issuer>
      <reportingOwner><rptOwnerCik>12</rptOwnerCik><rptOwnerName>Test Person</rptOwnerName></reportingOwner>
      <${tag}><securityTitle><value>${d ? "Restricted Stock Units" : "Common Stock"}</value></securityTitle>
      <transactionDate><value>2026-09-01</value></transactionDate><transactionCode>${code}</transactionCode>
      <transactionShares><value>0.456</value></transactionShares><transactionPricePerShare><value>0</value></transactionPricePerShare>
      <transactionAcquiredDisposedCode><value>${d ? "A" : "D"}</value></transactionAcquiredDisposedCode>
      <directOrIndirectOwnership><value>D</value></directOrIndirectOwnership></${tag}><footnote>${notes}</footnote></ownershipDocument>`;
  };
  const parse = (s: string) => ownershipActivity({ ...f, form: "4" }, s, "now");
  const paid = xml("F", false, "");
  assert.match(parse(paid)!.headline, /0.456 股支付税款或行权款/);
  assert.equal(parse(paid)!.decision?.group?.shares, 0.456);
  assert.equal(parse(paid + paid), null);
  assert.equal(parse(xml("A", true, "regular award")), null);
  assert.equal(parse(xml("A", true, "Dividend equivalents for restricted stock units"))?.decision?.subtype, "dividend");
});
