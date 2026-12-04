import type { D1Like } from "./d1-support.ts";

export type SecCacheRecord<T> = {
  payload: T;
  fetchedAt: string;
};

/**
 * Shared D1 key-value cache (`sec_cache`) used across foundation and agent layers.
 */
export function cacheKeyPrefixRange(prefix: string): [string, string] {
  return [prefix, `${prefix}\uffff`];
}

export class D1CacheStore {
  private readonly database: D1Like;

  constructor(database: D1Like) {
    this.database = database;
  }

  async getCache<T>(key: string): Promise<SecCacheRecord<T> | null> {
    const row = await this.database.prepare(`
      SELECT payload, fetched_at AS fetchedAt
      FROM sec_cache
      WHERE cache_key = ?
    `).bind(key).first<{ payload: string; fetchedAt: string }>();
    if (!row) return null;
    try {
      return { payload: JSON.parse(row.payload) as T, fetchedAt: row.fetchedAt };
    } catch {
      return null;
    }
  }

  async listCacheByPrefix<T>(prefix: string): Promise<Array<{ cacheKey: string; payload: T; fetchedAt: string }>> {
    const rows = await this.database.prepare(`
      SELECT cache_key AS cacheKey, payload, fetched_at AS fetchedAt
      FROM sec_cache
      WHERE cache_key >= ? AND cache_key < ?
    `).bind(prefix, `${prefix}\uffff`).all<{ cacheKey: string; payload: string; fetchedAt: string }>();
    const out: Array<{ cacheKey: string; payload: T; fetchedAt: string }> = [];
    for (const row of rows.results) {
      try { out.push({ cacheKey: row.cacheKey, payload: JSON.parse(row.payload) as T, fetchedAt: row.fetchedAt }); }
      catch { /* ignore malformed row */ }
    }
    return out;
  }

  /** Batch read of cache entries by exact key, avoiding per-row queries on list pages. */
  async getCaches<T>(keys: readonly string[]): Promise<Map<string, SecCacheRecord<T>>> {
    const out = new Map<string, SecCacheRecord<T>>();
    const unique = [...new Set(keys)];
    for (let i = 0; i < unique.length; i += 80) {
      const slice = unique.slice(i, i + 80);
      const placeholders = slice.map(() => "?").join(", ");
      const rows = await this.database.prepare(`
        SELECT cache_key AS cacheKey, payload, fetched_at AS fetchedAt
        FROM sec_cache
        WHERE cache_key IN (${placeholders})
      `).bind(...slice).all<{ cacheKey: string; payload: string; fetchedAt: string }>();
      for (const row of rows.results) {
        try {
          out.set(row.cacheKey, { payload: JSON.parse(row.payload) as T, fetchedAt: row.fetchedAt });
        } catch {
          /* Skip malformed cache entry. */
        }
      }
    }
    return out;
  }

  async setCache<T>(key: string, payload: T, fetchedAt: string): Promise<void> {
    await this.database.prepare(`
      INSERT INTO sec_cache (cache_key, payload, fetched_at)
      VALUES (?, ?, ?)
      ON CONFLICT(cache_key) DO UPDATE SET
        payload = excluded.payload,
        fetched_at = excluded.fetched_at
    `).bind(key, JSON.stringify(payload), fetchedAt).run();
  }
}
