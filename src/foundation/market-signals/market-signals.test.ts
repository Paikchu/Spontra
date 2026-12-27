import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DailyPriceBar } from "../financials/market-daily-contract.ts";
import { parseAlphaVantageEarningsCsv } from "./earnings-calendar.ts";
import { computeTechnicalIndicators, detectTechnicalSwingSignals } from "./technicals.ts";

function buildBars(closes: number[]): DailyPriceBar[] {
  return closes.map((c, idx) => {
    const day = String((idx % 28) + 1).padStart(2, "0");
    const month = String(Math.floor(idx / 28) + 1).padStart(2, "0");
    return {
      time: `2026-${month}-${day}`,
      open: c - 0.5,
      high: c + 1.5,
      low: c - 1.5,
      close: c,
    };
  });
}

describe("market-signals earnings calendar & technical indicators", () => {
  it("parses Alpha Vantage EARNINGS_CALENDAR CSV including quoted fields and optional EPS", () => {
    const csv = [
      "symbol,name,reportDate,fiscalDateEnding,estimate,currency",
      'EXMPLA,"Example, Corp.",2026-12-30,2026-12-31,1.42,USD',
      "EXMPLB,Second Corp,2027-01-05,2026-12-31,,USD",
      "BADROW,Missing Date,,2026-12-31,0.5,USD",
    ].join("\n");
    const parsed = parseAlphaVantageEarningsCsv(csv, "2026-12-27T00:00:00Z");
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0]?.ticker, "EXMPLA");
    assert.equal(parsed[0]?.reportDate, "2026-12-30");
    assert.equal(parsed[0]?.estimateEps, 1.42);
    assert.equal(parsed[1]?.estimateEps, null);
  });

  it("computes MA20, MA50, RSI14, ATR14, and detects swing breakout / RSI / ATR signals", () => {
    const flatAndDrop = Array.from({ length: 55 }, (_, i) => (i < 40 ? 100 : 100 - (i - 39) * 1.2));
    const bars = buildBars(flatAndDrop);
    const curr = computeTechnicalIndicators(bars);
    assert.ok(curr);
    assert.ok(curr.ma20 != null && curr.ma50 != null);
    assert.ok(curr.rsi14 != null && curr.rsi14 < 30);
    assert.ok(curr.atr14 != null && curr.atr14 > 0);

    const signals = detectTechnicalSwingSignals(
      "EXMPLA",
      { ...curr, rsi14: 35, livePrice: 95 },
      { ...curr, rsi14: 26, livePrice: 80 },
    );
    assert.ok(signals.some((s) => s.kind === "rsi_oversold"));
    assert.ok(signals.some((s) => s.kind === "breakdown_20d"));

    const spikeSignals = detectTechnicalSwingSignals(
      "EXMPLA",
      { ...curr, livePrice: 100, changePct: 0, moveAtrMultiple: 0.4 },
      { ...curr, livePrice: 112, prevClose: 100, changePct: 12, atr14: 4, moveAtrMultiple: 3 },
    );
    assert.ok(spikeSignals.some((s) => s.kind === "atr_spike" && s.direction === "bullish"));
  });
});
