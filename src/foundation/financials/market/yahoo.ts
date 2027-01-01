import type { DailyHistoryRange, DailyPriceBar, LiveMarketDaily, MarketSessionState } from "../market-daily-contract.ts";

const YAHOO_CHART_ENDPOINT = "https://query1.finance.yahoo.com/v8/finance/chart";
export const YAHOO_NEWS_ENDPOINT = "https://feeds.finance.yahoo.com/rss/2.0/headline";
export const YAHOO_HEADERS = { accept: "application/json", "user-agent": "Mozilla/5.0 (compatible; Spontra/1.0)" } as const;

export function yahooSymbol(ticker: string): string {
  return ticker.replaceAll(".", "-");
}

export type ChartClose = { date: string; close: number };
export type YahooChart = { closedAt?:string; symbol: string | null; currency: string | null; instrumentType: string | null; timeZone: string; points: ChartClose[]; url: string };

const record = (v: unknown): Record<string, unknown> => v && typeof v === "object" ? v as Record<string, unknown> : {};
const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const text = (v: unknown): string | null => typeof v === "string" ? v : null;

function chartDateFormatter(meta: Record<string, unknown>): Intl.DateTimeFormat {
  const options = { year: "numeric", month: "2-digit", day: "2-digit" } as const;
  try {
    return new Intl.DateTimeFormat("en-CA", { ...options, timeZone: text(meta.exchangeTimezoneName) ?? "America/New_York" });
  } catch {
    return new Intl.DateTimeFormat("en-CA", { ...options, timeZone: "UTC" });
  }
}

// Daily bars can encode a quoted decimal as a single-precision float. Only
// remove the representation error when the rounded value round-trips exactly.
function quotedPrice(value: number, hint: unknown): number {
  if (typeof hint !== "number" || !Number.isInteger(hint) || hint < 0 || hint > 12) return value;
  const decimal = Number(value.toFixed(hint));
  return Math.fround(decimal) === value ? decimal : value;
}

export function yahooChartUrl(symbol: string, params: Record<string, string>): URL {
  const url = new URL(`${YAHOO_CHART_ENDPOINT}/${encodeURIComponent(symbol)}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url;
}

async function chartResult(url: URL, fetcher: typeof fetch, timeout = 8000) {
  try {
    const response = await fetcher(url.href, { headers: YAHOO_HEADERS, signal: AbortSignal.timeout(timeout) });
    if (!response.ok) return null;
    const chart = record(record(await response.json()).chart);
    return Array.isArray(chart.result) ? record(chart.result[0]) : null;
  } catch { return null; }
}

export async function readYahooChart(url: URL, fetcher: typeof fetch, now: Date): Promise<YahooChart | null> {
  const result = await chartResult(url, fetcher);
  if (!result) return null;
  const meta = record(result.meta);
  const times = Array.isArray(result.timestamp) ? result.timestamp : [];
  const values = record((record(result.indicators).quote as unknown[] | undefined)?.[0]).close;
  if (!Array.isArray(values)) return null;
  const formatter = chartDateFormatter(meta);
  const today = formatter.format(now);
  const regularEnd = record(record(meta.currentTradingPeriod).regular).end;
  const currentDailySessionClosed = url.searchParams.get("interval") === "1d" && positive(regularEnd)
    && regularEnd * 1000 <= now.getTime() && formatter.format(new Date(regularEnd * 1000)) === today;
  const seen = new Set<string>();
  const points = times.flatMap((t, i) => positive(t) && t * 1000 <= now.getTime() && positive(values[i]) ? [{ date: formatter.format(new Date(t * 1000)), close: quotedPrice(values[i] as number, meta.priceHint) }] : [])
    .filter(p => { if (p.date > today || (p.date === today && !currentDailySessionClosed) || seen.has(p.date)) return false; seen.add(p.date); return true; }).sort((a, b) => a.date.localeCompare(b.date));
  return { symbol: text(meta.symbol), currency: text(meta.currency), instrumentType: text(meta.instrumentType), timeZone: formatter.resolvedOptions().timeZone, points, url: url.href,
    ...(currentDailySessionClosed && points.at(-1)?.date===today ? {closedAt:new Date(regularEnd*1000).toISOString()} : {}),
  };
}

function sessionStateOf(meta: Record<string, unknown>, nowSec: number): MarketSessionState {
  const periods = record(meta.currentTradingPeriod);
  const inWindow = (window: unknown) => {
    const r = record(window);
    return positive(r.start) && positive(r.end) && nowSec >= r.start && nowSec < r.end;
  };
  if (inWindow(periods.regular)) return "regular";
  if (inWindow(periods.pre)) return "pre";
  if (inWindow(periods.post)) return "post";
  return "closed";
}

// A threshold alert needs the timestamp of the trade. Never substitute a daily
// bar or the date of the polling request for a missing or delayed quote.
export async function readYahooRegularQuote(ticker: string, now: Date, fetcher: typeof fetch = fetch) {
  const symbol = yahooSymbol(ticker);
  const url = yahooChartUrl(symbol, { range: "1d", interval: "1d", includePrePost: "false" });
  const meta = record((await chartResult(url, fetcher))?.meta);
  const { regularMarketPrice: price, regularMarketTime: time } = meta;
  if (meta.symbol !== symbol || meta.currency !== "USD" || !positive(price) || !positive(time)) return null;
  const age = now.getTime() - time * 1000;
  const regular = sessionStateOf(meta, now.getTime() / 1000) === "regular";
  if (age < 0 || age > (regular ? 30 * 60_000 : 4 * 86_400_000)) return null;
  return {
    price: quotedPrice(price, meta.priceHint), asOf: new Date(time * 1000).toISOString(),
    url: `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}/`,
  };
}

function shareVolume(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

// The latest daily range can lag trades already printed during the regular
// session. Accept only a full run of matching hourly bars, excluding the
// closing marker and extended hours. A missing cross-check leaves the day intact.
async function closedSessionRange(symbol: string, meta: Record<string, unknown>, fetcher: typeof fetch) {
  const { start, end } = record(record(meta.currentTradingPeriod).regular);
  if (!positive(start) || !positive(end) || end <= start || !text(meta.currency) ||
      !positive(meta.regularMarketTime) || meta.regularMarketTime < end) return null;
  const url = yahooChartUrl(symbol, { range: "1d", interval: "60m", includePrePost: "false" });
  const hourly = await chartResult(url, fetcher, 1800);
  if (!hourly || !Array.isArray(hourly.timestamp)) return null;
  const info = record(hourly.meta), session = record(record(info.currentTradingPeriod).regular);
  if (info.symbol !== symbol || info.currency !== meta.currency || session.start !== start || session.end !== end ||
      info.regularMarketPrice !== meta.regularMarketPrice) return null;
  const quote = record((record(hourly.indicators).quote as unknown[] | undefined)?.[0]);
  const { open, high, low, close, volume } = quote;
  if (!Array.isArray(open) || !Array.isArray(high) || !Array.isArray(low) || !Array.isArray(close) || !Array.isArray(volume)) return null;
  let minimum = Infinity, maximum = -Infinity, expected = start;
  for (const [i, time] of hourly.timestamp.entries()) {
    if (!positive(time) || time < start || time >= end) continue;
    if (time !== expected || !positive(volume[i]) || !positive(open[i]) || !positive(close[i]) ||
        !positive(low[i]) || !positive(high[i]) || low[i] > Math.min(open[i], close[i]) || high[i] < Math.max(open[i], close[i])) return null;
    minimum = Math.min(minimum, low[i]);
    maximum = Math.max(maximum, high[i]);
    expected += 3600;
  }
  return expected >= end ? { low: quotedPrice(minimum, meta.priceHint), high: quotedPrice(maximum, meta.priceHint) } : null;
}

// The extra year warms up the 200-session average before the visible 52-week chart.
export async function readYahooDailyBars(
  ticker: string,
  fetcher: typeof fetch = fetch,
  now = new Date(),
  range: DailyHistoryRange = "6mo",
): Promise<LiveMarketDaily | null> {
  const symbol = yahooSymbol(ticker.trim().toUpperCase());
  const url = yahooChartUrl(symbol, { range, interval: "1d", includePrePost: "false" });
  const result = await chartResult(url, fetcher);
  if (!result) return null;
  const meta = record(result.meta);
  const returnedSymbol = text(meta.symbol);
  if (returnedSymbol && yahooSymbol(returnedSymbol.toUpperCase()) !== symbol) return null;
  const times = Array.isArray(result.timestamp) ? result.timestamp : [];
  const quote = record((record(result.indicators).quote as unknown[] | undefined)?.[0]);
  const opens = Array.isArray(quote.open) ? quote.open : [];
  const highs = Array.isArray(quote.high) ? quote.high : [];
  const lows = Array.isArray(quote.low) ? quote.low : [];
  const closes = Array.isArray(quote.close) ? quote.close : [];
  const volumes = Array.isArray(quote.volume) ? quote.volume : [];

  const formatter = chartDateFormatter(meta);

  const nowSec = Math.floor(now.getTime() / 1000);
  const regularEnd = record(record(meta.currentTradingPeriod).regular).end;
  const today = formatter.format(now);
  // After the close the provider may already be describing the next session.
  const partial = (date: string) => date === today
    && (!positive(regularEnd) || (regularEnd > nowSec && formatter.format(new Date(regularEnd * 1000)) === date));
  const regPrice = positive(meta.regularMarketPrice) ? quotedPrice(meta.regularMarketPrice, meta.priceHint) : null;
  const liveDate = positive(meta.regularMarketTime) && meta.regularMarketTime <= nowSec
    ? formatter.format(new Date(meta.regularMarketTime * 1000)) : null;
  const byDate = new Map<string, DailyPriceBar>();
  let liveIndex = -1;
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    if (!positive(t) || t * 1000 > now.getTime() || !positive(closes[i])) continue;
    const c = quotedPrice(closes[i], meta.priceHint);
    const o = positive(opens[i]) ? quotedPrice(opens[i], meta.priceHint) : c;
    const h = positive(highs[i]) ? quotedPrice(highs[i], meta.priceHint) : Math.max(o, c);
    const l = positive(lows[i]) ? quotedPrice(lows[i], meta.priceHint) : Math.min(o, c);
    const date = formatter.format(new Date(t * 1000));
    if (date === liveDate) liveIndex = i;
    byDate.set(date, {
      time: date,
      open: o,
      high: Math.max(h, o, c),
      low: Math.min(l, o, c),
      close: c,
      volume: shareVolume(volumes[i]) ?? byDate.get(date)?.volume ?? null,
    });
  }

  // A delayed regular quote can still name yesterday while the daily history
  // already contains its completed bar. Do not rewrite that historical close,
  // range or volume with potentially incomplete intraday metadata.
  if (regPrice != null && liveDate && (liveDate === today || !byDate.has(liveDate))) {
    const existing = byDate.get(liveDate);
    const dayOpen = existing?.open ?? (positive(meta.regularMarketOpen) ? meta.regularMarketOpen : regPrice);
    // The quote summary rounds some sub-cent extremes. A completed daily bar
    // should not change when today's session becomes yesterday's history.
    const live = partial(liveDate);
    const high = (live || !positive(highs[liveIndex])) && positive(meta.regularMarketDayHigh) ? meta.regularMarketDayHigh : regPrice;
    const low = (live || !positive(lows[liveIndex])) && positive(meta.regularMarketDayLow) ? meta.regularMarketDayLow : regPrice;
    const session = existing && !live && liveDate === today ? await closedSessionRange(symbol, meta, fetcher) : null;
    const dayHigh = Math.max(existing?.high ?? regPrice, session?.high ?? regPrice, high, dayOpen, regPrice);
    const dayLow = Math.min(existing?.low ?? regPrice, session?.low ?? regPrice, low, dayOpen, regPrice);
    byDate.set(liveDate, {
      time: liveDate, open: dayOpen, high: dayHigh, low: dayLow, close: regPrice,
      volume: existing?.volume ?? shareVolume(meta.regularMarketVolume),
    });
  }

  const bars = [...byDate.values()].sort((a, b) => a.time.localeCompare(b.time));
  if (!bars.length) return null;
  const last = bars.at(-1)!;
  const prev = bars.length >= 2 ? bars.at(-2)!.close : (positive(meta.chartPreviousClose) ? meta.chartPreviousClose : null);
  const raw52Low = positive(meta.fiftyTwoWeekLow) ? meta.fiftyTwoWeekLow : null;
  const raw52High = positive(meta.fiftyTwoWeekHigh) ? meta.fiftyTwoWeekHigh : null;
  const has52Week = raw52Low != null && raw52High != null && raw52High > raw52Low;
  const marketState = sessionStateOf(meta, nowSec);
  const lastBarIsPartial = partial(last.time);

  return {
    schemaVersion: "market-daily.v1",
    ticker: ticker.trim().toUpperCase(),
    currency: text(meta.currency),
    livePrice: last.close,
    liveDate: last.time,
    previousClose: prev,
    fiftyTwoWeekLow: has52Week ? raw52Low : null,
    fiftyTwoWeekHigh: has52Week ? raw52High : null,
    marketState,
    lastBarIsPartial,
    bars,
  };
}
