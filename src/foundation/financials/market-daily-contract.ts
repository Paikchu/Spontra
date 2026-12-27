export type DailyPriceBar = {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Shares traded. Missing volume is different from an observed zero. */
  volume?: number | null;
};

export type DailyHistoryRange = "6mo" | "2y";
export type MarketSessionState = "regular" | "pre" | "post" | "closed";

/** Daily prices for both the asset summary and technical charts. */
export type LiveMarketDaily = {
  schemaVersion: "market-daily.v1";
  ticker: string;
  currency: string | null;
  livePrice: number | null;
  liveDate: string | null;
  previousClose: number | null;
  fiftyTwoWeekLow: number | null;
  fiftyTwoWeekHigh: number | null;
  marketState: MarketSessionState;
  /** The latest quote remains visible but should not be treated as a completed close. */
  lastBarIsPartial?: boolean;
  bars: DailyPriceBar[];
};
