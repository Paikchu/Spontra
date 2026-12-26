import { readYahooDailyBars } from "../../../foundation/financials/market/yahoo.ts";
import type { LiveMarketDaily } from "../../../foundation/financials/market-daily-contract.ts";
import { requireTicker } from "../access.ts";

export async function getMarketDaily(
  rawTicker: string,
  fetcher: typeof fetch = fetch,
  now = new Date(),
): Promise<LiveMarketDaily | null> {
  const ticker = requireTicker(rawTicker);
  return readYahooDailyBars(ticker, fetcher, now).catch(() => null);
}
