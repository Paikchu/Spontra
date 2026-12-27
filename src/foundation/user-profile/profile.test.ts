import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyDeliveryTier,
  computeNextDigestUtc,
  defaultInvestmentProfile,
  deriveReportingPolicy,
  isWithinQuietHours,
  normalizeTimezone,
} from "./policy.ts";

describe("user-profile adaptive reporting policy", () => {
  it("adapts detectors, cadence, template, and persona across investment styles", () => {
    const base = defaultInvestmentProfile("usr_1", "2026-12-27T00:00:00Z");

    const fundamental = deriveReportingPolicy({ ...base, primaryStyle: "fundamental_long_term" });
    assert.equal(fundamental.defaultCadence, "realtime_plus_weekly");
    assert.equal(fundamental.reportTemplate, "pm_memo");
    assert.equal(fundamental.tonePersona, "partner");
    assert.ok(fundamental.mutedDetectors.includes("technical_swing"));
    assert.ok(fundamental.highPriorityDetectors.includes("valuation_band"));

    const technical = deriveReportingPolicy({ ...base, primaryStyle: "technical_swing" });
    assert.equal(technical.defaultCadence, "realtime_plus_daily");
    assert.equal(technical.reportTemplate, "concise_bullets");
    assert.equal(technical.tonePersona, "concise_trader");
    assert.ok(technical.highPriorityDetectors.includes("technical_swing"));
    assert.equal(technical.mutedDetectors.length, 0);

    const value = deriveReportingPolicy({ ...base, primaryStyle: "value_contrarian" });
    assert.equal(value.tonePersona, "challenger");
    assert.equal(value.reportTemplate, "deep_dive");
  });

  it("enforces muting, quiet hours, P0 budget, and criticalOverride exemptions", () => {
    const base = defaultInvestmentProfile("usr_2", "2026-12-27T00:00:00Z");
    const fundamental = deriveReportingPolicy({ ...base, primaryStyle: "fundamental_long_term" });

    // Muted technical signal becomes silent.
    assert.equal(
      classifyDeliveryTier(fundamental, {
        detector: "technical_swing",
        severity: "high",
        timezone: "Asia/Shanghai",
        nowDate: new Date("2026-12-27T06:00:00Z"), // 14:00 CST
      }),
      "p2_silent",
    );

    // High priority during daytime CST -> immediate P0.
    assert.equal(
      classifyDeliveryTier(fundamental, {
        detector: "valuation_band",
        severity: "high",
        timezone: "Asia/Shanghai",
        nowDate: new Date("2026-12-27T06:00:00Z"), // 14:00 CST
        p0SentToday: 0,
      }),
      "p0_immediate",
    );

    // High priority during quiet hours (01:00 CST) -> buffered P1.
    assert.equal(
      classifyDeliveryTier(fundamental, {
        detector: "valuation_band",
        severity: "high",
        timezone: "Asia/Shanghai",
        nowDate: new Date("2026-12-27T17:00:00Z"), // 01:00 CST
      }),
      "p1_buffer",
    );

    // Critical override (e.g. margin breach) bypasses quiet hours and budget.
    assert.equal(
      classifyDeliveryTier(fundamental, {
        detector: "portfolio_risk",
        severity: "high",
        criticalOverride: true,
        timezone: "Asia/Shanghai",
        nowDate: new Date("2026-12-27T17:00:00Z"),
        p0SentToday: 99,
      }),
      "p0_immediate",
    );

    // Over daily P0 budget -> buffered P1.
    assert.equal(
      classifyDeliveryTier(fundamental, {
        detector: "valuation_band",
        severity: "high",
        timezone: "Asia/Shanghai",
        nowDate: new Date("2026-12-27T06:00:00Z"),
        p0SentToday: fundamental.maxDailyP0,
      }),
      "p1_buffer",
    );

    // Weekly-only cadence never pushes non-critical alerts immediately.
    const weekly = deriveReportingPolicy({
      ...base,
      primaryStyle: "fundamental_long_term",
      reportingPrefs: { cadence: "weekly_only" },
    });
    assert.equal(
      classifyDeliveryTier(weekly, {
        detector: "research_published",
        severity: "high",
        timezone: "Asia/Shanghai",
        nowDate: new Date("2026-12-27T06:00:00Z"),
      }),
      "p1_buffer",
    );
  });

  it("computes DST-safe next digest timestamps in America/New_York and user IANA timezone", () => {
    assert.equal(normalizeTimezone("Invalid/Zone"), "Asia/Shanghai");
    assert.equal(isWithinQuietHours(new Date("2026-12-27T15:30:00Z"), "Asia/Shanghai", { enabled: true, startHour: 23, endHour: 7 }), true);
    assert.equal(isWithinQuietHours(new Date("2026-12-27T03:30:00Z"), "Asia/Shanghai", { enabled: true, startHour: 23, endHour: 7 }), false);

    // Winter (EST, UTC-5): 08:30 EST = 13:30 UTC on Monday 2026-12-28.
    const winterDaily = computeNextDigestUtc("realtime_plus_daily", "Asia/Shanghai", new Date("2026-12-27T12:00:00Z"));
    assert.equal(winterDaily.toISOString(), "2026-12-28T13:30:00.000Z");

    // Summer (EDT, UTC-4): 08:30 EDT = 12:30 UTC on Monday 2026-07-06.
    const summerDaily = computeNextDigestUtc("realtime_plus_daily", "Asia/Shanghai", new Date("2026-07-05T12:00:00Z"));
    assert.equal(summerDaily.toISOString(), "2026-07-06T12:30:00.000Z");

    // Weekly Sunday 20:00 Asia/Shanghai (UTC+8) = Sunday 12:00 UTC.
    const weekly = computeNextDigestUtc("realtime_plus_weekly", "Asia/Shanghai", new Date("2026-12-27T06:00:00Z"));
    assert.equal(weekly.toISOString(), "2026-12-27T12:00:00.000Z");
  });
});
