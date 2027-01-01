import assert from "node:assert/strict";
import test from "node:test";
import { readYahooChart, readYahooDailyBars, yahooChartUrl } from "./yahoo.ts";

const stamp = (date: string) => Date.parse(date) / 1000;
const start = stamp("2025-02-05T14:30:00Z");
const end = stamp("2025-02-05T21:00:00Z");
const at = (sec: number) => new Date(sec * 1000);
function market(meta: Record<string, unknown> = {}, volume: unknown[] = [42, 88, 999, 999]) {
  return Response.json({
    chart: { result: [{
      meta: {
        symbol: "EXAMPLE", exchangeTimezoneName: "America/New_York", currency: "USD",
        currentTradingPeriod: { regular: { start, end } },
        regularMarketTime: start + 300, regularMarketPrice: 14,
        ...meta,
      },
      timestamp: [start - 86400, start, start + 172800, start - 172800],
      indicators: { quote: [{ open: [9, 11], high: [12, 13], low: [8, 10], close: [10, 12, 999, null], volume }] },
    }] },
  });
}

test("the quoted decimal survives the chart and market-cap calculation without rounding real sub-cent trades", async () => {
  const fetcher = (priceHint: unknown): typeof fetch => async () => {
    const body = await market({ priceHint, regularMarketTime: null }).json() as {
      chart: { result: [{ indicators: { quote: [{close: number[]}] } }] }
    };
    body.chart.result[0].indicators.quote[0].close = [0.01234, Math.fround(123.45)];
    return Response.json(body);
  };
  const url = yahooChartUrl("EXAMPLE", { interval: "1d" });
  const series = await readYahooChart(url, fetcher(2), at(end + 90));
  const daily = await readYahooDailyBars("EXAMPLE", fetcher(2), at(end + 90));
  assert.deepEqual(series!.points.map(p => p.close), [0.01234, 123.45]);
  assert.deepEqual(daily!.bars.map(p => p.close), [0.01234, 123.45]);
  assert.equal(series!.points.at(-1)!.close * 10_000, 1_234_500);
  assert.equal((await readYahooChart(url, fetcher(undefined), at(end + 90)))!.points.at(-1)!.close, Math.fround(123.45));
});

test("the closing chart returns the same valid timezone it used to group bars", async () => {
  const fetcher: typeof fetch = async () => market({ exchangeTimezoneName: "invalid-zone" });
  const now = at(end + 90);
  const chart = await readYahooChart(yahooChartUrl("EXAMPLE", { interval: "1d" }), fetcher, now);
  assert.equal(chart?.timeZone, "UTC");
  // The valuation and expectations readers construct a second formatter from this field.
  assert.equal(new Intl.DateTimeFormat("en-CA", { timeZone: chart?.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now), chart?.points.at(-1)?.date);
});

test("daily chart retains the six-month default and supports a two-year warm-up without losing the last volume", async () => {
  const ranges: string[] = [];
  const fetcher: typeof fetch = async input => {
    const url = new URL(String(input));
    ranges.push(url.searchParams.get("range")!);
    assert.equal(url.searchParams.get("interval"), "1d");
    return market();
  };
  const regular = await readYahooDailyBars("example", fetcher, at(start + 360));
  const closed = await readYahooDailyBars("EXAMPLE", fetcher, at(end), "2y");
  assert.deepEqual(ranges, ["6mo", "2y"]);
  assert.equal(regular?.marketState, "regular");
  assert.equal(regular?.lastBarIsPartial, true);
  assert.equal(closed?.lastBarIsPartial, false);
  assert.equal(closed?.schemaVersion, "market-daily.v1");
  assert.equal(closed?.previousClose, 10);
  assert.deepEqual(closed?.bars, [
    { time: "2025-02-04", open: 9, high: 12, low: 8, close: 10, volume: 42 },
    { time: "2025-02-05", open: 11, high: 14, low: 10, close: 14, volume: 88 },
  ]);
});

test("volume distinguishes zero from absent/bad values and can fall back to same-day metadata", async () => {
  const read = (volume: unknown[], meta = {}) =>
    readYahooDailyBars("EXAMPLE", async () => market(meta, volume), at(end));
  assert.deepEqual((await read([0, -2]))?.bars.map(b => b.volume), [0, null]);
  assert.deepEqual((await read([null, "5"], { regularMarketVolume: 132 }))?.bars.map(b => b.volume), [null, 132]);
  const synthetic = await read([], { regularMarketTime: start + 86400 });
  assert.equal(synthetic?.livePrice, 12);
  assert.equal(synthetic?.bars[1]?.volume, null);
});

test("do not discard yesterday's close during today's open session or label another symbol's history", async () => {
  const yesterday = await readYahooDailyBars("EXAMPLE", async () => market({
    currentTradingPeriod: { regular: { start: start + 86400, end: end + 86400 } },
    regularMarketTime: start - 86400, regularMarketPrice: 10,
  }), at(start + 86400 + 120));
  assert.equal(yesterday?.marketState, "regular");
  assert.equal(yesterday?.lastBarIsPartial, false);
  assert.equal(yesterday?.livePrice, 12);
  const nextSession = await readYahooDailyBars("EXAMPLE", async () => market({
    currentTradingPeriod: { regular: { start: start + 86400, end: end + 86400 } },
  }), at(end + 600));
  assert.equal(nextSession?.lastBarIsPartial, false);
  assert.equal(await readYahooDailyBars("WRONG", async () => market(), at(end)), null);
});

test("a stale regular quote cannot rewrite an already recorded historical daily close", async () => {
  const nextStart = start + 86400, nextEnd = end + 86400;
  const meta = {
    currentTradingPeriod: { regular: { start: nextStart, end: nextEnd } },
    regularMarketTime: end - 300, regularMarketPrice: 11,
    regularMarketDayHigh: 16, regularMarketDayLow: 7, regularMarketVolume: 500,
  };
  for (const range of ["6mo", "2y"] as const) {
    const fetcher: typeof fetch = async () => market(meta);
    const now = at(nextStart + 120);
    const chart = await readYahooChart(yahooChartUrl("EXAMPLE", { range, interval: "1d" }), fetcher, now);
    const daily = await readYahooDailyBars("EXAMPLE", fetcher, now, range);
    assert.equal(daily?.lastBarIsPartial, false);
    assert.equal(daily?.livePrice, chart?.points.at(-1)?.close);
    assert.deepEqual(daily?.bars.at(-1), { time: "2025-02-05", open: 11, high: 13, low: 10, close: 12, volume: 88 });
  }
});

test("closed OHLC uses the precise trading bar, retaining quotes only for live or missing extremes", async () => {
  const load = (complete: boolean) => async () => {
    const body = await market({ regularMarketPrice: 12, regularMarketDayHigh: 13.127, regularMarketDayLow: 10.012, priceHint: 2 }).json() as {
      chart: { result: [{ indicators: { quote: [{ high: Array<number | null>; low: Array<number | null> }] } }] }
    };
    const data = body.chart.result[0].indicators.quote[0];
    data.high[1] = complete ? 13.1265 : null;
    data.low[1] = complete ? 10.0125 : null;
    return Response.json(body);
  };
  const range = async (complete: boolean, time: number) => {
    const bar = (await readYahooDailyBars("EXAMPLE", load(complete), at(time)))!.bars.at(-1)!;
    return [bar.high, bar.low];
  };
  assert.deepEqual(await range(true, end), [13.1265, 10.0125]);
  assert.deepEqual(await range(true, start + 360), [13.127, 10.012]);
  assert.deepEqual(await range(false, end), [13.127, 10.012]);
});

test("after the close a complete regular session can widen the latest range without changing the close or volume", async () => {
  const meta = { symbol: "EXAMPLE", currency: "USD", priceHint: 2, regularMarketTime: end, regularMarketPrice: 12,
    currentTradingPeriod: { regular: { start, end } } };
  const hours = Array.from({ length: 7 }, (_, i) => start + 3600 * i);
  const read = async (variant = "") => {
    const fetcher: typeof fetch = async input => {
      const url = new URL(String(input));
      if (url.searchParams.get("interval") === "1d") return market(variant === "late" ? { ...meta, regularMarketTime: end + 1 } : meta);
      assert.equal(url.searchParams.get("interval"), "60m");
      assert.equal(url.searchParams.get("includePrePost"), "false");
      if (variant === "offline") throw new Error("upstream busy");
      const timestamp = [start - 3600, ...hours, end, end + 600];
      if (variant === "gap") timestamp.splice(3, 1);
      const high = timestamp.map(t => t < start || t >= end ? 500 : t === start + 3600 ? Math.fround(13.25) : 12.5);
      const low = timestamp.map(t => t < start || t >= end ? 1 : t === start + 7200 ? Math.fround(9.98) : 10.5);
      const quote = { high, low, close: timestamp.map(() => 12), open: timestamp.map(() => 11), volume: timestamp.map(() => 4) };
      if (variant === "empty") quote.volume[2] = 0;
      if (variant === "invalid") high[3] = 7;
      if (variant === "narrow") { high.fill(12.5); low.fill(10.5); }
      return Response.json({ chart: { result: [{
        meta: { ...meta, ...(variant === "issuer" && { symbol: "OTHER" }), ...(variant === "currency" && { currency: "EUR" }),
          ...(variant === "period" && { currentTradingPeriod: { regular: { start, end: end - 3600 } } }) },
        timestamp, indicators: { quote: [quote] },
      }] } });
    };
    return (await readYahooDailyBars("EXAMPLE", fetcher, at(end + 60)))?.bars.at(-1);
  };
  const bar = { time: "2025-02-05", open: 11, high: 13, low: 10, close: 12, volume: 88 };
  assert.deepEqual(await read(), { ...bar, high: 13.25, low: 9.98 });
  assert.deepEqual(await read("late"), { ...bar, high: 13.25, low: 9.98 });
  for (const variant of ["issuer", "currency", "period", "empty", "gap", "invalid", "offline", "narrow"]) {
    assert.deepEqual(await read(variant), bar, variant);
  }
});
