import { publicUrl } from "../../../ai/web-search/validation.ts";
import type { YahooNewsItem } from "../../../foundation/financials/market/yahoo-news.ts";
import { sha256 } from "../../../lib/sha256.ts";
import type { NewsLead } from "../../research/news-contract.ts";

// Only the public lead can enter ResearchAgent. Matching symbols belong to the private monitor.
export type Candidate = { lead: NewsLead; tickers: string[] };
export type QueuedStory = { candidate: Candidate; sourceKey: string; headlineKey: string };
export type LegacyBranch = { ticker: string; runId?: string; stopped?: "failed" | "cancelled" };

// Already running per-issuer tasks may finish during deployment. Consume their
// receipts, but never create another task from an unstarted legacy branch.
export function readCandidate(json: string): Candidate & { branches?: LegacyBranch[] } {
  const { lead, tickers, alternatives, branches } = JSON.parse(json) as {
    lead: NewsLead; tickers?: string[]; alternatives?: string[]; branches?: LegacyBranch[];
  };
  const symbols = tickers ?? branches?.filter(b => b.stopped !== "cancelled").map(b => b.ticker)
    ?? [lead.ticker, ...(alternatives ?? [])];
  return { lead, tickers: [...new Set(symbols)], branches };
}

const words = (s: string) => " " + s.normalize("NFKC").replace(/[^a-zA-Z0-9]+/g, " ").trim() + " ";

function field(raw: string) {
  const text = words(raw);
  const marked = raw.matchAll(/(?:^|[^a-z0-9])(?:\$|(?:NASDAQ|NYSE|AMEX|NYSEARCA|NYSEAMERICAN)\s*:\s*)([a-z][a-z0-9]*(?:[.-][a-z0-9]+)?)(?![a-z0-9])/gi);
  return { text, lower: text.toLowerCase(), symbols: new Set([...marked].map(m => m[1].toUpperCase())) };
}

// A company can be named in the copy even if only another issuer's RSS feed carries the article.
// Short tickers such as T, ON and IT need an explicit symbol marker. Require the registered
// spelling for short aliases (e.g. Visa) rather than matching an ordinary lower-case word.
function namedIn({ text, lower, symbols }: ReturnType<typeof field>, ticker: string, names?: Set<string>): boolean {
  if (symbols.has(ticker) || (ticker.length >= 4 && text.includes(words(ticker)))) return true;
  for (const alias of names ?? []) {
    if (alias.trim().length < 3) continue;
    if (alias.trim().length >= 5 ? lower.includes(alias.toLowerCase()) : text.includes(alias)) return true;
  }
  return false;
}

export async function collectCandidates(
  db: D1Database, feeds: Map<string, YahooNewsItem[]>, tickers: string[], now: number,
): Promise<QueuedStory[]> {
  const aliases = await db.prepare(`SELECT ticker, company_name FROM portfolio_news_domains
    WHERE ticker IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(tickers))
    .all<{ ticker: string; company_name: string }>();
  const names = new Map<string, Set<string>>();
  for (const row of aliases.results) {
    const list = names.get(row.ticker) ?? new Set<string>();
    for (const alias of row.company_name.split("|")) list.add(words(alias));
    names.set(row.ticker, list);
  }

  const byKey = new Map<string, QueuedStory>();
  for (const [ticker, items] of feeds) {
    for (const item of items) {
      const published = Date.parse(item.publishedAt);
      if (!Number.isFinite(published) || published > now || published < now - 86_400_000) continue;
      const url = publicUrl(item.url);
      const sourceKey = await sha256(url);
      const headlineKey = await sha256(item.title.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim());
      const first = byKey.get(sourceKey);
      const second = byKey.get(headlineKey);
      const story = first ?? second ?? { sourceKey, headlineKey, candidate: { lead: { ...item, url, ticker }, tickers: [] } };
      const matches = new Set(story.candidate.tickers);
      if (first && second && first !== second) {
        for (const symbol of second.candidate.tickers) matches.add(symbol);
        for (const [key, value] of byKey) if (value === second) byKey.set(key, first);
      }
      matches.add(ticker);
      const text = [field(item.title), field(item.summary)];
      for (const symbol of tickers) if (text.some(field => namedIn(field, symbol, names.get(symbol)))) matches.add(symbol);
      const score = (symbol: string) => {
        const index = text.findIndex(field => namedIn(field, symbol, names.get(symbol)));
        return index < 0 ? text.length : index;
      };
      story.candidate.tickers = [...matches].sort((a, b) => score(a) - score(b));
      story.candidate.lead.ticker = story.candidate.tickers[0];
      byKey.set(sourceKey, story);
      byKey.set(headlineKey, story);
    }
  }
  return [...new Set(byKey.values())].sort((a, b) => b.candidate.lead.publishedAt.localeCompare(a.candidate.lead.publishedAt));
}
