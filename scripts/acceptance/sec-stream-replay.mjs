import fs from "node:fs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { migratedDatabase } from "../../src/pipeline/migrated-database.test-fixture.ts";
import { indexMaterialBlocks } from "../../src/foundation/filing-material/markdown.ts";
import { parseMaterialText, parseMaterialHtml } from "../../src/foundation/filing-material/runtime.ts";
import { D1CacheStore } from "../../src/foundation/storage/sec-cache.ts";
import { readEventsResponse } from "../../src/foundation/sec-filings/index.ts";
import { analyzeActivity } from "../../src/pipeline/sec-activity.ts";
import { runSecDiscovery } from "../../src/pipeline/discovery.ts";
if (!process.argv[2]) throw Error("Supply the frozen SEC replay directory");
const base = resolve(process.argv[2]) + "/",
  read = (n) => fs.readFileSync(base + n, "utf8"),
  put = (n, o) => fs.writeFileSync(base + n, JSON.stringify(o, null, 2));
const sql = new DatabaseSync(":memory:"),
  DB = migratedDatabase(sql),
  cache = new D1CacheStore(DB),
  ticker = "MSFT",
  at = new Date().toISOString(),
  objects = new Map();
sql.exec(
  "DELETE FROM financial_company_settings; INSERT INTO financial_company_settings(ticker,enabled,updated_at) VALUES ('MSFT',1,'now'); INSERT OR REPLACE INTO business_feature_settings(ticker,feature,generate,display,updated_at) VALUES ('MSFT','filings',1,1,'now')",
);
const env = {
  DB,
  SEC_USER_AGENT: "offline",
  SEC_BRIEF_BACKFILL: ticker,
  SEC_FILINGS: { get: async (k) => (objects.has(k) ? new Response(objects.get(k)) : null) },
};
const baseEvents = JSON.parse(read("events")).events;
baseEvents.events = baseEvents.events.slice(0, 14);
await cache.setCache("events:v1:MSFT", baseEvents, at);
const r = JSON.parse(read("sec")).filings.recent;
const start = Date.now();
const sample = new Set(baseEvents.events.map((e) => e.id));
const recent = Object.fromEntries(
  Object.entries(r).map(([key, arr]) => [key, arr.filter((_, i) => sample.has(r.accessionNumber[i]))]),
);
await cache.setCache("catalog:issuer-directory:v2", [[ticker, "Microsoft", "Test", "0000789019"]], at);
await cache.setCache("catalog:listings:v1", [], at);
const submissions = async () => Response.json({ name: "MICROSOFT CORP", filings: { recent } });
for (let i = 0; i < 6; i++) await runSecDiscovery(env, new Date(at), submissions);
assert.equal(sql.prepare("SELECT count(*) n FROM sec_activity WHERE historical=1 AND notify=0").get().n, 14);

for (const e of baseEvents.events) {
  const accession = e.id,
    k = r.accessionNumber.indexOf(accession),
    xml = e.form === "4",
    filename = r.primaryDocument[k].split("/").at(-1),
    content = read(xml ? accession.slice(-3) + ".xml" : "vote.htm");
  const filing = JSON.parse(sql.prepare("SELECT filing FROM sec_activity WHERE accession=?").get(accession).filing);
  assert.equal(filing.primaryDocument, filename);
  const digest = createHash("sha256").update(content).digest("hex");
  const ref = { ticker, accession, version: digest };
  const source = {
    id: "d1",
    filename,
    type: e.form,
    url: filing.documentUrl,
    bytes: Buffer.byteLength(content),
    sha256: digest,
    rawKey: "raw/" + digest,
    contentType: xml ? "text/xml" : "text/html",
    container: null,
  };
  const parsed = xml ? parseMaterialText(filing, source, content, "code") : parseMaterialHtml(filing, source, content);
  const { blocks, tables } = parsed,
    coverage = {
      expectedDocuments: 1,
      archivedDocuments: 1,
      documents: [parsed.coverage],
      sourceBlocks: blocks.length,
      retainedBlocks: blocks.length,
      duplicates: [],
      excluded: [],
      tableCells: 0,
      checkedCells: 0,
      issues: [],
    };
  const index = await indexMaterialBlocks(
    "text",
    filing,
    [source],
    tables,
    blocks,
    blocks.map((block) => ({ block, section: "main" })),
    coverage,
    new Map(),
  );
  objects.set(
    "sec-materials/v1/" + ticker + "/" + accession + "/" + digest + "/index.json",
    JSON.stringify({ ref, filing, ...index, documents: [source], attachments: [], tables, coverage }),
  );
  await cache.setCache("filing-material:state:v1:" + ticker + ":" + accession, { status: "ready", ref, filing }, at);
}
let calls = 0;
const invoke = async (_env, _fetcher, _stage, _prompt, payload) => {
  assert.equal(++calls, 1);
  assert.equal(payload.filing.form, "8-K");
  return JSON.parse(read("result-" + payload.filing.accession + ".json"));
};
for (let i = 0; i < 16; i++) {
  const result = await analyzeActivity(env, ticker, invoke);
  if (result.status === "done") break;
}
assert.deepEqual(sql.prepare("SELECT accession,last_error FROM sec_activity WHERE summary IS NULL").all(), []);
const res = await readEventsResponse(DB, ticker);
put("replay.json", res);
console.log(
  "ms",
  Date.now() - start,
  "calls",
  calls,
  res.events?.events.map((e) => [e.importance, e.subtype, e.summary?.headline]),
);

assert.equal(calls, 1);
assert.equal(res.events.events.length, 14);
for (const e of res.events.events) {
  assert.equal(e.analysisStatus, "ready");
  assert.ok(e.summary.evidence.length);
  assert.ok(e.title.length > 5);
  assert.equal(e.reviewStatus, "none");
  assert.ok(sample.delete(e.id));
  if (e.form === "4") {
    assert.ok(e.title.includes(e.insider.lines[0].shares.toLocaleString("en-US")));
    assert.equal(e.subtype, { A: "dividend", G: "gift", F: "withholding" }[e.insider.lines[0].code]);
  }
}
assert.equal(res.events.events.at(-1).subtype, "vote");
assert.equal(
  sql
    .prepare(
      "SELECT count(*) n FROM pipeline_outbox WHERE type='activity.published' AND json_extract(detail,'$.mode') IS NULL",
    )
    .get().n,
  0,
);
if (process.argv.includes("--serve")) {
  createServer((req, out) => {
    const path = req.url.split("?")[0];
    const result = path.endsWith("/events")
      ? res
      : path.endsWith("/filings")
        ? { status: "ready", filings: { filings: [] } }
        : path.endsWith("/home")
          ? { companies: [{ ticker, name: "Microsoft", nameZh: "微软" }] }
          : path.endsWith("/revision")
            ? { config: "sample", revisions: { events: String(start), filings: "1" } }
            : null;
    out.writeHead(result ? 200 : 404, { "Content-Type": "application/json" });
    out.end(JSON.stringify(result));
  }).listen(18742, "127.0.0.1");
}
