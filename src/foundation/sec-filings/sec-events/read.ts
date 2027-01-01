import { mergeActivity } from "./activity.ts";
import type { EventsResponse } from "./events-contract.ts";
import { readEventsPublication } from "./events-runtime.ts";
import { AnalysisRequestError } from "../../../lib/errors.ts";
import { D1SecRepository } from "../sec/d1.ts";
import { TICKER_PATTERN } from "../../financials/runtime/policy.ts";

export const eventsCacheKey = (ticker: string) => `events:v1:${ticker}`;
export const insiderCacheKey = (ticker: string, accession: string) => `insider:v1:${ticker}:${accession}`;
export const exhibitsCacheKey = (ticker: string, accession: string) => `exhibits:v1:${ticker}:${accession}`;

export async function readEventsResponse(db: D1Database, rawTicker: string, options: { hidden?: boolean } = {}): Promise<EventsResponse> {
  const ticker = rawTicker.trim().toUpperCase();
  if (!TICKER_PATTERN.test(ticker)) throw new AnalysisRequestError("INVALID_TICKER", "Invalid company ticker.");
  const stored = await new D1SecRepository(db).getCache<unknown>(eventsCacheKey(ticker));
  const base = stored ? readEventsPublication(stored.payload, ticker) : null;
  const read = options.hidden ? base : await mergeActivity(db,ticker,base);
  const events = read && options.hidden ? { ...read, events: read.events.map(e => ({ ...e, summary: null })) } : read;
  return { schemaVersion: "events-response.v1", status: events ? "ready" : "preparing", events };
}
