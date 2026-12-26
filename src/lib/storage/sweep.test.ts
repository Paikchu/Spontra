import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test, { type TestContext } from "node:test";
import type { AnalysisEnv } from "../../operations.ts";
import { STORAGE_SWEEP_CURSOR_KEY, sweepStorage } from "./sweep.ts";

const now = Date.UTC(2026, 11, 26);
const hour = 3_600_000;
const old = 31 * 24;
const searchKey = (key: string, version = "page") => `web-search/v1/${key}/${version}.json`;

function fixture(t: TestContext, pageSize = 1000) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(`
    CREATE TABLE sec_cache (cache_key TEXT PRIMARY KEY, payload TEXT NOT NULL, fetched_at TEXT NOT NULL);
    CREATE TABLE web_search_cache (cache_key TEXT PRIMARY KEY, object_key TEXT, lease_until INTEGER NOT NULL);
  `);
  function prepare(query: string, values: SQLInputValue[] = []) {
    const statement = sql.prepare(query);
    return {
      bind: (...args: SQLInputValue[]) => prepare(query, args),
      first: async () => statement.get(...values) ?? null,
      all: async () => ({ results: statement.all(...values) }),
      run: async () => ({ meta: statement.run(...values) }),
    };
  }
  const objects = new Map<string, Date>();
  const bucket = {
    async list({ prefix, cursor }: { prefix: string; cursor?: string }) {
      const keys = [...objects.keys()].filter(k => k.startsWith(prefix) && (!cursor || k > cursor)).sort();
      const page = keys.slice(0, pageSize);
      return {
        objects: page.map(key => ({ key, uploaded: objects.get(key)!, size: 100 })),
        truncated: keys.length > pageSize,
        cursor: page.at(-1),
      };
    },
    async head(key: string) { return objects.has(key) ? { key } : null; },
    async delete(keys: string[]) { for (const key of keys) objects.delete(key); },
  };
  return {
    sql, objects, bucket,
    put(key: string, ageHours: number) { objects.set(key, new Date(now - ageHours * hour)); },
    link(id: string, object: string | null, until = 0) {
      sql.prepare("INSERT OR REPLACE INTO web_search_cache VALUES (?, ?, ?)").run(id, object, until);
    },
    lookup(id: string) {
      return sql.prepare("SELECT object_key FROM web_search_cache WHERE cache_key = ?").get(id)?.object_key;
    },
    run: () => sweepStorage({ DB: { prepare } as unknown as D1Database, SEC_FILINGS: bucket as unknown as AnalysisEnv["SEC_FILINGS"] }, now),
  };
}

test("preserves live and leased cache data, even during a refresh of an expired object", async t => {
  const f = fixture(t);
  f.put(searchKey("live"), 48);
  f.link("live", searchKey("live"));
  f.put(searchKey("busy"), old);
  f.put(searchKey("busy", "other"), 3);
  f.link("busy", searchKey("busy"), now + hour);
  f.put(searchKey("expired"), old);
  f.link("expired", searchKey("expired"));
  f.link("active", null, now + hour);
  f.link("abandoned", null);
  const result = await f.run();
  assert.equal(result.bytes, 100);
  assert.equal(result.cacheRows, 2);
  assert.equal(f.lookup("expired"), undefined);
  assert.equal(f.lookup("abandoned"), undefined);
  assert.equal(f.lookup("active"), null);
  assert.equal(f.lookup("busy"), searchKey("busy"));
  assert.equal(f.lookup("live"), searchKey("live"));
  assert.deepEqual([...f.objects.keys()], [searchKey("live"), searchKey("busy"), searchKey("busy", "other")]);
});

test("clears unreferenced cache objects after the grace period even with no D1 pointers", async t => {
  const f = fixture(t);
  f.put(searchKey("orphan"), 2);
  f.put(searchKey("upload"), 0.5);
  for (const key of ["public-research/evidence/receipt.txt", "sec-materials/v1/original", "research-v2/publications/report.md"]) {
    f.put(key, old);
  }
  const result = await f.run();
  assert.deepEqual(result.deleted, { "web-search/v1/": 1 });
  assert.equal(f.objects.has(searchKey("orphan")), false);
  assert.equal(f.objects.size, 4);
  assert.equal((await f.run()).bytes, 0);
});

test("only unlinks confirmed missing objects and respects a concurrent cache refresh", async t => {
  const f = fixture(t);
  for (const id of ["gone", "leased", "refreshed", "omitted"]) f.link(id, searchKey(id));
  f.link("leased", searchKey("leased"), now + hour);
  f.bucket.head = async key => {
    if (key === searchKey("refreshed")) f.link("refreshed", searchKey("refreshed", "new"));
    return key === searchKey("omitted") ? { key } : null;
  };
  assert.equal((await f.run()).cacheRows, 1);
  assert.equal(f.lookup("gone"), undefined);
  assert.equal(f.lookup("leased"), searchKey("leased"));
  assert.equal(f.lookup("refreshed"), searchKey("refreshed", "new"));
  assert.equal(f.lookup("omitted"), searchKey("omitted"));
});

test("failed R2 deletion can be retried without leaving a dead index or advancing the cursor", async t => {
  const f = fixture(t);
  f.put(searchKey("expired"), old);
  f.link("expired", searchKey("expired"));
  const remove = f.bucket.delete;
  f.bucket.delete = async () => { throw new Error("storage unavailable"); };
  await assert.rejects(f.run(), /storage unavailable/);
  assert.equal(f.lookup("expired"), undefined);
  assert.equal(f.objects.size, 1);
  f.bucket.delete = remove;
  assert.equal((await f.run()).bytes, 100);
  assert.equal(f.objects.size, 0);
});

test("sweep resumes at the next R2 page and removes only retired cache keys", async t => {
  const f = fixture(t, 1);
  const keep = ["sec:filings:TEST", "filing-material:state:v1:TEST:a", "storage-sweep:last", "sec:earnings2:TEST"];
  const discard = ["sec-archive:attempts:v1:TEST", "sec:earnings:v1:TEST", "admin:generate-lock:TEST", "storage-sweep:v1:last"];
  for (const key of [...keep, ...discard]) f.sql.prepare("INSERT INTO sec_cache VALUES (?, '{}', '2026-01-01')").run(key);
  for (const id of ["a", "b", "c"]) f.put(searchKey(id), 2);
  const first = await f.run();
  assert.equal(first.done, false);
  assert.equal(first.cacheRows, discard.length);
  assert.equal(f.objects.size, 1);
  assert.ok(f.sql.prepare("SELECT 1 FROM sec_cache WHERE cache_key=?").get(STORAGE_SWEEP_CURSOR_KEY));
  assert.equal((await f.run()).done, true);
  assert.equal(f.objects.size, 0);
  assert.deepEqual(f.sql.prepare("SELECT cache_key FROM sec_cache ORDER BY cache_key").all().map(row => row.cache_key), keep.sort());
});
