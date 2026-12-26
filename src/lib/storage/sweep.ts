import type { AnalysisEnv } from "../../operations.ts";
import { cacheKeyPrefixRange } from "../../foundation/storage/sec-cache.ts";

export const STORAGE_SWEEP_VERSION = "storage-sweep.v3";
export const STORAGE_SWEEP_CURSOR_KEY = "storage-sweep:v3:cursor";

const HOUR = 60 * 60_000;
const MAX_SEARCH_AGE = 30 * 24 * HOUR;
const PAGES_PER_RUN = 12;
const DELETE_BATCH = 500;
const MISSING_OBJECT_CHECKS_PER_PAGE = 20;
const SEARCH_PREFIX = "web-search/v1/";
const SWEEP_PREFIXES = [
  "workflow-results/v1/", "research-shadow/", "artifacts/", "visual-qa/",
  "translations/", "valuation/", "business-map/", "business-guide/",
  "public-research/reports/", "public-research/runs/", SEARCH_PREFIX,
];

const RETIRED_CACHE_PREFIXES = [
  "sec:text:", "sec:ticker-map", "sec:business-flow:", "narrative:v1:", "figures:v1:",
  "findings:", "dossier:", "analyst:", "checkup:",
  "item-analysis:", "items:", "ai-version:", "ai-run:",
  "i18n:", "topic-route:", "translate:", "filing-cutover:",
  "business-tags:", "business-classification:", "business-guide:",
  "admin:summary:", "operating-metrics:", "ownership:", "admin:backup:", "admin:review:",
  "filing-material:pilot:v1:", "filing-material:recovery:v1:", "filing-material:reconciliation:v1:",
  "filing-impact:", "research:v1:", "pipeline:discovery-heartbeat",
  "sec-archive:complete:", "sec-archive:attempts:", "admin:generate-lock:",
  "sec:earnings:", "sec:earnings-classification:",
];

type Cursor = { rule: number; cursor?: string; afterKey?: string };
type StoredObject = { key: string; uploaded: Date; size?: number };
type SweepEnv = Pick<AnalysisEnv, "DB" | "SEC_FILINGS">;

async function clearRetiredCache(db: D1Database, now: number): Promise<number> {
  let rows = 0;
  for (const prefix of RETIRED_CACHE_PREFIXES) {
    const [start, end] = cacheKeyPrefixRange(prefix);
    const result = await db.prepare("DELETE FROM sec_cache WHERE cache_key >= ? AND cache_key < ?").bind(start, end).run();
    rows += result.meta.changes;
  }
  const obsolete = await db.prepare("DELETE FROM sec_cache WHERE cache_key IN ('storage-sweep:v1:last', 'sec:archive-prune:v1')").run();
  const empty = await db.prepare("DELETE FROM web_search_cache WHERE object_key IS NULL AND lease_until <= ?").bind(now).run();
  return rows + obsolete.meta.changes + empty.meta.changes;
}

async function detachUnusedSearchKeys(db: D1Database, keys: string[], now: number): Promise<number> {
  if (!keys.length) return 0;
  const deleted = await db.prepare(`
    DELETE FROM web_search_cache WHERE lease_until <= ?
      AND object_key IN (SELECT value FROM json_each(?))
  `).bind(now, JSON.stringify(keys)).run();
  return deleted.meta.changes;
}

async function clearMissingSearchPointers(
  db: D1Database, bucket: SweepEnv["SEC_FILINGS"], keys: string[], afterKey: string, lastPage: boolean, now: number,
): Promise<number> {
  if (!bucket.head) return 0;
  const end = lastPage ? cacheKeyPrefixRange(SEARCH_PREFIX)[1] : keys.at(-1);
  if (!end) return 0;
  const suspects = await db.prepare(`
    SELECT object_key FROM web_search_cache
    WHERE object_key > ? AND object_key <= ? AND lease_until <= ?
      AND object_key NOT IN (SELECT value FROM json_each(?))
    LIMIT ?
  `).bind(afterKey, end, now, JSON.stringify(keys), MISSING_OBJECT_CHECKS_PER_PAGE).all<{ object_key: string }>();
  const missing: string[] = [];
  for (const { object_key } of suspects.results) {
    if (object_key.startsWith(SEARCH_PREFIX) && await bucket.head(object_key) === null) missing.push(object_key);
  }
  return detachUnusedSearchKeys(db, missing, now);
}

async function unusedSearchObjects(db: D1Database, objects: StoredObject[], now: number) {
  const candidates = objects.filter(object => now - object.uploaded.getTime() > HOUR);
  const expired = candidates.filter(object => now - object.uploaded.getTime() > MAX_SEARCH_AGE);
  const rows = await detachUnusedSearchKeys(db, expired.map(object => object.key), now);
  if (!candidates.length) return { rows, objects: [] };
  const references = await db.prepare(`
    SELECT cache_key, object_key, lease_until FROM web_search_cache
    WHERE lease_until > ? OR object_key IN (SELECT value FROM json_each(?))
  `).bind(now, JSON.stringify(candidates.map(object => object.key))).all<{
    cache_key: string; object_key: string | null; lease_until: number;
  }>();
  const referenced = new Set(references.results.map(row => row.object_key));
  const refreshing = new Set(references.results.filter(row => row.lease_until > now).map(row => row.cache_key));
  const unused = candidates.filter(({ key }) =>
    !referenced.has(key) && !refreshing.has(key.slice(SEARCH_PREFIX.length).split("/")[0]!));
  return { rows, objects: unused };
}

export async function sweepStorage(env: SweepEnv, now = Date.now()) {
  const db = env.DB!, bucket = env.SEC_FILINGS;
  const stored = await db.prepare("SELECT payload FROM sec_cache WHERE cache_key = ?")
    .bind(STORAGE_SWEEP_CURSOR_KEY).first<{ payload: string }>();
  let position: Cursor = stored ? JSON.parse(stored.payload) : { rule: 0 };
  let cacheRows = stored ? 0 : await clearRetiredCache(db, now);
  const deleted: Record<string, number> = {};
  let listed = 0, bytes = 0;
  for (let pages = 0; pages < PAGES_PER_RUN && position.rule < SWEEP_PREFIXES.length; pages++) {
    const prefix = SWEEP_PREFIXES[position.rule]!;
    const page = await bucket.list({ prefix, cursor: position.cursor, limit: 1000 });
    if (page.truncated && !page.cursor) throw new Error("Truncated R2 listing has no continuation cursor");
    if (page.objects.some(object => !object.key.startsWith(prefix))) throw new Error("Unexpected R2 prefix");
    listed += page.objects.length;
    const keys = page.objects.map(object => object.key);
    let unused: StoredObject[] = page.objects;
    if (prefix === SEARCH_PREFIX) {
      cacheRows += await clearMissingSearchPointers(db, bucket, keys, position.afterKey ?? prefix, !page.truncated, now);
      const result = await unusedSearchObjects(db, page.objects, now);
      cacheRows += result.rows;
      unused = result.objects;
    }
    for (let offset = 0; offset < unused.length; offset += DELETE_BATCH) {
      await bucket.delete(unused.slice(offset, offset + DELETE_BATCH).map(object => object.key));
    }
    if (unused.length) deleted[prefix] = (deleted[prefix] ?? 0) + unused.length;
    bytes += unused.reduce((sum, object) => sum + (object.size ?? 0), 0);
    position = page.truncated
      ? { rule: position.rule, cursor: page.cursor, afterKey: keys.at(-1) ?? position.afterKey }
      : { rule: position.rule + 1 };
  }
  const done = position.rule >= SWEEP_PREFIXES.length;
  if (done) {
    await db.prepare("DELETE FROM sec_cache WHERE cache_key = ?").bind(STORAGE_SWEEP_CURSOR_KEY).run();
  } else {
    await db.prepare(`
      INSERT INTO sec_cache (cache_key, payload, fetched_at) VALUES (?, ?, ?)
      ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at
    `).bind(STORAGE_SWEEP_CURSOR_KEY, JSON.stringify(position), new Date(now).toISOString()).run();
  }
  return { done, listed, deleted, bytes, cacheRows };
}
