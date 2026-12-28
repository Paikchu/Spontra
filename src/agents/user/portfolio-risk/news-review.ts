import { publicUrl } from "../../../ai/web-search/validation.ts";
import type { YahooNewsItem } from "../../../foundation/financials/market/yahoo-news.ts";
import { sha256 } from "../../../lib/sha256.ts";
import type { NewsLead } from "../../research/news-contract.ts";

// This state belongs to the private monitor. Research requests only receive a single NewsLead.
export type Branch = {
  ticker: string;
  runId?: string;
  attempts?: number;
  delivered?: boolean;
  retryAt?: number;
  stopped?: "failed" | "cancelled";
};

export type Candidate = { lead: NewsLead; branches?: Branch[]; alternatives?: string[] };
export type QueuedStory = { candidate: Candidate; sourceKey: string; headlineKey: string };

export function branchesOf(candidate: Candidate, id: string | null, attempts: number): Branch[] {
  if (candidate.branches) return candidate.branches;
  // A pre-upgrade job may already have a running primary and several unstarted matches.
  const { lead, alternatives = [] } = candidate;
  return [...new Set([lead.ticker, ...alternatives])].map((ticker, index) =>
    index === 0 ? { ticker, runId: id ?? undefined, attempts } : { ticker });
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
      const story = first ?? second ?? { sourceKey, headlineKey, candidate: { lead: { ...item, url, ticker } } };
      const matches = new Set(story.candidate.branches?.map(b => b.ticker));
      if (first && second && first !== second) {
        for (const b of second.candidate.branches ?? []) matches.add(b.ticker);
        for (const [key, value] of byKey) if (value === second) byKey.set(key, first);
      }
      matches.add(ticker);
      const text = [field(item.title), field(item.summary)];
      for (const symbol of tickers) if (text.some(field => namedIn(field, symbol, names.get(symbol)))) matches.add(symbol);
      const score = (symbol: string) => {
        const index = text.findIndex(field => namedIn(field, symbol, names.get(symbol)));
        return index < 0 ? text.length : index;
      };
      story.candidate.branches = [...matches].sort((a, b) => score(a) - score(b)).map(ticker => ({ ticker }));
      story.candidate.lead.ticker = story.candidate.branches[0].ticker;
      byKey.set(sourceKey, story);
      byKey.set(headlineKey, story);
    }
  }
  return [...new Set(byKey.values())].sort((a, b) => b.candidate.lead.publishedAt.localeCompare(a.candidate.lead.publishedAt));
}
