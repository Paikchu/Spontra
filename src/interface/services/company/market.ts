import { readYahooDailyBars } from "../../../foundation/financials/market/yahoo.ts";
import type { DailyHistoryRange, LiveMarketDaily } from "../../../foundation/financials/market-daily-contract.ts";
import { requireTicker } from "../access.ts";

export async function getMarketDaily(
  rawTicker: string,
  fetcher: typeof fetch = fetch,
  now = new Date(),
  range: DailyHistoryRange = "6mo",
): Promise<LiveMarketDaily | null> {
  const ticker = requireTicker(rawTicker);
  return readYahooDailyBars(ticker, fetcher, now, range).catch(() => null);
}
