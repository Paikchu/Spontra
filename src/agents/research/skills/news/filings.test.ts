import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test, { type TestContext } from "node:test";
import type { MaterialFiling, MaterialSource } from "../../../../foundation/filing-material/contract.ts";
import { parseMaterialHtml } from "../../../../foundation/filing-material/runtime.ts";
import { materialSnapshotKey, materialStateKey } from "../../../../foundation/filing-material/store.ts";
import { secArchiveRoot } from "../../../../foundation/sec-archive/sec-sources.ts";
import { sha256 } from "../../../../lib/sha256.ts";
import type { AnalysisEnv } from "../../../../operations.ts";
import { newsFilings } from "./filings.ts";

const now = Date.parse("2026-11-20T17:46:00Z");

function fixture(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE sec_filings(filing_id, ticker, accession_number, cik, form, filing_date, report_date, document_url, index_url, accepted_at, items);
    CREATE TABLE sec_cache(cache_key TEXT PRIMARY KEY, payload, fetched_at);
  `);
  const objects = new Map<string, string>();
  const reads: string[] = [];
  const env = {
    DB: {
      prepare(sql: string) {
        assert.match(sql.trim(), /^SELECT /);
        return { bind: (...args: SQLInputValue[]) => ({ all: async () => ({ results: db.prepare(sql).all(...args) }) }) };
      },
    },
    SEC_FILINGS: {
      async get(key: string, options: { range: { offset: number; length: number } }) {
        reads.push(key);
        const raw = objects.get(key);
        if (!raw) return null;
        const { length } = options.range;
        assert.ok(length <= 8 * 1024 * 1024 + 1);
        return { arrayBuffer: async () => new TextEncoder().encode(raw).slice(0, length).buffer };
      },
    },
  } as unknown as AnalysisEnv;
  async function add(id: number, body: string, opts: { ticker?: string; at?: string; exhibit?: string; form?: string } = {}) {
    const accession = `0000012345-26-${String(id).padStart(6, "0")}`;
    const ticker = opts.ticker ?? "DEMO";
    const root = secArchiveRoot(12345, accession);
    const ref = { ticker, accession, version: "a".repeat(64) };
    const filing: MaterialFiling = {
      ticker, accession, cik: "0000012345", form: opts.form ?? "8-K", filedAt: "2026-11-20", reportDate: "2026-10-31",
      companyName: "Demo", primaryDocument: "main.htm", documentUrl: root + "/main.htm", indexUrl: root + "/index.htm",
      acceptedAt: opts.at ?? new Date(now - id * 1000).toISOString(),
    };
    db.prepare("INSERT INTO sec_filings VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')")
      .run(accession, ticker, accession, filing.cik, filing.form, filing.filedAt, filing.reportDate, filing.documentUrl, filing.indexUrl, filing.acceptedAt!);
    db.prepare("INSERT INTO sec_cache VALUES (?, ?, '')")
      .run(materialStateKey(ticker, accession), JSON.stringify({ status: "ready", ref, filing }));
    const documents: MaterialSource[] = [body, ...(opts.exhibit ? [opts.exhibit] : [])].map((html, i) => ({
      id: "d" + i, filename: i ? "ex99.htm" : "main.htm", type: i ? "EX-99.1" : filing.form,
      url: i ? root + "/ex99.htm" : filing.documentUrl, contentType: "text/html", container: null,
      rawKey: "", bytes: html.length, sha256: "",
    }));
    const blocks = await Promise.all(documents.flatMap((doc, i) =>
      parseMaterialHtml(filing, doc, i ? opts.exhibit! : body).blocks.map(async b => ({
        ...b, storage: "inline", range: { sha256: await sha256(b.text) },
      }))));
    const snapshot = { format: "filing-material.index.v2", ref, filing, documents, blocks };
    const save = () => objects.set(materialSnapshotKey(ref), JSON.stringify(snapshot));
    save();
    return { snapshot, save };
  }
  return { env, add, objects, reads };
}

test("news citations use the matching SEC exhibit and only public material at the cutoff", async t => {
  const { env, add, reads } = fixture(t);
  const at = "2026-11-20T12:46:00-05:00";
  const { snapshot } = await add(1, "<p>Reference to the exhibit.</p>", {
    at, exhibit: "<p>We paused <b>Atlas</b> shipments &amp; revised guidance.</p><p hidden>Analyst draft</p>",
  });
  for (const [i, at] of ["2026-11-20T17:46:01Z", "2026-11-19", "", "bad", "2025-01-01T10:00:00Z"].entries()) {
    await add(2 + i, "<p>Atlas</p>", { at });
  }
  await add(7, "<p>Atlas</p>", { ticker: "OTHER" });
  const hits = await newsFilings(env, " demo ", ["ATLAS", "  revised   guidance  "], now);
  assert.equal(reads.length, 1);
  assert.deepEqual(hits, [{
    kind: "filing", title: "DEMO · SEC 8-K EX-99.1 · ex99.htm", url: snapshot.documents[1].url,
    publishedAt: new Date(now).toISOString(), text: "We paused Atlas shipments & revised guidance.",
  }]);
});

test("no citation for malformed, unrelated, mismatched or modified source material", async t => {
  const { env, add, objects } = fixture(t);
  const { snapshot, save } = await add(1, "<p>The remaining forecasts are unchanged.</p>", { exhibit: "<p>AI controls</p>" });
  const source = snapshot.documents[1];
  const block = snapshot.blocks[1];
  const original = source.url;
  for (const url of [original.replace("www.sec.gov", "www.sec.gov.example.org"), original.replace("/12345/", "/999/"),
    original.replace("26000001/", "26000009/"), original + "?url=invalid"]) {
    source.url = block.sourceUrl = url;
    save();
    assert.deepEqual(await newsFilings(env, "DEMO", ["AI"], now), []);
  }
  source.url = block.sourceUrl = original;
  block.text = "AI controls allegedly lifted";
  save();
  assert.deepEqual(await newsFilings(env, "DEMO", ["AI", ".*"], now), []);
  objects.clear();
  assert.deepEqual(await newsFilings(env, "DEMO", ["remaining"], now), []);
});

test("retrieval bounds reads, keeps the periodic report and locates a late literal phrase in long paragraphs", async t => {
  const { env, add, reads } = fixture(t);
  for (let i = 1; i <= 8; i++) await add(i, "<p>New orders were announced.</p>");
  await add(9, "<p>" + "About the company. ".repeat(500) + "New orders for Project (Delta) are postponed.</p>", { form: "10-Q" });
  assert.deepEqual(await newsFilings(env, "DEMO", ["  ", "*"], now), []);
  assert.equal(reads.length, 0);
  const hits = await newsFilings(env, "DEMO", ["New orders", "Project (Delta)"], now);
  assert.equal(reads.length, 6);
  assert.equal(hits.length, 3);
  assert.match(hits[0].title, /10-Q/);
  assert.match(hits[0].text, /Project \(Delta\) are postponed/);
  assert.ok(hits.every(h => h.text.length <= 3500));
});

test("corrupt or oversized snapshots cannot displace a valid filing and separate passages stay distinct", async t => {
  const { env, add, objects } = fixture(t);
  const bad = await add(1, "<p>New orders declined.</p>");
  bad.snapshot.filing.ticker = "OTHER";
  bad.save();
  const large = await add(2, "<p>New orders grew.</p>");
  const key = materialSnapshotKey(large.snapshot.ref);
  objects.set(key, objects.get(key)! + " ".repeat(8 * 1024 * 1024));
  await add(3, "<p>New orders increased.</p><p>Omitted section.</p><p>Orders are under review.</p>");
  const hits = await newsFilings(env, "DEMO", ["orders"], now);
  assert.deepEqual(hits.map(hit => hit.text), ["New orders increased.\n[…]\nOrders are under review."]);
});
