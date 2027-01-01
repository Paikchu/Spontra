import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MacroSeriesRow } from "./contract.ts";
import type { ProviderPoint } from "./providers/types.ts";
import {
  daysBetween,
  fiveDayDelta,
  lookbackDelta,
  round,
  rowVal,
  toUtcDayMs,
} from "./series-math.ts";

function makeRow(seriesId: string, latestValue: number | null): MacroSeriesRow {
  return {
    seriesId,
    pillar: "rates",
    tier: "core",
    titleEn: seriesId,
    titleZh: seriesId,
    unit: "%",
    frequency: "daily",
    sourceName: "test",
    sourceSeriesCode: seriesId,
    sourceUrl: "https://example.test",
    isDerived: false,
    enabled: true,
    latestDate: "2026-10-10",
    latestValue,
    prevValue: null,
    deltaAbs: null,
    deltaPct: null,
    zScore3y: null,
    pctRank3y: null,
    status: "ok",
    lastError: null,
    updatedAt: "2026-10-10T00:00:00Z",
  };
}

describe("series-math helpers", () => {
  describe("round", () => {
    it("rounds to explicit decimal precisions and uses 4 decimals by default", () => {
      assert.equal(round(1.23456), 1.2346);
      assert.equal(round(1.23454), 1.2345);
      assert.equal(round(1.235, 2), 1.24);
      assert.equal(round(-3.14159, 3), -3.142);
      assert.equal(round(42.6, 0), 43);
    });
  });

  describe("rowVal", () => {
    it("returns finite latestValue including zero, and null for missing or non-finite values", () => {
      const byId = new Map<string, MacroSeriesRow>([
        ["valid", makeRow("valid", 4.25)],
        ["zero", makeRow("zero", 0)],
        ["null_val", makeRow("null_val", null)],
        ["nan_val", makeRow("nan_val", Number.NaN)],
        ["inf_val", makeRow("inf_val", Number.POSITIVE_INFINITY)],
      ]);

      assert.equal(rowVal(byId, "valid"), 4.25);
      assert.equal(rowVal(byId, "zero"), 0);
      assert.equal(rowVal(byId, "null_val"), null);
      assert.equal(rowVal(byId, "nan_val"), null);
      assert.equal(rowVal(byId, "inf_val"), null);
      assert.equal(rowVal(byId, "missing"), null);
    });
  });

  describe("toUtcDayMs and daysBetween", () => {
    it("normalizes both YYYY-MM-DD and full ISO timestamps to UTC midnight", () => {
      const midnightMs = Date.UTC(2026, 9, 10, 0, 0, 0);
      assert.equal(toUtcDayMs("2026-10-10"), midnightMs);
      assert.equal(toUtcDayMs("2026-10-10T18:45:30Z"), midnightMs);
      assert.equal(toUtcDayMs("2026-10-10T23:59:59.999+08:00"), midnightMs);
    });

    it("computes integer day differences across YYYY-MM-DD and full ISO timestamps", () => {
      assert.equal(daysBetween("2026-10-01", "2026-10-06"), 5);
      assert.equal(daysBetween("2026-10-01T22:00:00Z", "2026-10-06T01:00:00Z"), 5);
      assert.equal(daysBetween("2026-10-06", "2026-10-06T12:30:00Z"), 0);
      assert.equal(daysBetween("2026-10-06", "2026-10-01"), -5);
      assert.equal(daysBetween("2024-02-28", "2024-03-01"), 2);
    });
  });

  describe("lookbackDelta", () => {
    it("returns null for undefined, empty, or single-point series", () => {
      assert.equal(lookbackDelta(undefined, 5, 14), null);
      assert.equal(lookbackDelta([], 5, 14), null);
      assert.equal(lookbackDelta([{ date: "2026-10-10", value: 4.5 }], 5, 14), null);
    });

    it("respects inclusive minDays and maxDays boundaries and skips closer points", () => {
      const pts: ProviderPoint[] = [
        { date: "2026-09-20", value: 1.0 },
        { date: "2026-10-05", value: 2.12345 },
        { date: "2026-10-07", value: 3.0 },
        { date: "2026-10-10", value: 4.0 },
      ];
      // 2026-10-07 has gap 3 (< 5, skipped); 2026-10-05 has exact gap 5 (matches minDays)
      assert.equal(lookbackDelta(pts, 5, 14), 1.8766);

      // Exact maxDays boundary (gap 14)
      const exactMaxPts: ProviderPoint[] = [
        { date: "2026-09-26", value: 10 },
        { date: "2026-10-10", value: 12.5 },
      ];
      assert.equal(lookbackDelta(exactMaxPts, 5, 14), 2.5);

      // Gap exceeds maxDays (gap 15 > 14) -> returns null
      const tooOldPts: ProviderPoint[] = [
        { date: "2026-09-25", value: 10 },
        { date: "2026-10-10", value: 12.5 },
      ];
      assert.equal(lookbackDelta(tooOldPts, 5, 14), null);

      // All prior points closer than minDays -> returns null
      const tooRecentPts: ProviderPoint[] = [
        { date: "2026-10-07", value: 10 },
        { date: "2026-10-09", value: 11 },
        { date: "2026-10-10", value: 12 },
      ];
      assert.equal(lookbackDelta(tooRecentPts, 5, 14), null);
    });

    it("handles full ISO timestamps consistently with date-only strings", () => {
      const pts: ProviderPoint[] = [
        { date: "2026-10-01T23:30:00Z", value: 4.1 },
        { date: "2026-10-06T00:15:00Z", value: 4.45 },
      ];
      assert.equal(lookbackDelta(pts, 5, 14), 0.35);
    });
  });

  describe("fiveDayDelta", () => {
    it("returns null for undefined, empty, or single-point series", () => {
      assert.equal(fiveDayDelta(undefined), null);
      assert.equal(fiveDayDelta([]), null);
      assert.equal(fiveDayDelta([{ date: "2026-10-10", value: 4.2 }]), null);
    });

    it("selects the latest point on or before latestDate - 5 days across date-only and full ISO timestamps", () => {
      const ptsDateOnly: ProviderPoint[] = [
        { date: "2026-10-01", value: 100 },
        { date: "2026-10-04", value: 105 },
        { date: "2026-10-05", value: 110 },
        { date: "2026-10-08", value: 115 },
        { date: "2026-10-10", value: 125.12346 },
      ];
      assert.equal(fiveDayDelta(ptsDateOnly), 15.1235);

      const ptsFullIso: ProviderPoint[] = [
        { date: "2026-10-01T20:00:00Z", value: 100 },
        { date: "2026-10-05T23:59:59Z", value: 110 },
        { date: "2026-10-10T00:00:01Z", value: 125.12346 },
      ];
      assert.equal(fiveDayDelta(ptsFullIso), 15.1235);
    });

    it("falls back to points[Math.max(0, length - 6)] when no point is at least 5 days old", () => {
      // Fewer than 6 points, all within 3 days -> falls back to points[0]
      const shortPts: ProviderPoint[] = [
        { date: "2026-10-08", value: 10 },
        { date: "2026-10-09", value: 12 },
        { date: "2026-10-10", value: 15 },
      ];
      assert.equal(fiveDayDelta(shortPts), 5);

      // More than 6 intraday/duplicate-date points within 5 days -> falls back to points[length - 6]
      const densePts: ProviderPoint[] = [
        { date: "2026-10-08T01:00:00Z", value: 1 },
        { date: "2026-10-08T06:00:00Z", value: 2 },
        { date: "2026-10-08T12:00:00Z", value: 3 },
        { date: "2026-10-09T01:00:00Z", value: 4 },
        { date: "2026-10-09T06:00:00Z", value: 5 },
        { date: "2026-10-09T12:00:00Z", value: 6 },
        { date: "2026-10-10T01:00:00Z", value: 7 },
        { date: "2026-10-10T12:00:00Z", value: 10 },
      ];
      // length = 8, fallback index = 8 - 6 = 2 (value: 3) -> 10 - 3 = 7
      assert.equal(fiveDayDelta(densePts), 7);
    });
  });
});
