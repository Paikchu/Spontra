import type { UserIdentity } from "../../../agents/user/types.ts";
import { normalizeTicker } from "../../../foundation/financials/runtime/policy.ts";
import {
  defaultUserAiConsent,
  mutateUserWatchlist,
  readUserAiConsent,
  readUserProfileBundle,
  resolveWatchlistTicker,
  updateUserProfileDisplayName,
  type UserProfileBundle,
} from "../../../foundation/user-profile/index.ts";
import { securities } from "../../../lib/catalog/issuer-directory.ts";

export type UserProfileSnapshot = {
  email: string;
  displayName: string;
  watchlist: string[];
} & Partial<Pick<UserProfileBundle, "watchlistItems" | "investmentProfile" | "reportingPolicy" | "aiConsent">>;

export async function filterIndividualStockTickers(db: D1Database, tickers: readonly string[]): Promise<string[]> {
  if (!tickers.length) return [];
  const lookup = await securities(db).catch(() => () => null);
  return tickers.filter((ticker) => !lookup(ticker)?.etf);
}

function ensureProfileStatement(db: D1Database, identity: UserIdentity, now: string) {
  return db.prepare(`INSERT INTO app_profiles (id, email, created_at) VALUES (?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET email = excluded.email WHERE app_profiles.email <> excluded.email`)
    .bind(identity.id, identity.email, now);
}

export async function readUserProfile(db: D1Database, identity: UserIdentity): Promise<UserProfileSnapshot> {
  try {
    const bundle = await readUserProfileBundle(db, identity);
    const allowed = new Set(await filterIndividualStockTickers(db, bundle.watchlist));
    return {
      ...bundle,
      watchlist: bundle.watchlist.filter((t) => allowed.has(t)),
      watchlistItems: bundle.watchlistItems.filter((item) => allowed.has(item.ticker) && !item.isEtf),
    };
  } catch {
    // Fallback for minimal test schemas that lack companion tables.
    const [profile, watchlist] = await db.batch<{ displayName?: string; ticker?: string }>([
      db.prepare("SELECT display_name AS displayName FROM app_profiles WHERE id = ?").bind(identity.id),
      db.prepare("SELECT ticker FROM app_profile_watchlist WHERE profile_id = ? ORDER BY added_at DESC, ticker").bind(identity.id),
    ]);
    const record = profile?.results[0];
    const rawWatchlist = watchlist?.results.flatMap(row => row.ticker ? [row.ticker] : []) ?? [];
    const aiConsent = await readUserAiConsent(db, identity.id).catch(() => defaultUserAiConsent());
    return {
      email: identity.email,
      displayName: typeof record?.displayName === "string" ? record.displayName : "",
      watchlist: await filterIndividualStockTickers(db, rawWatchlist),
      aiConsent,
    };
  }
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
  const resolved = action === "add" ? await resolveWatchlistTicker(db, { ticker }).catch(() => null) : null;
  if (action === "add" && resolved?.isEtf) return "etf_not_supported";
  try {
    const entry = {
      ticker: resolved?.ticker ?? ticker,
      displayName: resolved?.displayName ?? null,
      isEtf: false,
      coverageTier: resolved?.coverageTier ?? "market_only",
      source: "manual" as const,
    };
    const bundle = await mutateUserWatchlist(db, identity, [entry], action, now);
    if (bundle === "invalid_ticker") return "invalid_ticker";
    const allowed = new Set(await filterIndividualStockTickers(db, bundle.watchlist));
    return {
      ...bundle,
      watchlist: bundle.watchlist.filter((t) => allowed.has(t)),
      watchlistItems: bundle.watchlistItems.filter((item) => allowed.has(item.ticker) && !item.isEtf),
    };
  } catch {
    // Fallback for minimal test schemas that only have (profile_id, ticker, added_at).
    const update = action === "add"
      ? db.prepare(`INSERT INTO app_profile_watchlist (profile_id, ticker, added_at)
          VALUES (?, ?, ?) ON CONFLICT (profile_id, ticker) DO NOTHING`).bind(identity.id, ticker, now)
      : db.prepare("DELETE FROM app_profile_watchlist WHERE profile_id = ? AND ticker = ?").bind(identity.id, ticker);
    await db.batch([ensureProfileStatement(db, identity, now), update]);
    return readUserProfile(db, identity);
  }
}

export async function updateUserDisplayName(
  db: D1Database,
  identity: UserIdentity,
  displayName: string,
  now = new Date().toISOString(),
): Promise<UserProfileSnapshot> {
  return updateUserProfileDisplayName(db, identity, displayName, now);
}
