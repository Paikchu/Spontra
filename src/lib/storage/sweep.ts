import type { AnalysisEnv } from "../../operations.ts";
import { cacheKeyPrefixRange } from "../../foundation/storage/sec-cache.ts";

/** Removes retired legacy objects, workflow replay artifacts, and expired web-search cache objects. */
export const STORAGE_SWEEP_VERSION = "storage-sweep.v3";

const HOUR = 60 * 60_000, DAY = 24 * HOUR;
/** R2 list pages one run reads, and keys per delete call (R2 accepts up to 1,000). */
const PAGES_PER_RUN = 12, DELETE_BATCH = 500;
export const STORAGE_SWEEP_CURSOR_KEY = "storage-sweep:v3:cursor";

type SweepContext = { now: number; liveSearchObjects: Set<string> };
type SweepRule = { prefix: string; why: string; dead(key: string, uploaded: number, ctx: SweepContext): boolean };

const SWEEP_RULES: SweepRule[] = [
  { prefix: "workflow-results/v1/", why: "retired Workflow step results", dead: () => true },
  { prefix: "research-shadow/", why: "retired shadow research runs", dead: () => true },
  { prefix: "artifacts/", why: "retired HTML/JSON report artifacts", dead: () => true },
  { prefix: "visual-qa/", why: "retired visual QA screenshots", dead: () => true },
  { prefix: "translations/", why: "retired translation artifacts", dead: () => true },
  { prefix: "valuation/", why: "retired valuation reports", dead: () => true },
  { prefix: "business-map/", why: "retired business mind map artifacts", dead: () => true },
  { prefix: "business-guide/", why: "retired business guide artifacts", dead: () => true },
  { prefix: "public-research/reports/", why: "retired public research reports", dead: () => true },
  { prefix: "public-research/runs/", why: "retired public research run logs", dead: () => true },
  {
    // The search cache reads only the object its D1 row points at, and never one older than 30 days (`service.ts`).
    prefix: "web-search/v1/", why: "search result replaced by a newer one, or past the longest cache age",
    dead: (key, uploaded, ctx) => ctx.now - uploaded > 30 * DAY || (ctx.liveSearchObjects.size > 0 && !ctx.liveSearchObjects.has(key) && ctx.now - uploaded > HOUR),
  },
];

/** D1 cache rows of features that were removed or replaced; no code reads these prefixes any more. */
const RETIRED_CACHE_PREFIXES = [
  "sec:text:", "sec:ticker-map", "sec:business-flow:", "narrative:v1:", "figures:v1:",
  "findings:", "dossier:", "analyst:", "checkup:",
  "item-analysis:", "items:", "ai-version:", "ai-run:",
  "i18n:", "topic-route:", "translate:", "filing-cutover:",
  "business-tags:", "business-classification:", "business-guide:",
  "admin:summary:", "operating-metrics:", "ownership:", "admin:backup:", "admin:review:",
  "filing-material:pilot:v1:", "filing-material:recovery:v1:", "filing-material:reconciliation:v1:",
  "filing-impact:", "research:v1:", "pipeline:discovery-heartbeat",
];

type Cursor = { rule: number; cursor?: string };

async function context(env: AnalysisEnv, now: number): Promise<SweepContext> {
  const live = (await env.DB!.prepare("SELECT object_key FROM web_search_cache WHERE object_key IS NOT NULL").all<{ object_key: string }>()).results;
  return { now, liveSearchObjects: new Set(live.map(r => r.object_key)) };
}

/** One run: a few list pages through the rules in order, resuming where the last run stopped; the cache rows go first. */
export async function sweepStorage(env: AnalysisEnv, now = Date.now()): Promise<{ done: boolean; listed: number; deleted: Record<string, number>; bytes: number; cacheRows: number }> {
  const db = env.DB!, bucket = env.SEC_FILINGS;
  const stored = (await db.prepare("SELECT payload FROM sec_cache WHERE cache_key = ?").bind(STORAGE_SWEEP_CURSOR_KEY).first<{ payload: string }>())?.payload;
  let position: Cursor = stored ? JSON.parse(stored) as Cursor : { rule: 0 };
  let cacheRows = 0;
  if (!stored) {
    // Key ranges, not LIKE: D1 caps LIKE patterns, and a range uses the primary key.
    for (const prefix of RETIRED_CACHE_PREFIXES) {
      const [start, end] = cacheKeyPrefixRange(prefix);
      const result = await db.prepare("DELETE FROM sec_cache WHERE cache_key >= ? AND cache_key < ?").bind(start, end).run();
      cacheRows += result.meta?.changes ?? 0;
    }
    await db.prepare("DELETE FROM web_search_cache WHERE object_key IS NULL AND lease_until <= ?").bind(now).run();
  }
  const ctx = await context(env, now);
  const deleted: Record<string, number> = {};
  let listed = 0, bytes = 0, pages = 0;
  const deadSearch: string[] = [];
  while (position.rule < SWEEP_RULES.length && pages < PAGES_PER_RUN) {
    const rule = SWEEP_RULES[position.rule]!;
    const page = await bucket.list({ prefix: rule.prefix, cursor: position.cursor, limit: 1000 }) as { objects: Array<{ key: string; uploaded: Date; size?: number }>; truncated: boolean; cursor?: string };
    pages++; listed += page.objects.length;
    const dead = page.objects.filter(o => rule.dead(o.key, o.uploaded.getTime(), ctx));
    for (let i = 0; i < dead.length; i += DELETE_BATCH) await bucket.delete(dead.slice(i, i + DELETE_BATCH).map(o => o.key));
    if (dead.length) deleted[rule.prefix] = (deleted[rule.prefix] ?? 0) + dead.length;
    bytes += dead.reduce((n, o) => n + (o.size ?? 0), 0);
    if (rule.prefix === "web-search/v1/") deadSearch.push(...dead.map(o => o.key));
    position = page.truncated && page.cursor ? { rule: position.rule, cursor: page.cursor } : { rule: position.rule + 1 };
  }
  // A search row whose object is gone reads as a cache miss; drop it unless a writer holds its lease right now.
  for (let i = 0; i < deadSearch.length; i += 200) {
    await db.prepare("DELETE FROM web_search_cache WHERE object_key IN (SELECT value FROM json_each(?)) AND lease_until <= ?").bind(JSON.stringify(deadSearch.slice(i, i + 200)), now).run();
  }
  const done = position.rule >= SWEEP_RULES.length;
  const at = new Date(now).toISOString();
  await (done
    ? db.prepare("DELETE FROM sec_cache WHERE cache_key = ?").bind(STORAGE_SWEEP_CURSOR_KEY)
    : db.prepare("INSERT INTO sec_cache (cache_key, payload, fetched_at) VALUES (?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at").bind(STORAGE_SWEEP_CURSOR_KEY, JSON.stringify(position), at)).run();
  return { done, listed, deleted, bytes, cacheRows };
}
