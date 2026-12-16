import { D1CacheStore } from "../../../../foundation/storage/sec-cache.ts";
import { outboxStatement } from "../../../../pipeline/outbox.ts";
import { readBusinessMapDirectory } from "../publication/store.ts";

const key = (ticker: string) => "business-guide:request:" + ticker;
export const GUIDE_REQUEST_LEASE_MS = 20 * 60_000;
export type GuideRequest = {
  id: string; startedAt: string; expectedVersion: string | null;
  status: "queued" | "throttled" | "running" | "review" | "published" | "failed";
  message?: string; publicationVersion?: string;
};

export async function guideStatus(db: D1Database, ticker: string, now = Date.now()) {
  const row = await new D1CacheStore(db).getCache<GuideRequest>(key(ticker));
  const item = row?.payload;
  if (!item) return null;
  if (item.status !== "published" && item.status !== "failed" && Date.parse(row.fetchedAt) + GUIDE_REQUEST_LEASE_MS <= now)
    return { ...item, status: "failed" as const, message: "本次研究已超时，保留原版本。" };
  return item;
}

/** The admin action and its queue receipt commit together. A second click
 * cannot enqueue another run while this company has a live request. */
export async function requestGuide(db: D1Database, ticker: string, now: Date) {
  const current = await readBusinessMapDirectory(db, ticker);
  const id = crypto.randomUUID(), at = now.toISOString();
  const request: GuideRequest = { id, startedAt: at, status: "queued", expectedVersion: current?.publicationVersion ?? null };
  const [result] = await db.batch([
    db.prepare(`INSERT INTO sec_cache(cache_key,payload,fetched_at) VALUES(?,?,?)
      ON CONFLICT(cache_key) DO UPDATE SET payload=excluded.payload, fetched_at=excluded.fetched_at
      WHERE json_extract(sec_cache.payload,'$.status') IN ('published','failed')
         OR sec_cache.fetched_at<=?`)
      .bind(key(ticker), JSON.stringify(request), at, new Date(now.getTime() - GUIDE_REQUEST_LEASE_MS).toISOString()),
    outboxStatement(db, { type: "business.guide.requested", ticker, detail: { requestId: id } }, at,
      { sql: "EXISTS(SELECT 1 FROM sec_cache WHERE cache_key=? AND json_extract(payload,'$.id')=?)", binds: [key(ticker), id] }),
  ]);
  return result!.meta.changes ? request : null;
}

/** A redelivered queue message may resume a pending review, never compose
 * again. Claiming the expected state also handles two concurrent deliveries. */
export async function transitionGuide(db: D1Database, ticker: string, before: GuideRequest, patch: Partial<GuideRequest>) {
  const after = { ...before, ...patch };
  const result = await db.prepare(`UPDATE sec_cache SET payload=?,fetched_at=? WHERE cache_key=?
    AND json_extract(payload,'$.id')=? AND json_extract(payload,'$.status')=?`)
    .bind(JSON.stringify(after), new Date().toISOString(), key(ticker), before.id, before.status).run();
  return result.meta.changes ? after : null;
}
