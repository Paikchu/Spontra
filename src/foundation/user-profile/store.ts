import { resolveSecurityCandidate } from "../../lib/catalog/issuer-directory.ts";
import { readYahooChart, yahooChartUrl, yahooSymbol } from "../financials/market/yahoo.ts";
import { normalizeTicker } from "../financials/runtime/policy.ts";
import type {
  CoverageTier,
  DecisionFramework,
  ReportingPreferences,
  UserInvestmentProfile,
  UserInvestmentProfilePatch,
  UserProfileBundle,
  WatchlistItemDetail,
  WatchlistSource,
} from "./contract.ts";
import { defaultInvestmentProfile, deriveReportingPolicy, normalizeTimezone } from "./policy.ts";

export type UserIdentityRef = { id: string; email: string };

type ProfileRow = { display_name?: string };
type WatchlistRow = {
  ticker: string;
  added_at: string;
  source?: string | null;
  display_name?: string | null;
  is_etf?: number | null;
  coverage_tier?: string | null;
  note?: string | null;
  covered_count?: number | null;
};

type InvestmentProfileRow = {
  profile_id: string;
  onboarding_status: UserInvestmentProfile["onboardingStatus"];
  onboarding_step: UserInvestmentProfile["onboardingStep"];
  primary_style: UserInvestmentProfile["primaryStyle"];
  secondary_styles_json: string;
  holding_horizon: UserInvestmentProfile["holdingHorizon"];
  risk_tolerance: UserInvestmentProfile["riskTolerance"];
  max_drawdown_pct: number | null;
  decision_framework_json: string;
  reporting_prefs_json: string;
  timezone: string;
  profile_version: number;
  created_at: string;
  updated_at: string;
};

function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToInvestmentProfile(row: InvestmentProfileRow | null | undefined, profileId: string): UserInvestmentProfile {
  if (!row) return defaultInvestmentProfile(profileId);
  return {
    profileId: row.profile_id,
    onboardingStatus: row.onboarding_status,
    onboardingStep: row.onboarding_step,
    primaryStyle: row.primary_style,
    secondaryStyles: safeJson(row.secondary_styles_json, []),
    holdingHorizon: row.holding_horizon,
    riskTolerance: row.risk_tolerance,
    maxDrawdownPct: row.max_drawdown_pct ?? null,
    decisionFramework: safeJson<DecisionFramework>(row.decision_framework_json, {}),
    reportingPrefs: safeJson<ReportingPreferences>(row.reporting_prefs_json, {}),
    timezone: normalizeTimezone(row.timezone),
    profileVersion: Number(row.profile_version ?? 1),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function ensureAppProfileStmt(db: D1Database, identity: UserIdentityRef, nowIso: string) {
  return db
    .prepare(
      `INSERT INTO app_profiles (id, email, created_at) VALUES (?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET email = excluded.email WHERE app_profiles.email <> excluded.email`,
    )
    .bind(identity.id, identity.email, nowIso);
}

export async function readUserProfileBundle(
  db: D1Database,
  identity: UserIdentityRef,
): Promise<UserProfileBundle> {
  const [profileRes, watchlistRes, invRes] = await db.batch([
    db.prepare("SELECT display_name FROM app_profiles WHERE id = ?").bind(identity.id),
    db
      .prepare(
        `SELECT w.ticker, w.added_at, w.source, w.display_name, w.is_etf, w.coverage_tier, w.note,
                (SELECT COUNT(1) FROM research_current_publications p
                 WHERE p.ticker = w.ticker AND p.skill_id IN ('earnings', 'business')) AS covered_count
         FROM app_profile_watchlist w
         WHERE w.profile_id = ?
         ORDER BY w.added_at DESC, w.ticker`,
      )
      .bind(identity.id),
    db.prepare("SELECT * FROM user_investment_profiles WHERE profile_id = ?").bind(identity.id),
  ]);

  const profileRow = (profileRes?.results?.[0] ?? null) as ProfileRow | null;
  const watchlistRows = (watchlistRes?.results ?? []) as WatchlistRow[];
  const invRow = (invRes?.results?.[0] ?? null) as InvestmentProfileRow | null;

  const watchlistItems: WatchlistItemDetail[] = watchlistRows.map((row) => {
    const covered = Number(row.covered_count ?? 0) > 0;
    const coverageTier: CoverageTier = covered ? "full_research" : "market_only";
    const source: WatchlistSource =
      row.source === "agent_onboarding" || row.source === "agent_chat" ? row.source : "manual";
    return {
      ticker: row.ticker,
      displayName: row.display_name?.trim() || row.ticker,
      isEtf: Boolean(row.is_etf),
      coverageTier,
      source,
      note: row.note ?? null,
      addedAt: row.added_at,
    };
  });

  const investmentProfile = rowToInvestmentProfile(invRow, identity.id);
  const reportingPolicy = deriveReportingPolicy(investmentProfile);

  return {
    email: identity.email,
    displayName: typeof profileRow?.display_name === "string" ? profileRow.display_name : "",
    watchlist: watchlistItems.map((i) => i.ticker),
    watchlistItems,
    investmentProfile,
    reportingPolicy,
  };
}

export async function readInvestmentProfileAndPolicy(
  db: D1Database | undefined,
  profileId: string,
): Promise<{ profile: UserInvestmentProfile; policy: ReturnType<typeof deriveReportingPolicy> }> {
  if (!db || !profileId) {
    const profile = defaultInvestmentProfile(profileId);
    return { profile, policy: deriveReportingPolicy(profile) };
  }
  const row = await db
    .prepare("SELECT * FROM user_investment_profiles WHERE profile_id = ?")
    .bind(profileId)
    .first<InvestmentProfileRow>()
    .catch(() => null);
  const profile = rowToInvestmentProfile(row, profileId);
  return { profile, policy: deriveReportingPolicy(profile) };
}

export async function upsertUserInvestmentProfile(
  db: D1Database,
  identity: UserIdentityRef,
  patch: UserInvestmentProfilePatch,
  nowIso = new Date().toISOString(),
): Promise<UserProfileBundle> {
  const existingRow = await db
    .prepare("SELECT * FROM user_investment_profiles WHERE profile_id = ?")
    .bind(identity.id)
    .first<InvestmentProfileRow>()
    .catch(() => null);
  const base = rowToInvestmentProfile(existingRow, identity.id);

  const mergedDecision: DecisionFramework = {
    ...base.decisionFramework,
    ...(patch.decisionFramework ?? {}),
  };
  const mergedReporting: ReportingPreferences = {
    ...base.reportingPrefs,
    ...(patch.reportingPrefs ?? {}),
    ...(patch.reportingPrefs?.quietHours
      ? {
          quietHours: {
            enabled: patch.reportingPrefs.quietHours.enabled,
            startHour: patch.reportingPrefs.quietHours.startHour,
            endHour: patch.reportingPrefs.quietHours.endHour,
          },
        }
      : {}),
  };

  const next: UserInvestmentProfile = {
    ...base,
    onboardingStatus: patch.onboardingStatus ?? base.onboardingStatus,
    onboardingStep: patch.onboardingStep ?? base.onboardingStep,
    primaryStyle: patch.primaryStyle ?? base.primaryStyle,
    secondaryStyles: patch.secondaryStyles ?? base.secondaryStyles,
    holdingHorizon: patch.holdingHorizon ?? base.holdingHorizon,
    riskTolerance: patch.riskTolerance ?? base.riskTolerance,
    maxDrawdownPct: patch.maxDrawdownPct !== undefined ? patch.maxDrawdownPct : base.maxDrawdownPct,
    decisionFramework: mergedDecision,
    reportingPrefs: mergedReporting,
    timezone: normalizeTimezone(patch.timezone ?? base.timezone),
    profileVersion: existingRow ? base.profileVersion + 1 : 1,
    createdAt: existingRow?.created_at ?? nowIso,
    updatedAt: nowIso,
  };

  await db.batch([
    ensureAppProfileStmt(db, identity, nowIso),
    db
      .prepare(
        `INSERT INTO user_investment_profiles (
          profile_id, onboarding_status, onboarding_step, primary_style, secondary_styles_json,
          holding_horizon, risk_tolerance, max_drawdown_pct, decision_framework_json,
          reporting_prefs_json, timezone, profile_version, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(profile_id) DO UPDATE SET
          onboarding_status = excluded.onboarding_status,
          onboarding_step = excluded.onboarding_step,
          primary_style = excluded.primary_style,
          secondary_styles_json = excluded.secondary_styles_json,
          holding_horizon = excluded.holding_horizon,
          risk_tolerance = excluded.risk_tolerance,
          max_drawdown_pct = excluded.max_drawdown_pct,
          decision_framework_json = excluded.decision_framework_json,
          reporting_prefs_json = excluded.reporting_prefs_json,
          timezone = excluded.timezone,
          profile_version = excluded.profile_version,
          updated_at = excluded.updated_at`,
      )
      .bind(
        identity.id,
        next.onboardingStatus,
        next.onboardingStep,
        next.primaryStyle,
        JSON.stringify(next.secondaryStyles),
        next.holdingHorizon,
        next.riskTolerance,
        next.maxDrawdownPct,
        JSON.stringify(next.decisionFramework),
        JSON.stringify(next.reportingPrefs),
        next.timezone,
        next.profileVersion,
        next.createdAt,
        next.updatedAt,
      ),
    db
      .prepare(
        `UPDATE user_agent_subscribers
         SET primary_style = ?, onboarding_status = ?, timezone = ?
         WHERE user_sub = ?`,
      )
      .bind(next.primaryStyle, next.onboardingStatus, next.timezone, identity.id),
  ]);

  return readUserProfileBundle(db, identity);
}

export type WatchlistMutationEntry = {
  ticker: string;
  displayName?: string | null;
  isEtf?: boolean;
  coverageTier?: CoverageTier;
  source?: WatchlistSource;
  note?: string | null;
};

export async function mutateUserWatchlist(
  db: D1Database,
  identity: UserIdentityRef,
  entries: readonly WatchlistMutationEntry[],
  action: "add" | "remove",
  nowIso = new Date().toISOString(),
): Promise<UserProfileBundle | "invalid_ticker"> {
  const normalized: Array<WatchlistMutationEntry & { ticker: string }> = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const ticker = normalizeTicker(entry.ticker);
    if (!ticker || seen.has(ticker)) continue;
    seen.add(ticker);
    normalized.push({ ...entry, ticker });
  }
  if (!normalized.length) return "invalid_ticker";

  const stmts: D1PreparedStatement[] = [ensureAppProfileStmt(db, identity, nowIso)];
  for (const entry of normalized) {
    if (action === "add") {
      stmts.push(
        db
          .prepare(
            `INSERT INTO app_profile_watchlist (
              profile_id, ticker, added_at, source, display_name, is_etf, coverage_tier, note
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (profile_id, ticker) DO UPDATE SET
              display_name = COALESCE(excluded.display_name, app_profile_watchlist.display_name),
              is_etf = MAX(app_profile_watchlist.is_etf, excluded.is_etf),
              coverage_tier = excluded.coverage_tier,
              note = COALESCE(excluded.note, app_profile_watchlist.note)`,
          )
          .bind(
            identity.id,
            entry.ticker,
            nowIso,
            entry.source ?? "manual",
            entry.displayName?.trim() || null,
            entry.isEtf ? 1 : 0,
            entry.coverageTier ?? "market_only",
            entry.note?.trim().slice(0, 160) || null,
          ),
      );
    } else {
      stmts.push(
        db
          .prepare("DELETE FROM app_profile_watchlist WHERE profile_id = ? AND ticker = ?")
          .bind(identity.id, entry.ticker),
      );
    }
  }
  await db.batch(stmts);
  return readUserProfileBundle(db, identity);
}

export async function updateUserProfileDisplayName(
  db: D1Database,
  identity: UserIdentityRef,
  displayName: string,
  nowIso = new Date().toISOString(),
): Promise<UserProfileBundle> {
  await db.batch([
    ensureAppProfileStmt(db, identity, nowIso),
    db.prepare("UPDATE app_profiles SET display_name = ? WHERE id = ?").bind(displayName.trim(), identity.id),
  ]);
  return readUserProfileBundle(db, identity);
}

export type ResolvedSecurityWatchlistItem = {
  ticker: string;
  displayName: string;
  isEtf: boolean;
  coverageTier: CoverageTier;
  resolvedBy: "directory" | "yahoo" | "raw";
};

/**
 * 3-tier zero-hardcode security resolver:
 * 1) Unified Nasdaq Trader (stocks + ETFs) & SEC EDGAR directory lookup
 * 2) Yahoo Finance chart endpoint validation (for cold directory caches / newer listings)
 * 3) Coverage-tier check against `research_current_publications`
 */
export async function resolveWatchlistTicker(
  db: D1Database,
  input: { ticker?: string; query?: string },
  fetcher: typeof fetch = fetch,
): Promise<ResolvedSecurityWatchlistItem | null> {
  const fromDir = await resolveSecurityCandidate(db, input).catch(() => null);
  const ticker = fromDir?.ticker ?? normalizeTicker(input.ticker ?? "");
  let displayName = fromDir?.name ?? "";
  let isEtf = fromDir?.isEtf ?? false;
  let resolvedBy: "directory" | "yahoo" | "raw" = fromDir ? "directory" : "raw";

  if (!fromDir && ticker) {
    const chart = await readYahooChart(
      yahooChartUrl(yahooSymbol(ticker), { range: "5d", interval: "1d" }),
      fetcher,
      new Date(),
    ).catch(() => null);
    if (!chart || chart.points.length === 0) return null;
    isEtf = (chart.instrumentType ?? "").toUpperCase() === "ETF";
    displayName = ticker;
    resolvedBy = "yahoo";
  }

  if (!ticker) return null;

  const coveredRow = await db
    .prepare(
      "SELECT 1 AS ok FROM research_current_publications WHERE ticker = ? AND skill_id IN ('earnings', 'business') LIMIT 1",
    )
    .bind(ticker)
    .first<{ ok: number }>()
    .catch(() => null);

  return {
    ticker,
    displayName: displayName || ticker,
    isEtf,
    coverageTier: coveredRow ? "full_research" : "market_only",
    resolvedBy,
  };
}
