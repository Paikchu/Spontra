import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import { upsertUserInvestmentProfile, userInvestmentProfilePatchSchema } from "../../../foundation/user-profile/index.ts";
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

test("investment style text round-trips by owner, clears explicitly and leaves preferences unchanged", async (t) => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const db = createTestDb(sql);
  sql.exec("CREATE TABLE research_current_publications (ticker TEXT, skill_id TEXT)");
  for (const migration of ["0081_user_agent_subscribers", "0094_macro_push_devices", "0100_user_companion_system"]) {
    sql.exec(readFileSync(new URL(`../../../../migrations/${migration}.sql`, import.meta.url), "utf8"));
  }
  const identity = { id: "settings", email: "settings@example.org" };
  const save = (body: unknown) => upsertUserInvestmentProfile(db, identity, userInvestmentProfilePatchSchema.parse(body));
  await save({
    primaryStyle: "fundamental_long_term",
    secondaryStyles: ["value_contrarian"],
    maxDrawdownPct: 18,
    decisionFramework: { hurdleRatePct: 12, marginOfSafetyPct: 20, sbcTreatment: "deduct_as_cash", focusThemes: ["cloud"] },
    reportingPrefs: { cadence: "weekly_only", tonePersona: "partner", mutedDetectors: ["macro_signal"] },
  });

  const styleText = "我偏好有定价权的公司。\n单只股票仓位不超过 15%，不使用杠杆。";
  const changed = await save({ decisionFramework: { styleText: "  " + styleText + "  " } });
  assert.equal(changed.investmentProfile.decisionFramework.styleText, styleText);
  assert.equal(changed.reportingPolicy.defaultCadence, "weekly_only");
  assert.equal(changed.investmentProfile.maxDrawdownPct, 18);
  assert.equal(changed.investmentProfile.onboardingStatus, "not_started");
  assert.deepEqual(changed.investmentProfile.secondaryStyles, ["value_contrarian"]);
  const other = await readUserProfile(db, { id: "other", email: "other@example.org" });
  assert.equal(other.investmentProfile?.decisionFramework.styleText, undefined);
  await save({ riskTolerance: "moderate" });
  const loaded = await readUserProfile(db, identity);
  assert.deepEqual(loaded.investmentProfile?.decisionFramework, {
    styleText, hurdleRatePct: 12, marginOfSafetyPct: 20, sbcTreatment: "deduct_as_cash", focusThemes: ["cloud"],
  });
  assert.deepEqual(loaded.investmentProfile?.reportingPrefs, { cadence: "weekly_only", tonePersona: "partner", mutedDetectors: ["macro_signal"] });
  await save({ decisionFramework: { styleText: "" } });
  assert.equal((await readUserProfile(db, identity)).investmentProfile?.decisionFramework.styleText, "");
  assert.equal(userInvestmentProfilePatchSchema.safeParse({ decisionFramework: { styleText: "字".repeat(2001) } }).success, false);
  assert.equal(userInvestmentProfilePatchSchema.safeParse({ decisionFramework: { styleText: "字".repeat(2000) } }).success, true);
});

test("a failed read cannot turn a partial profile edit into a reset", async () => {
  let wrote = false;
  const db = {
    prepare: () => ({ bind: () => ({ first: async () => { throw new Error("read failed"); } }) }),
    batch: async () => { wrote = true; },
  } as unknown as D1Database;
  await assert.rejects(
    upsertUserInvestmentProfile(db, { id: "settings", email: "settings@example.org" }, { riskTolerance: "moderate" }),
    /read failed/,
  );
  assert.equal(wrote, false);
});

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
