import { readYahooDailyBars } from "../financials/market/yahoo.ts";
import type { DailyPriceBar } from "../financials/market-daily-contract.ts";
import { canonicalTicker } from "../financials/runtime/policy.ts";

export type TechnicalIndicators = {
  asOfDate: string;
  livePrice: number;
  prevClose: number | null;
  changePct: number | null;
  ma20: number | null;
  ma50: number | null;
  ma200: number | null;
  rsi14: number | null;
  atr14: number | null;
  high20d: number | null;
  low20d: number | null;
  high52w: number | null;
  low52w: number | null;
  moveAtrMultiple: number | null;
};

export type TechnicalSwingSignal = {
  ticker: string;
  signalKey: string;
  kind: "ma_golden_cross" | "ma_death_cross" | "breakout_20d" | "breakdown_20d" | "rsi_oversold" | "rsi_overbought" | "atr_spike";
  severity: "watch" | "high";
  direction: "bullish" | "bearish" | "neutral";
  titleZh: string;
  summaryZh: string;
  asOfDate: string;
  price: number;
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function sma(values: readonly number[], window: number): number | null {
  if (values.length < window) return null;
  let sum = 0;
  for (let i = values.length - window; i < values.length; i++) sum += values[i]!;
  return round2(sum / window);
}

function computeRsi14(closes: readonly number[]): number | null {
  const period = 14;
  if (closes.length < period + 1) return null;
  let gains = 0;
  let losses = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const diff = closes[i]! - closes[i - 1]!;
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  const avgGain = gains / period;
  const avgLoss = losses / period;
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return round2(100 - 100 / (1 + rs));
}

function computeAtr14(bars: readonly DailyPriceBar[]): number | null {
  const period = 14;
  if (bars.length < period + 1) return null;
  let trSum = 0;
  for (let i = bars.length - period; i < bars.length; i++) {
    const cur = bars[i]!;
    const prevClose = bars[i - 1]!.close;
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prevClose),
      Math.abs(cur.low - prevClose),
    );
    trSum += tr;
  }
  return round2(trSum / period);
}

export function computeTechnicalIndicators(
  bars: readonly DailyPriceBar[],
  extras?: {
    livePrice?: number | null;
    previousClose?: number | null;
    fiftyTwoWeekHigh?: number | null;
    fiftyTwoWeekLow?: number | null;
  },
): TechnicalIndicators | null {
  if (!bars.length) return null;
  const last = bars.at(-1)!;
  const closes = bars.map((b) => b.close);
  const livePrice = round2(extras?.livePrice && extras.livePrice > 0 ? extras.livePrice : last.close);
  const prevCloseRaw = extras?.previousClose ?? (bars.length >= 2 ? bars.at(-2)!.close : null);
  const prevClose = prevCloseRaw && prevCloseRaw > 0 ? round2(prevCloseRaw) : null;
  const changePct = prevClose ? round2(((livePrice - prevClose) / prevClose) * 100) : null;

  const prior20 = bars.slice(Math.max(0, bars.length - 21), -1);
  const high20d = prior20.length >= 10 ? round2(Math.max(...prior20.map((b) => b.high))) : null;
  const low20d = prior20.length >= 10 ? round2(Math.min(...prior20.map((b) => b.low))) : null;
  const atr14 = computeAtr14(bars);
  const moveAbs = prevClose ? Math.abs(livePrice - prevClose) : 0;
  const moveAtrMultiple = atr14 && atr14 > 0 ? round2(moveAbs / atr14) : null;

  return {
    asOfDate: last.time,
    livePrice,
    prevClose,
    changePct,
    ma20: sma(closes, 20),
    ma50: sma(closes, 50),
    ma200: sma(closes, 200),
    rsi14: computeRsi14(closes),
    atr14,
    high20d,
    low20d,
    high52w: extras?.fiftyTwoWeekHigh ?? null,
    low52w: extras?.fiftyTwoWeekLow ?? null,
    moveAtrMultiple,
  };
}

export function detectTechnicalSwingSignals(
  ticker: string,
  prev: TechnicalIndicators | null,
  curr: TechnicalIndicators,
): TechnicalSwingSignal[] {
  const out: TechnicalSwingSignal[] = [];
  const price = curr.livePrice;
  const date = curr.asOfDate;

  if (prev?.ma20 != null && prev.ma50 != null && curr.ma20 != null && curr.ma50 != null) {
    if (prev.ma20 <= prev.ma50 && curr.ma20 > curr.ma50) {
      out.push({
        ticker,
        signalKey: `tech:${ticker}:ma_golden_cross:${date}`,
        kind: "ma_golden_cross",
        severity: "high",
        direction: "bullish",
        titleZh: `${ticker} MA20 上穿 MA50（金叉）`,
        summaryZh: `现价 $${price}，20 日均线（$${curr.ma20}）上穿 50 日均线（$${curr.ma50}），中期趋势转强。`,
        asOfDate: date,
        price,
      });
    } else if (prev.ma20 >= prev.ma50 && curr.ma20 < curr.ma50) {
      out.push({
        ticker,
        signalKey: `tech:${ticker}:ma_death_cross:${date}`,
        kind: "ma_death_cross",
        severity: "high",
        direction: "bearish",
        titleZh: `${ticker} MA20 下穿 MA50（死叉）`,
        summaryZh: `现价 $${price}，20 日均线（$${curr.ma20}）跌破 50 日均线（$${curr.ma50}），注意波段下行风险。`,
        asOfDate: date,
        price,
      });
    }
  }

  if (curr.high20d != null && price > curr.high20d && (!prev || prev.livePrice <= curr.high20d)) {
    out.push({
      ticker,
      signalKey: `tech:${ticker}:breakout_20d:${date}`,
      kind: "breakout_20d",
      severity: "watch",
      direction: "bullish",
      titleZh: `${ticker} 突破 20 日高点`,
      summaryZh: `现价 $${price} 突破近 20 日高点 $${curr.high20d}${curr.rsi14 != null ? `，RSI14 为 ${curr.rsi14}` : ""}。`,
      asOfDate: date,
      price,
    });
  } else if (curr.low20d != null && price < curr.low20d && (!prev || prev.livePrice >= curr.low20d)) {
    out.push({
      ticker,
      signalKey: `tech:${ticker}:breakdown_20d:${date}`,
      kind: "breakdown_20d",
      severity: "watch",
      direction: "bearish",
      titleZh: `${ticker} 跌破 20 日低点`,
      summaryZh: `现价 $${price} 跌破近 20 日低点 $${curr.low20d}${curr.rsi14 != null ? `，RSI14 为 ${curr.rsi14}` : ""}。`,
      asOfDate: date,
      price,
    });
  }

  if (curr.rsi14 != null) {
    if (curr.rsi14 <= 30 && (!prev || prev.rsi14 == null || prev.rsi14 > 30)) {
      out.push({
        ticker,
        signalKey: `tech:${ticker}:rsi_oversold:${date}`,
        kind: "rsi_oversold",
        severity: "watch",
        direction: "bullish",
        titleZh: `${ticker} RSI14 进入超卖区（${curr.rsi14}）`,
        summaryZh: `现价 $${price}，RSI14 回落至 ${curr.rsi14}，短线可能出现情绪出清或技术反抽窗口。`,
        asOfDate: date,
        price,
      });
    } else if (curr.rsi14 >= 72 && (!prev || prev.rsi14 == null || prev.rsi14 < 72)) {
      out.push({
        ticker,
        signalKey: `tech:${ticker}:rsi_overbought:${date}`,
        kind: "rsi_overbought",
        severity: "watch",
        direction: "bearish",
        titleZh: `${ticker} RSI14 进入超买区（${curr.rsi14}）`,
        summaryZh: `现价 $${price}，RSI14 升至 ${curr.rsi14}，留意短线追高与获利回吐风险。`,
        asOfDate: date,
        price,
      });
    }
  }

  if (curr.moveAtrMultiple != null && curr.moveAtrMultiple >= 2.2 && curr.changePct != null) {
    const dir = curr.changePct >= 0 ? "bullish" : "bearish";
    out.push({
      ticker,
      signalKey: `tech:${ticker}:atr_spike:${date}`,
      kind: "atr_spike",
      severity: "high",
      direction: dir,
      titleZh: `${ticker} 单日波动达 ${curr.moveAtrMultiple}× ATR（${curr.changePct > 0 ? "+" : ""}${curr.changePct}%）`,
      summaryZh: `现价 $${price}，显著超出近期 14 日日均波幅（$${curr.atr14 ?? "--"}），建议检查消息面与仓位风险。`,
      asOfDate: date,
      price,
    });
  }

  return out;
}

const SIGNAL_FRESH_MS = 15 * 60_000;

type CacheRow = {
  ticker: string;
  as_of_date: string;
  live_price: number;
  indicators_json: string;
  updated_at: string;
};

/**
 * Deduplicated ticker-level market signal scan (watchlist ∪ held tickers).
 * Writes `market_signal_cache` and returns fresh swing signals for fan-out.
 */
export async function refreshWatchedMarketSignals(
  db: D1Database,
  rawTickers: Iterable<string>,
  options: { fetcher?: typeof fetch; now?: Date; maxPerRun?: number } = {},
): Promise<{
  updated: number;
  pricesByTicker: Record<string, number>;
  signals: TechnicalSwingSignal[];
}> {
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const maxPerRun = options.maxPerRun ?? 60;

  const tickers = [...new Set([...rawTickers].map((t) => canonicalTicker(t)).filter(Boolean))].slice(0, maxPerRun);
  const pricesByTicker: Record<string, number> = {};
  if (!tickers.length) return { updated: 0, pricesByTicker, signals: [] };

  const existingRes = await db
    .prepare(
      `SELECT ticker, as_of_date, live_price, indicators_json, updated_at
       FROM market_signal_cache
       WHERE ticker IN (SELECT value FROM json_each(?))`,
    )
    .bind(JSON.stringify(tickers))
    .all<CacheRow>()
    .catch(() => ({ results: [] as CacheRow[] }));

  const existingMap = new Map<string, { prev: TechnicalIndicators | null; updatedMs: number }>();
  for (const row of existingRes.results) {
    pricesByTicker[row.ticker] = row.live_price;
    let prev: TechnicalIndicators | null = null;
    try {
      prev = JSON.parse(row.indicators_json) as TechnicalIndicators;
    } catch {
      prev = null;
    }
    existingMap.set(row.ticker, { prev, updatedMs: Date.parse(row.updated_at) || 0 });
  }

  const staleTickers = tickers.filter((t) => {
    const prev = existingMap.get(t);
    return !prev || nowMs - prev.updatedMs >= SIGNAL_FRESH_MS;
  });

  const signals: TechnicalSwingSignal[] = [];
  const upsertStmts: D1PreparedStatement[] = [];
  let updated = 0;

  for (let i = 0; i < staleTickers.length; i += 6) {
    const batch = staleTickers.slice(i, i + 6);
    const results = await Promise.allSettled(
      batch.map(async (ticker) => ({
        ticker,
        daily: await readYahooDailyBars(ticker, fetcher, now),
      })),
    );
    for (const item of results) {
      if (item.status !== "fulfilled" || !item.value.daily) continue;
      const { ticker, daily } = item.value;
      const curr = computeTechnicalIndicators(daily.bars, {
        livePrice: daily.livePrice,
        previousClose: daily.previousClose,
        fiftyTwoWeekHigh: daily.fiftyTwoWeekHigh,
        fiftyTwoWeekLow: daily.fiftyTwoWeekLow,
      });
      if (!curr) continue;
      pricesByTicker[ticker] = curr.livePrice;
      const prev = existingMap.get(ticker)?.prev ?? null;
      signals.push(...detectTechnicalSwingSignals(ticker, prev, curr));
      updated += 1;
      upsertStmts.push(
        db
          .prepare(
            `INSERT INTO market_signal_cache (
              ticker, as_of_date, live_price, prev_close, change_pct, indicators_json, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(ticker) DO UPDATE SET
              as_of_date = excluded.as_of_date,
              live_price = excluded.live_price,
              prev_close = excluded.prev_close,
              change_pct = excluded.change_pct,
              indicators_json = excluded.indicators_json,
              updated_at = excluded.updated_at`,
          )
          .bind(ticker, curr.asOfDate, curr.livePrice, curr.prevClose, curr.changePct, JSON.stringify(curr), nowIso),
      );
    }
  }

  for (let i = 0; i < upsertStmts.length; i += 40) {
    await db.batch(upsertStmts.slice(i, i + 40));
  }

  return { updated, pricesByTicker, signals };
}

export async function readCachedMarketPrices(
  db: D1Database | undefined,
  tickers: readonly string[],
): Promise<Record<string, number>> {
  if (!db || !tickers.length) return {};
  const unique = [...new Set(tickers.map((t) => canonicalTicker(t)).filter(Boolean))];
  if (!unique.length) return {};
  const res = await db
    .prepare(
      `SELECT ticker, live_price FROM market_signal_cache
       WHERE ticker IN (SELECT value FROM json_each(?))`,
    )
    .bind(JSON.stringify(unique))
    .all<{ ticker: string; live_price: number }>()
    .catch(() => ({ results: [] }));
  const out: Record<string, number> = {};
  for (const row of res.results) {
    if (typeof row.live_price === "number" && Number.isFinite(row.live_price) && row.live_price > 0) {
      out[row.ticker] = row.live_price;
    }
  }
  return out;
}
