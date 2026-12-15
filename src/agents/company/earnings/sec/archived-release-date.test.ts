import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import type { DisclosureArchiveEnv } from "../../../../foundation/financials/data/disclosure-audit.ts";
import { sha256 } from "../../../../lib/sha256.ts";
import { mergeCompanyFilings } from "../quarter-merge.ts";
import type { SecFilingWithSummary } from "./sec.ts";
import { announcementInReport, archivedReleaseDates } from "./archived-release-date.ts";

const filed = "2024-03-12";
const primary = "<div>Item 2.02 Results of Operations and Financial Condition</div>" +
  "<p>On March 11, 2024, Example Inc. issued a press release announcing financial results for its fiscal third quarter ended February 29, 2024.</p>";

test("an original dated announcement identifies the quarter, while preliminary, hidden and unrelated updates do not", () => {
  assert.deepEqual(announcementInReport(primary,filed),{end:"2024-02-29",announcement:"2024-03-11"});
  const annual = "<p>ITEM 2.02. 3 ITEM 9.01. 3</p><p>ITEM 2.02. On February 1, 2024, Example Inc. announced its fourth quarter 2023 and year ended December 31, 2023 financial results.</p>";
  assert.deepEqual(announcementInReport(annual,"2024-02-01"),{end:"2023-12-31",announcement:"2024-02-01"});
  for (const suspect of [
    primary.replace("February 29","February 30"), primary.replace("March 11","March 13"),
    primary.replace("financial results","preliminary results"), primary.replace("Item 2.02","Item 8.01"),
    primary.replace("issued","will issue"), '<div style="display:none">'+primary+'</div>',
  ]) assert.equal(announcementInReport(suspect,filed),null);
});

test("legacy filings missing the item index may take a verified archive date only for the same issuer and period", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(()=>db.close());
  db.exec("CREATE TABLE sec_cache (cache_key TEXT PRIMARY KEY,payload TEXT)");
  const ticker = "TEST", accessionNumber = "0000000011-24-000011";
  const url = "https://www.sec.gov/Archives/edgar/data/11/000000001124000011/result.htm";
  const hash = await sha256(primary);
  const key = ["financial-disclosures","v1",ticker,accessionNumber,await sha256(url),hash,"source.html"].join("/");
  db.prepare("INSERT INTO sec_cache VALUES (?,?)").run("sec:disclosure-audit:v1:TEST:example", JSON.stringify({
    source:{ticker,accessionNumber,form:"8-K",documentUrl:url,filedAt:filed},rawKey:key,contentSha256:hash,sourceBytes:primary.length,
  }));
  let raw = primary, reads = 0;
  const env: DisclosureArchiveEnv = {
    DB:{prepare:(sql:string)=>({bind:(...args:SQLInputValue[])=>({all:async()=>({results:db.prepare(sql).all(...args)})})})} as unknown as D1Database,
    SEC_FILINGS:{get:async k=>{reads++;assert.equal(k,key);return {text:async()=>raw};},put:async()=>assert.fail("read only")},
  };
  const page = (cik = "11",end = "2024-02-29") => mergeCompanyFilings({
    filings:[{ ticker,cik,form:"10-Q",accessionNumber:"0000000011-24-000012",filingDate:filed,reportDate:end,summary:null } as SecFilingWithSummary],
    persistedBundles:[],events:[],fiscalPeriods:new Map(),displayDisclosureDate:true,
  }).filings;
  assert.deepEqual([...(await archivedReleaseDates(env,ticker,page()))],[["2024-02-29","2024-03-11"]]);
  assert.equal(reads,1);
  assert.equal((await archivedReleaseDates(env,ticker,page("12"))).size,0);
  assert.equal(reads,1);
  assert.equal((await archivedReleaseDates(env,ticker,page("11","2024-02-28"))).size,0);
  raw = primary + "tampered";
  assert.equal((await archivedReleaseDates(env,ticker,page())).size,0);
  const matched = page();
  matched[0]!.reportBundle!.sources.push({form:"8-K",disclosureKind:"earnings-release",filingDate:"2024-03-10"});
  const before = reads;
  assert.equal((await archivedReleaseDates(env,ticker,matched)).size,0);
  assert.equal(reads,before);
});
