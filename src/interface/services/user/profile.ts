import type { UserIdentity } from "../../../agents/user/types.ts";
import { normalizeTicker } from "../../../foundation/financials/runtime/policy.ts";
import { securities } from "../../../lib/catalog/issuer-directory.ts";

export type UserProfileSnapshot = {
  email: string;
  displayName: string;
  watchlist: string[];
};

export async function filterIndividualStockTickers(db: D1Database, tickers: readonly string[]): Promise<string[]> {
  if (!tickers.length) return [];
  const lookup = await securities(db).catch(() => () => null);
  return tickers.filter((ticker) => !lookup(ticker)?.etf);
}

export async function readUserProfile(db: D1Database, identity: UserIdentity): Promise<UserProfileSnapshot> {
  const [profile, watchlist] = await db.batch<{ displayName?: string; ticker?: string }>([
    db.prepare("SELECT display_name AS displayName FROM app_profiles WHERE id = ?").bind(identity.id),
    db.prepare("SELECT ticker FROM app_profile_watchlist WHERE profile_id = ? ORDER BY added_at DESC, ticker").bind(identity.id),
  ]);
  const record = profile?.results[0];
  const rawWatchlist = watchlist?.results.flatMap(row => row.ticker ? [row.ticker] : []) ?? [];
  return {
    email: identity.email,
    displayName: typeof record?.displayName === "string" ? record.displayName : "",
    watchlist: await filterIndividualStockTickers(db, rawWatchlist),
  };
}

function ensureProfileStatement(db: D1Database, identity: UserIdentity, now: string) {
  return db.prepare(`INSERT INTO app_profiles (id, email, created_at) VALUES (?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET email = excluded.email WHERE app_profiles.email <> excluded.email`)
    .bind(identity.id, identity.email, now);
}

export async function updateUserWatchlist(
  db: D1Database,
  identity: UserIdentity,
  rawTicker: string,
  action: "add" | "remove",
  now = new Date().toISOString(),
): Promise<UserProfileSnapshot | "invalid_ticker" | "etf_not_supported"> {
  const ticker = normalizeTicker(rawTicker);
  if (!ticker) return "invalid_ticker";
  if (action === "add") {
    const lookup = await securities(db).catch(() => () => null);
    if (lookup(ticker)?.etf) return "etf_not_supported";
  }
  const update = action === "add"
    ? db.prepare(`INSERT INTO app_profile_watchlist (profile_id, ticker, added_at)
        VALUES (?, ?, ?) ON CONFLICT (profile_id, ticker) DO NOTHING`).bind(identity.id, ticker, now)
    : db.prepare("DELETE FROM app_profile_watchlist WHERE profile_id = ? AND ticker = ?").bind(identity.id, ticker);
  await db.batch([ensureProfileStatement(db, identity, now), update]);
  return readUserProfile(db, identity);
}

export async function updateUserDisplayName(
  db: D1Database,
  identity: UserIdentity,
  displayName: string,
  now = new Date().toISOString(),
): Promise<UserProfileSnapshot> {
  await db.batch([
    ensureProfileStatement(db, identity, now),
    db.prepare("UPDATE app_profiles SET display_name = ? WHERE id = ?").bind(displayName.trim(), identity.id),
  ]);
  return readUserProfile(db, identity);
}
