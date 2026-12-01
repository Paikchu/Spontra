import type { ReferenceQuote } from "./contract.ts";
import { readYahooChart, yahooChartUrl, yahooSymbol, type ChartClose } from "../../../foundation/financials/market/yahoo.ts";

/**
 * The market inputs a run freezes once:
 * the last completed daily close as the reference price, the ten-year government yield as the risk-free rate, and the
 * company's beta regressed from its own weekly returns against the market index. Read through the shared Yahoo chart client
 * (market/yahoo.ts), as the filing reports are; never in a read route, and never treated as a live price.
 */
const DAY = 86_400_000;
/** A close older than this cannot stand in for the current price. */
export const QUOTE_MAX_AGE_DAYS = 7;
/** The index each currency's beta is measured against, and the proxy for its ten-year government yield (quoted in percent) when Yahoo carries one. */
const MARKETS: Record<string, { index: string; yield: string | null; yieldLabel: string | null }> = {
  USD: { index: "^GSPC", yield: "^TNX", yieldLabel: "CBOE 10-Year Treasury Note Yield" },
  EUR: { index: "^STOXX50E", yield: null, yieldLabel: null },
  GBP: { index: "^FTSE", yield: null, yieldLabel: null },
  JPY: { index: "^N225", yield: null, yieldLabel: null },
  CAD: { index: "^GSPTSE", yield: null, yieldLabel: null },
  AUD: { index: "^AXJO", yield: null, yieldLabel: null },
  CHF: { index: "^SSMI", yield: null, yieldLabel: null },
  HKD: { index: "^HSI", yield: null, yieldLabel: null },
};

const chart = (symbol: string, range: string, interval: "1d" | "1wk", fetcher: typeof fetch, now: Date) => readYahooChart(yahooChartUrl(symbol, { range, interval }), fetcher, now);

/** The latest completed daily close; `usable` says whether the spec lets it enter a comparison. */
export async function fetchReferenceQuote(ticker: string, currency: string, fetcher: typeof fetch = fetch, now = new Date()): Promise<ReferenceQuote | null> {
  const symbol = yahooSymbol(ticker);
  const read = await chart(symbol, "1mo", "1d", fetcher, now);
  const latest = read?.points.at(-1);
  if (!read || !latest) return null;
  const limitations: string[] = [];
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: read.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  if (read.symbol !== symbol) limitations.push("The chart answered for another symbol.");
  if (read.currency !== currency) limitations.push(`The quote is in ${read.currency ?? "an unknown currency"}; the statements are in ${currency}.`);
  if ((Date.parse(today) - Date.parse(latest.date)) / DAY > QUOTE_MAX_AGE_DAYS) limitations.push(`The last close is more than ${QUOTE_MAX_AGE_DAYS} days old.`);
  return { price: latest.close, currency: read.currency ?? currency, priceDate: latest.date, source: "Yahoo Finance", sourceUrl: read.url, fetchedAt: now.toISOString(), usable: limitations.length === 0, limitations };
}

export type RiskFreeRate = { value: number; date: string; label: string; sourceUrl: string };
/** The ten-year government yield for the valuation currency as a decimal, or null where no proxy is known. */
export async function fetchRiskFreeRate(currency: string, fetcher: typeof fetch = fetch, now = new Date()): Promise<RiskFreeRate | null> {
  const market = MARKETS[currency];
  if (!market?.yield || !market.yieldLabel) return null;
  const read = await chart(market.yield, "1mo", "1d", fetcher, now);
  const latest = read?.points.at(-1);
  if (!read || !latest || !(latest.close > 0) || latest.close > 30) return null;
  return { value: latest.close / 100, date: latest.date, label: market.yieldLabel, sourceUrl: read.url };
}

/** Two years of weekly closes for the company's own trailing-multiple history; null when the chart does not answer. */
export async function fetchWeeklyCloses(ticker: string, fetcher: typeof fetch = fetch, now = new Date()): Promise<ChartClose[] | null> {
  const read = await chart(yahooSymbol(ticker), "2y", "1wk", fetcher, now);
  return read?.points.length ? read.points : null;
}

/** The ranking peers' last closes, each a reference quote in the valuation currency or null; read in parallel, never in a read route. */
export async function fetchPeerQuotes(tickers: string[], currency: string, fetcher: typeof fetch = fetch, now = new Date()): Promise<Record<string, ReferenceQuote | null>> {
  const quotes = await Promise.all(tickers.map(t => fetchReferenceQuote(t, currency, fetcher, now).catch(() => null)));
  return Object.fromEntries(tickers.map((t, i) => [t, quotes[i] ?? null]));
}

export type BetaEstimate = { beta: number; rawBeta?: number; blumeBeta?: number; observations: number; from: string; to: string; index: string; sourceUrl: string };
/** Blume mean-reversion adjustment toward the market beta of 1.0: 0.67 * raw + 0.33 * 1.0. */
export const blumeAdjustBeta = (rawBeta: number): number => 0.67 * rawBeta + 0.33;
/** Beta from two years of weekly log returns against the market index; null with fewer than a year of overlapping weeks. */
export async function fetchBeta(ticker: string, currency: string, fetcher: typeof fetch = fetch, now = new Date()): Promise<BetaEstimate | null> {
  const market = MARKETS[currency];
  if (!market) return null;
  const [stock, index] = await Promise.all([chart(yahooSymbol(ticker), "2y", "1wk", fetcher, now), chart(market.index, "2y", "1wk", fetcher, now)]);
  if (!stock || !index) return null;
  const byWeek = (points: ChartClose[]) => new Map(points.map(p => [p.date, p.close]));
  const s = byWeek(stock.points), m = byWeek(index.points);
  const dates = [...s.keys()].filter(d => m.has(d)).sort();
  const rs: number[] = [], rm: number[] = [];
  for (let i = 1; i < dates.length; i++) { rs.push(Math.log(s.get(dates[i]!)! / s.get(dates[i - 1]!)!)); rm.push(Math.log(m.get(dates[i]!)! / m.get(dates[i - 1]!)!)); }
  if (rs.length < 52) return null;
  const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;
  const ms = mean(rs), mm = mean(rm);
  let cov = 0, variance = 0;
  for (let i = 0; i < rs.length; i++) { cov += (rs[i]! - ms) * (rm[i]! - mm); variance += (rm[i]! - mm) ** 2; }
  if (variance <= 0) return null;
  const rawBeta = cov / variance;
  if (!Number.isFinite(rawBeta)) return null;
  const blumeBeta = blumeAdjustBeta(rawBeta);
  return { beta: rawBeta, rawBeta, blumeBeta, observations: rs.length, from: dates[0]!, to: dates[dates.length - 1]!, index: market.index, sourceUrl: stock.url };
}

export type EquityRiskPremiumEstimate = {
  value: number;
  date: string;
  label: string;
  sourceUrl: string;
  excerpt: string;
};

const DAMODARAN_HOME_URL = "https://pages.stern.nyu.edu/~adamodar/New_Home_Page/home.htm";
const DAMODARAN_COUNTRY_URL = "https://pages.stern.nyu.edu/~adamodar/New_Home_Page/datafile/ctryprem.html";
const DAMODARAN_COUNTRIES: Record<string, string> = {
  USD: "United States",
  EUR: "Germany",
  GBP: "United Kingdom",
  JPY: "Japan",
  CAD: "Canada",
  AUD: "Australia",
  CHF: "Switzerland",
  HKD: "Hong Kong",
};
const MONTHS: Record<string, string> = {
  january: "01", february: "02", march: "03", april: "04", may: "05", june: "06",
  july: "07", august: "08", september: "09", october: "10", november: "11", december: "12",
};

function parseLongUsDate(text: string): string | null {
  const match = text.match(/([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})/);
  if (!match) return null;
  const month = MONTHS[match[1]!.toLowerCase()];
  if (!month) return null;
  return `${match[3]!}-${month}-${match[2]!.padStart(2, "0")}`;
}

function stripTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchHtml(url: string, fetcher: typeof fetch): Promise<string | null> {
  const signal = typeof AbortSignal !== "undefined" && "timeout" in AbortSignal ? AbortSignal.timeout(8_000) : undefined;
  const response = await fetcher(url, { signal, headers: { accept: "text/html,application/xhtml+xml" } });
  if (!response.ok) return null;
  return await response.text();
}

async function readDamodaranHomeErp(fetcher: typeof fetch, now: Date): Promise<EquityRiskPremiumEstimate | null> {
  const html = await fetchHtml(DAMODARAN_HOME_URL, fetcher);
  if (!html) return null;
  const text = stripTags(html);
  const match = text.match(/Implied ERP on ([A-Za-z]+\s+\d{1,2},\s*\d{4})\s*=\s*(\d+(?:\.\d+)?)\s*%/i);
  if (!match) return null;
  const pct = Number(match[2]);
  const value = Math.round(pct * 100) / 10_000;
  if (!Number.isFinite(value) || value < 0.02 || value > 0.12) return null;
  const date = parseLongUsDate(match[1]!) ?? now.toISOString().slice(0, 10);
  const start = text.indexOf("Implied ERP on", Math.max(0, (match.index ?? 0) - 20));
  const rawSlice = text.slice(start >= 0 ? start : (match.index ?? 0), Math.min(text.length, (match.index ?? 0) + 340));
  const lastSpace = rawSlice.lastIndexOf(" ");
  const excerpt = (rawSlice.length >= 300 && lastSpace > 150 ? rawSlice.slice(0, lastSpace) : rawSlice).trim();
  return { value, date, label: "Damodaran Implied US Equity Risk Premium (NYU Stern)", sourceUrl: DAMODARAN_HOME_URL, excerpt };
}

async function readDamodaranCountryErp(currency: string, fetcher: typeof fetch, now: Date): Promise<EquityRiskPremiumEstimate | null> {
  const country = DAMODARAN_COUNTRIES[currency];
  if (!country) return null;
  const html = await fetchHtml(DAMODARAN_COUNTRY_URL, fetcher);
  if (!html) return null;
  const fullText = stripTags(html);
  const updatedMatch = fullText.match(/Last updated:\s*([A-Za-z]+\s+\d{1,2},\s*\d{4})/i);
  const date = (updatedMatch ? parseLongUsDate(updatedMatch[1]!) : null) ?? now.toISOString().slice(0, 10);
  for (const rowMatch of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...rowMatch[1]!.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)]
      .map(cell => stripTags(cell[1]!))
      .filter(Boolean);
    if (cells.length < 5) continue;
    if (cells[0]!.toLowerCase() !== country.toLowerCase()) continue;
    const erpMatch = cells[4]!.match(/(\d+(?:\.\d+)?)\s*%/);
    if (!erpMatch) continue;
    const value = Math.round(Number(erpMatch[1]) * 100) / 10_000;
    if (!Number.isFinite(value) || value < 0.02 || value > 0.2) continue;
    const excerpt = `Damodaran Country Default Spreads and Risk Premiums (Last updated: ${updatedMatch?.[1] ?? date}). ${country}: Moody's rating ${cells[1] ?? "n/a"}, Adj. Default Spread ${cells[2] ?? "n/a"}, Country Risk Premium ${cells[3] ?? "n/a"}, Equity Risk Premium ${cells[4]!}.`;
    return { value, date, label: `Damodaran Country Equity Risk Premium — ${country} (NYU Stern)`, sourceUrl: DAMODARAN_COUNTRY_URL, excerpt };
  }
  return null;
}

/** Authoritative equity risk premium benchmark from Damodaran (NYU Stern); null if unavailable or unparseable. */
export async function fetchEquityRiskPremium(currency: string, fetcher: typeof fetch = fetch, now = new Date()): Promise<EquityRiskPremiumEstimate | null> {
  try {
    if (currency === "USD") {
      return (await readDamodaranHomeErp(fetcher, now)) ?? (await readDamodaranCountryErp(currency, fetcher, now));
    }
    return (await readDamodaranCountryErp(currency, fetcher, now)) ?? (await readDamodaranHomeErp(fetcher, now));
  } catch {
    return null;
  }
}
