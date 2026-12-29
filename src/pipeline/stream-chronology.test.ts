import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { D1SecRepository, readEventsResponse, refreshCompanyEvents } from "../foundation/sec-filings/index.ts";
import { acceptanceTime } from "../foundation/sec-filings/sec/chronology.ts";
import { D1CacheStore } from "../foundation/storage/sec-cache.ts";
import { discoveryStateKey } from "./discovery.ts";
import { migratedDatabase } from "./migrated-database.test-fixture.ts";
import { getPublicFilingDetail, getPublicFilingDigests } from "../interface/services/company/earnings.ts";

const cik = "0000000011", ticker = "TEST", day = "2026-12-08";
const id = (i: number) => cik + "-26-" + String(i).padStart(6, "0");

test("EDGAR acceptance timestamps include offsets and seconds, never a time inferred from a date", () => {
  assert.equal(acceptanceTime(day), undefined);
  assert.equal(acceptanceTime("not available"), undefined);
  assert.equal(acceptanceTime(day + "T19:30:00-05:00"), "2026-12-09T00:30:00.000Z");
  assert.equal(acceptanceTime(day + "T20:12:54.100Z"), day + "T20:12:54.100Z");
});

test("SEC filing day, actual acceptance instant, then accession are preserved across feeds, refreshes and page boundaries", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const DB = migratedDatabase(sql);
  const env = { DB, SEC_USER_AGENT: "test" };
  const now = new Date("2026-12-10T12:00:00Z");
  await new D1CacheStore(DB).setCache(discoveryStateKey(ticker), { cik }, now.toISOString());
  const forms = ["10-Q", "10-K", "10-Q", "10-Q", "10-Q", "4", "4", "4", "4"];
  const times = ["T19:30:00-05:00", "T23:40:00Z", "T23:40:00Z", "", "", "T15:00:00Z", "T10:00:09-05:00", "T15:00:00.000Z", ""];
  const recent = {
    accessionNumber: forms.map((_, i) => id(i)), form: forms, filingDate: forms.map((_, i) => i === 4 ? "2026-12-09" : day),
    acceptanceDateTime: times.map(s => s ? day + s : ""),
    reportDate: forms.map((_, i) => i === 7 ? "2026-09-19" : day),
    primaryDocument: forms.map(f => f === "4" ? "ownership.xml" : "report.htm"),
  };
  sql.prepare("INSERT INTO sec_filings(filing_id,ticker,accession_number,cik,form,filing_date,report_date,document_url,index_url) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(id(0), ticker, id(0), cik, "10-Q", day, day, "https://example.org/report.htm", "https://example.org");
  const fetcher: typeof fetch = async input => String(input).endsWith(".json")
    ? Response.json({ cik, filings: { recent } })
    : new Response("<ownershipDocument><issuer><issuerCik>11</issuerCik></issuer><reportingOwner><rptOwnerCik>12</rptOwnerCik><rptOwnerName>Owner</rptOwnerName></reportingOwner></ownershipDocument>");
  await refreshCompanyEvents(env, ticker, fetcher, now);
  for (let pass = 0; pass < 2; pass++) {
    const events = (await readEventsResponse(DB, ticker)).events!.events;
    assert.deepEqual(events.map(e => e.id), [6, 7, 5, 8].map(id));
    assert.equal(events[0]?.acceptedAt, day + "T15:00:09.000Z");
    assert.equal(events.at(-1)?.acceptedAt, undefined);
    await refreshCompanyEvents(env, ticker, fetcher, now);
  }
  const repo = new D1SecRepository(DB);
  let cursor: string | null = null;
  const ids = [];
  do {
    const page = await repo.listPublicFilings(ticker, cursor, 2);
    ids.push(...page.filings.map(f => f.accessionNumber));
    cursor = page.nextCursor;
    assert.ok(ids.length <= 5);
  } while (cursor);
  assert.deepEqual(ids, [4, 0, 2, 1, 3].map(id));
  const layers = { map: true, filings: true, tree: false, valuation: false };
  const feed = await getPublicFilingDigests(DB, ticker, null, layers);
  assert.deepEqual(feed?.filings.map(f => f.accessionNumber), ids);
  const detail = await getPublicFilingDetail(DB, ticker, id(0), layers);
  assert.equal(detail?.filing.acceptedAt, "2026-12-09T00:30:00.000Z");
  assert.equal(feed?.filings[1]?.acceptedAt, detail?.filing.acceptedAt);
  assert.equal(sql.prepare("SELECT count(*) n FROM research_runs").get()?.n, 0);
});
