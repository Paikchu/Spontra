import { cleanSecTicker, sortSecFilings, type SecFiling, type SecFilingFeed } from "./sec.ts";
import type { D1SecRepository } from "./d1.ts";

type StoredSecFeed = Omit<SecFilingFeed, "filings"> & {
  filings: SecFiling[];
};

function secFilingCacheKey(ticker: string): string {
  return `sec:filings:${ticker}`;
}

/** Reads the cached SEC filing feed window without touching per-filing storage. */
export async function readCachedSecFeed(repository: Pick<D1SecRepository, "getCache">, rawTicker: string): Promise<StoredSecFeed | null> {
  const ticker = cleanSecTicker(rawTicker);
  const cached = await repository.getCache<StoredSecFeed>(secFilingCacheKey(ticker));
  if (!cached) return null;
  return { ...cached.payload, filings: sortSecFilings(cached.payload.filings) };
}
