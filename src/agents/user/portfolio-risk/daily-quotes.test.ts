import assert from "node:assert/strict";
import test from "node:test";
import { resolvePortfolioDailyQuotes } from "./enrichment.ts";

test("request full option symbols, reject mismatched, stale and single-session charts", async () => {
  const now = new Date("2026-12-10T16:00:00Z");
  const today = now.getTime() / 1000;
  const key = "NVDA270115P00100000";
  const quotes = await resolvePortfolioDailyQuotes([key, "STALE", "WRONG", "SINGLE"], async input => {
    const symbol = new URL(String(input)).pathname.split("/").at(-1);
    const last = symbol === "STALE" ? today - 86400 : today;
    return Response.json({ chart: { result: [{
      meta: { symbol: symbol === "WRONG" ? "OTHER" : symbol, currency: "USD", chartPreviousClose: 10 },
      timestamp: symbol === "SINGLE" ? [last] : [last - 86400, last],
      indicators: { quote: [{ close: [2, 3] }] },
    }] } });
  }, now);
  assert.deepEqual(Object.keys(quotes), [key]);
  assert.equal(quotes[key]?.previousClose, 2);
  assert.equal(quotes[key]?.livePrice, 3);
  assert.equal(quotes[key]?.previousDate, "2026-12-09");
});
