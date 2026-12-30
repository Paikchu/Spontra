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
    const spike = spikeSignals.find((s) => s.kind === "atr_spike");
    assert.equal(spike?.titleZh, "EXMPLA 单日波动达 3× ATR（+12%）");
    assert.equal(spike.summaryZh, "现价 $112，ATR14 $4。");
  });

  it("reports both MA and RSI thresholds without inferring market direction", () => {
    const flat = computeTechnicalIndicators(buildBars(Array(55).fill(100)));
    assert.ok(flat);
    for (const [ma20, rsi14, cross, threshold] of [
      [101, 30, "上穿", "≤ 30"],
      [99, 72, "跌破", "≥ 72"],
    ] as const) {
      const signals = detectTechnicalSwingSignals("EXMPLA", flat, { ...flat, ma20, rsi14 });
      assert.deepEqual(signals.map(s => s.summaryZh), [
        `现价 $100，20 日均线（$${ma20}）${cross} 50 日均线（$100）。`,
        `现价 $100，RSI14 ${rsi14}（${threshold}）。`,
      ]);
      assert.ok(signals.every(s => !("direction" in s)));
    }
  });
});
