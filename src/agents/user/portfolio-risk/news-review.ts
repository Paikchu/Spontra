import { publicUrl } from "../../../ai/web-search/validation.ts";
import type { YahooNewsItem } from "../../../foundation/financials/market/yahoo-news.ts";
import { sha256 } from "../../../lib/sha256.ts";
import type { NewsLead } from "../../research/news-contract.ts";

export type Candidate = { lead: NewsLead; alternatives: string[] };
export type QueuedStory = { candidate: Candidate; sourceKey: string; headlineKey: string };

const words = (s: string) => " " + s.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, " ") + " ";

// A feed can mention multiple stocks. Prefer the company actually named in the headline.
// The full set of matches stays here, never in a shared ResearchAgent request.
export async function collectCandidates(
  db: D1Database, feeds: Map<string, YahooNewsItem[]>, seen: Set<string>, now: number,
): Promise<QueuedStory[]> {
  const byKey = new Map<string, QueuedStory>();
  for (const [ticker, items] of feeds) {
    for (const item of items) {
      const published = Date.parse(item.publishedAt);
      if (!Number.isFinite(published) || published > now || published < now - 86_400_000) continue;
      const url = publicUrl(item.url);
      const sourceKey = await sha256(url);
      const headlineKey = await sha256(item.title.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim());
      if (seen.has(sourceKey) || seen.has(headlineKey)) continue;
      const story = byKey.get(sourceKey) ?? byKey.get(headlineKey)
        ?? { sourceKey, headlineKey, candidate: { lead: { ...item, url, ticker }, alternatives: [] as string[] } };
      const { lead, alternatives } = story.candidate;
      if (ticker !== lead.ticker && !alternatives.includes(ticker)) alternatives.push(ticker);
      byKey.set(sourceKey, story);
      byKey.set(headlineKey, story);
    }
  }
  const stories = [...new Set(byKey.values())];
  if (!stories.length) return [];
  const names = new Map<string, Set<string>>();
  const aliases = await db.prepare(`SELECT ticker, company_name FROM portfolio_news_domains
    WHERE ticker IN (SELECT value FROM json_each(?))`).bind(JSON.stringify([...feeds.keys()]))
    .all<{ ticker: string; company_name: string }>();
  for (const row of aliases.results) {
    const list = names.get(row.ticker) ?? new Set<string>();
    for (const alias of row.company_name.split("|")) list.add(words(alias));
    names.set(row.ticker, list);
  }
  for (const { candidate } of stories) {
    const { lead, alternatives } = candidate;
    if (!alternatives.length) continue;
    const text = [words(lead.title), words(lead.summary)];
    const score = (ticker: string) => {
      const terms = [words(ticker), ...(names.get(ticker) ?? [])];
      const index = text.findIndex(field => terms.some(term => field.includes(term)));
      return index < 0 ? text.length : index;
    };
    const order = [lead.ticker, ...alternatives].sort((a, b) => score(a) - score(b));
    lead.ticker = order[0];
    candidate.alternatives = order.slice(1);
  }
  return stories.sort((a, b) => b.candidate.lead.publishedAt.localeCompare(a.candidate.lead.publishedAt));
}
