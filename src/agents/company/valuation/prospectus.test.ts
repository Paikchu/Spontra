import assert from "node:assert/strict";
import test from "node:test";
import { sha256 } from "../../../lib/sha256.ts";
import type { DisclosureArchiveEnv } from "../../../foundation/financials/data/disclosure-audit.ts";
import type { FindingData } from "../../../lib/findings-runtime.ts";
import { readProspectusPeriods } from "../../../foundation/financials/data/statement-table.ts";
import { readFilingFacts } from "./filing-facts.ts";
import { prospectusTrailingFacts } from "./prospectus.ts";

const millions = 1_000_000;
const ticker = "TEST", cik = "11", periodEnd = "2026-06-30";
const accession = "0000000011-26-000003", prospectus = "0000000011-26-000002";
const url = (id: string) => "https://www.sec.gov/Archives/edgar/data/11/" + id.replaceAll("-","") + "/issuer.htm";
const src = { ticker, form:"10-Q", accessionNumber:accession, reportDate:periodEnd, filedAt:"2026-07-29", documentUrl:url(accession) };
const offer = { ticker, form:"424B4", accessionNumber:prospectus, reportDate:"", filedAt:"2026-06-09", documentUrl:url(prospectus) };
const at = "2026-08-01T00:00:00Z";
const row = (label:string, cells:string[]) => "<tr><td>" + label + "</td>" + cells.map(c=>"<td>" + c + "</td>").join("") + "</tr>";
function pair(year: number, annual: boolean) {
  const date = annual ? "Year Ended December 31, " : "Three Months Ended March 31, ";
  const header = row("",[date + year]);
  const v = annual ? 100 : 20;
  return "<h2>Consolidated Statements of Operations (in millions)</h2><table>" + header +
    row("Revenue ........",["$ " + v]) + row("Total costs and expenses",[String(v+2)]) +
    row("Income (loss) from operations",["(2)"]) + row("Income (loss) before income taxes",["(3)"]) +
    row("Provision for (benefit from) income taxes",["1"]) + row("Net income (loss)",["$ (4)"]) + "</table>" +
    "<h2>Consolidated Statements of Cash Flows (in millions)</h2><table>" + header +
    row("Net income (loss)",["$ (4)"]) + row("Depreciation",["24"]) + row("Net cash provided by operating activities",["$ 20"]) +
    row("Cash flows from investing activities",[]) + row("Purchases of property, plant, and equipment",[annual ? "(20)" : "(10)"]) +
    row("Other investing activities",["3"]) + row("Net cash used in investing activities",[annual ? "$ (17)" : "$ (7)"]) + "</table>";
}
const html = pair(2025,true) + pair(2026,false) + pair(2025,false);
const quarters = [2026,2025].map((year,i) => ({
  periodType:"3M",periodStart:year+"-04-01",periodEnd:year+"-06-30",currency:"USD",scale:millions,
  sources:[{id:accession,url:src.documentUrl,publishedAt:src.filedAt}],
  figures:{revenue:{value:String(30-i)},operating:{value:"3"},net:{value:"2"}},
})) as unknown as FindingData["quarters"];
const query = {ticker, cik, periodEnd, currency:"USD", flowAccession:accession, researchAsOf:at, quarters};
const fields = ["RevenueFromContractWithCustomerExcludingAssessedTax","OperatingIncomeLoss","NetIncomeLoss","NetCashProvidedByUsedInOperatingActivities","PaymentsToAcquirePropertyPlantAndEquipment"];
function facts() {
  return [2026,2025].flatMap((year,i) => fields.map((name,j) => ({
    id:year+":"+name, concept:{name:"us-gaap:"+name,namespaceUri:"https://fasb.org/us-gaap/2026"}, kind:"numeric",status:"parsed",
    numericValue:String([50-i,1,-2,35-i,16-i][j]!*millions),decimals:"-6",source:src,
    context:{entity:{identifier:cik},period:{kind:"duration",start:year+"-01-01",end:year+"-06-30"},dimensions:[] as unknown[]},
    unit:{numerator:[{name:"iso4217:USD",namespaceUri:"http://www.xbrl.org/2003/iso4217"}],denominator:[]},
  })));
}
async function archive(rows = facts()) {
  const doc = await sha256(offer.documentUrl), content = await sha256(html);
  const rawKey = ["financial-disclosures","v2",ticker,prospectus,doc,content,"source.html"].join("/");
  const audits = [{ticker,source:src,periodEnds:[periodEnd],archivedAt:at,inventoryKey:"form"},
    {ticker,source:offer,archivedAt:at,periodEnds:[],rawKey,documentId:doc,contentSha256:content,sourceBytes:html.length}];
  const env: DisclosureArchiveEnv = {
    DB:{prepare:()=>({bind:()=>({all:async()=>({results:audits.map(a=>({payload:JSON.stringify(a)}))})})})} as unknown as D1Database,
    SEC_FILINGS:{
      get:async key=>({text:async()=>key==="form"?JSON.stringify({source:src,facts:rows}):html}),
      put:async()=>assert.fail("read only"),
    },
  };
  const filing = await readFilingFacts(env,query);
  assert.ok(filing.flows);
  return { env, flows:filing.flows };
}

test("first two comparative quarters agree with both filed YTD columns before a prospectus can fill a trailing year", async () => {
  const {env,flows}=await archive();
  const result=await prospectusTrailingFacts(env,flows,query);
  assert.deepEqual(result.map(f=>[f.id,f.value/millions]),[["revenue_ttm",101],["operating_income_ttm",-2],["net_income_ttm",-4],["cfo_ttm",21],["capex_ttm",21]]);
  for (const f of result) {
    assert.equal(f.periodStart,"2025-07-01");
    assert.equal(f.periodEnd,periodEnd);
    assert.equal(f.basis,"derived");
    assert.ok(f.sourceRefs.includes(accession) && f.sourceRefs.includes(prospectus));
  }
  assert.deepEqual(await prospectusTrailingFacts(env,flows,{...query,cik:"12"}),[]);
  assert.deepEqual(await prospectusTrailingFacts(env,flows,{...query,researchAsOf:"2026-07-30T10:00:00Z"}),[]);
  assert.deepEqual(await prospectusTrailingFacts(env,flows,{...query,quarters:quarters.slice(0,1)}),[]);
  assert.deepEqual(await prospectusTrailingFacts(env,flows,{...query,currency:"CAD"}),[]);
  assert.deepEqual(await prospectusTrailingFacts(env,{...flows,source:{...src,reportDate:"2026-09-30"}},query),[]);
});

test("no fallback on contradictory dates, consolidated amounts, segments or a different filing",async()=>{
  for(const alter of [
    (r:ReturnType<typeof facts>)=>{r[0]!.numericValue="1";},
    (r:ReturnType<typeof facts>)=>{r[7]!.context.period.start="2025-04-01";},
    (r:ReturnType<typeof facts>)=>{r[3]!.context.dimensions.push("a single segment");},
    (r:ReturnType<typeof facts>)=>{r[4]!.source={...src,accessionNumber:prospectus};},
    (r:ReturnType<typeof facts>)=>{r.push({...r[9]!,numericValue:"1"});},
  ]) {
    const rows=facts(); alter(rows);
    const {env,flows}=await archive(rows);
    assert.deepEqual(await prospectusTrailingFacts(env,flows,query),[]);
  }
});

test("a prospective annual statement must balance profit and both cash flow sections",()=>{
  const annual=pair(2025,true);
  for(const bad of [
    annual.replace(">102<",">101<"),annual.replace(">24<",">25<"),annual.replace(">(20)<",">(21)<"),
    annual.replace("Consolidated","Pro Forma Consolidated"),annual.replace("Year Ended","Three Months Ended"),
    annual.replace("(in millions)","(in millions of Canadian dollars)"),annual + annual,
  ]) assert.deepEqual(readProspectusPeriods(bad,"USD"),[]);
});
