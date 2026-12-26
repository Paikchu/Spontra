import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import { readFilingMaterialState } from "../foundation/filing-material/store.ts";
import { refreshCompanyEvents } from "../foundation/sec-filings/index.ts";
import { D1CacheStore } from "../foundation/storage/sec-cache.ts";
import { discoveryStateKey, runSecDiscovery, type DiscoveryState } from "./discovery.ts";

function migratedDatabase(sql: DatabaseSync): D1Database {
  const directory = new URL("../../migrations/", import.meta.url);
  for (const file of readdirSync(directory).filter(name => name.endsWith(".sql")).sort()) {
    sql.exec(readFileSync(new URL(file, directory), "utf8"));
  }

  function prepare(query: string, values: SQLInputValue[] = []) {
    return {
      bind: (...args: SQLInputValue[]) => prepare(query, args),
      first: async () => sql.prepare(query).get(...values) ?? null,
      all: async () => ({ results: sql.prepare(query).all(...values) }),
      run: async () => sql.prepare(query).run(...values),
    };
  }

  return {
    prepare,
    async batch(statements: ReturnType<typeof prepare>[]) {
      sql.exec("BEGIN");
      try {
        for (const statement of statements) await statement.run();
        sql.exec("COMMIT");
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
}

test("SEC discovery on the migrated schema recovers interrupted filings without duplicate events", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const env = { DB: migratedDatabase(sql), SEC_FILINGS: {} as R2Bucket, SEC_USER_AGENT: "discovery-test" };
  const cache = new D1CacheStore(env.DB);
  const now = new Date("2026-12-26T12:00:00Z");
  const ticker = "TEST";
  const cik = "0000000011";
  sql.exec("DELETE FROM financial_company_settings");
  sql.prepare("INSERT INTO financial_company_settings (ticker, enabled, updated_at) VALUES (?, 1, ?)").run(ticker, now.toISOString());
  await cache.setCache("catalog:issuer-directory:v2", [[ticker, "Example", "Test", cik]], now.toISOString());
  await cache.setCache("catalog:listings:v1", [], now.toISOString());

  const baseline = "0000000011-26-000001";
  const release = "0000000011-26-000002";
  const quarterly = "0000000011-26-000003";
  const submissions = (accessions: string[], forms: string[]) => async () => Response.json({
    name: "Example",
    filings: { recent: {
      accessionNumber: accessions,
      form: forms,
      filingDate: accessions.map(() => "2026-12-26"),
      reportDate: accessions.map(() => "2026-11-30"),
      primaryDocument: accessions.map(() => "report.htm"),
    } },
  });
  const events = (type: string) => sql.prepare(
    "SELECT json_extract(detail, '$.accession') AS accession FROM pipeline_outbox WHERE type = ? ORDER BY rowid",
  ).all(type).map(row => row.accession);
  const state = async () => (await cache.getCache<DiscoveryState>(discoveryStateKey(ticker)))?.payload;

  const first = await runSecDiscovery(env, now, submissions([baseline], ["10-K"]));
  assert.deepEqual(first.baseline, [ticker]);
  assert.deepEqual(events("filing.discovered"), []);

  sql.exec(`CREATE TRIGGER interrupt_discovery BEFORE INSERT ON pipeline_outbox
    WHEN NEW.type = 'filing.discovered' BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
  const errorLog = t.mock.method(console, "error", () => {});
  await assert.rejects(runSecDiscovery(env, now, submissions([release, baseline], ["8-K", "10-K"])), /SEC discovery read no company/);
  errorLog.mock.restore();
  assert.match(String(errorLog.mock.calls[0]?.arguments[0]), /interrupted/);
  sql.exec("DROP TRIGGER interrupt_discovery");
  const existing = await readFilingMaterialState(env, ticker, release);
  assert.equal(existing?.status, "preparing");
  assert.deepEqual((await state())?.accessions, [baseline]);
  assert.deepEqual(events("filing.material.requested"), [release]);

  const latest = submissions([quarterly, release, baseline], ["10-Q", "8-K", "10-K"]);
  const rescan = () => runSecDiscovery(env, now, latest);
  const next = await rescan();
  assert.deepEqual(next.discovered, [`${ticker}:8-K:${release}`, `${ticker}:10-Q:${quarterly}`]);
  assert.deepEqual((await state())?.accessions, [quarterly, release, baseline]);
  assert.deepEqual(await readFilingMaterialState(env, ticker, release), existing);
  assert.equal((await readFilingMaterialState(env, ticker, quarterly))?.status, "preparing");

  assert.deepEqual((await rescan()).discovered, []);
  assert.deepEqual(events("filing.discovered"), [release, quarterly]);
  assert.deepEqual(events("filing.material.requested"), [release, quarterly]);

  await refreshCompanyEvents(env, ticker, latest, now);
  const indexed = sql.prepare("SELECT accession_number FROM sec_filings WHERE ticker = ? ORDER BY accession_number").all(ticker);
  assert.deepEqual(indexed.map(row => row.accession_number), [baseline, release, quarterly]);
  assert.equal(events("filings.indexed").length, 1);
});
