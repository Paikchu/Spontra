import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import { readUserProfile, updateUserWatchlist } from "./profile.ts";

function createTestDb(sql: DatabaseSync): D1Database {
  sql.exec(`
    CREATE TABLE app_profiles (id TEXT PRIMARY KEY, email TEXT NOT NULL, display_name TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
    CREATE TABLE app_profile_watchlist (profile_id TEXT NOT NULL, ticker TEXT NOT NULL, added_at TEXT NOT NULL, PRIMARY KEY (profile_id, ticker));
    CREATE TABLE sec_cache (cache_key TEXT PRIMARY KEY, payload TEXT NOT NULL, fetched_at TEXT NOT NULL);
  `);
  const listings = [
    ["NVDA", "NVIDIA Corporation - Common Stock", false],
    ["AAPL", "Apple Inc. - Common Stock", false],
    ["QQQ", "Invesco QQQ Trust, Series 1", true],
    ["DRAM", "Roundhill Memory ETF", true],
    ["SLV", "iShares Silver Trust", true],
    ["SGOV", "iShares 0-3 Month Treasury Bond ETF", true],
  ];
  sql.prepare("INSERT INTO sec_cache (cache_key, payload, fetched_at) VALUES (?, ?, ?)").run(
    "catalog:listings:v1",
    JSON.stringify(listings),
    new Date().toISOString(),
  );
  const makePrepared = (query: string) => {
    const stmt = sql.prepare(query);
    return {
      bind: (...params: SQLInputValue[]) => ({
        run: async () => ({ meta: stmt.run(...params) }),
        all: async () => ({ results: stmt.all(...params) }),
        first: async () => stmt.get(...params) ?? null,
      }),
    };
  };
  return {
    prepare: makePrepared,
    batch: async (stmts: Array<{ all?: () => Promise<unknown>; run?: () => Promise<unknown> }>) =>
      Promise.all(stmts.map((s) => (s.all ? s.all() : s.run?.()))),
  } as unknown as D1Database;
}

test("watchlist filters out ETFs on read, rejects adding ETFs, and still allows removing legacy ETFs", async (t) => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const db = createTestDb(sql);
  const identity = { id: "user-1", email: "user@example.org" };

  sql.prepare("INSERT INTO app_profiles (id, email, display_name, created_at) VALUES (?, ?, ?, ?)").run(
    identity.id,
    identity.email,
    "Max",
    "2026-12-27T00:00:00.000Z",
  );
  const insertWatch = sql.prepare("INSERT INTO app_profile_watchlist (profile_id, ticker, added_at) VALUES (?, ?, ?)");
  insertWatch.run(identity.id, "NVDA", "2026-12-27T00:01:00.000Z");
  insertWatch.run(identity.id, "QQQ", "2026-12-27T00:02:00.000Z");
  insertWatch.run(identity.id, "DRAM", "2026-12-27T00:03:00.000Z");
  insertWatch.run(identity.id, "SLV", "2026-12-27T00:04:00.000Z");
  insertWatch.run(identity.id, "SGOV", "2026-12-27T00:05:00.000Z");

  const profile = await readUserProfile(db, identity);
  assert.deepEqual(profile.watchlist, ["NVDA"]);

  assert.equal(await updateUserWatchlist(db, identity, "QQQ", "add"), "etf_not_supported");
  assert.equal(await updateUserWatchlist(db, identity, "DRAM", "add"), "etf_not_supported");
  assert.equal(await updateUserWatchlist(db, identity, "SLV", "add"), "etf_not_supported");
  assert.equal(await updateUserWatchlist(db, identity, "SGOV", "add"), "etf_not_supported");

  const added = await updateUserWatchlist(db, identity, "AAPL", "add", "2026-12-27T00:06:00.000Z");
  assert.notEqual(added, "invalid_ticker");
  assert.notEqual(added, "etf_not_supported");
  assert.deepEqual((added as { watchlist: string[] }).watchlist, ["AAPL", "NVDA"]);

  const removed = await updateUserWatchlist(db, identity, "QQQ", "remove");
  assert.notEqual(removed, "invalid_ticker");
  assert.notEqual(removed, "etf_not_supported");
  const remainingRaw = sql.prepare("SELECT ticker FROM app_profile_watchlist WHERE profile_id = ?").all(identity.id) as Array<{ ticker: string }>;
  assert.equal(remainingRaw.some((r) => r.ticker === "QQQ"), false);
});
