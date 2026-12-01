export type Transcript = { id: string; periodEnd: string; title: string; filedAt: string; content: string };
export async function transcripts(db: D1Database, ticker: string, limit = 6, before = "9999-12-31", currentPeriodEnd?: string): Promise<Transcript[]> {
  const beforeDate = before.slice(0, 10);
  const rows = currentPeriodEnd
    ? await db.prepare("SELECT id, period_end, title, filed_at, content FROM company_transcripts WHERE ticker = ? AND status = 'ready' AND content IS NOT NULL AND (filed_at < ? OR (period_end <= ? AND filed_at <= ?)) ORDER BY period_end DESC LIMIT ?")
        .bind(ticker, before, currentPeriodEnd.slice(0, 10), beforeDate, limit)
        .all<{ id: string; period_end: string; title: string | null; filed_at: string; content: string }>()
    : await db.prepare("SELECT id, period_end, title, filed_at, content FROM company_transcripts WHERE ticker = ? AND status = 'ready' AND content IS NOT NULL AND filed_at < ? ORDER BY period_end DESC LIMIT ?")
        .bind(ticker, before, limit)
        .all<{ id: string; period_end: string; title: string | null; filed_at: string; content: string }>();
  return rows.results.map(r => ({ id: r.id, periodEnd: r.period_end, title: r.title ?? `${ticker} earnings call`, filedAt: r.filed_at, content: r.content }));
}

/** The parts of a long text around the given terms, plus Q&A coverage when terms miss. */
export function excerpts(text: string, terms: string[], budget = 9000): string {
  const lower = text.toLowerCase();
  const spots = [...new Set(terms.flatMap(t => { const found: number[] = []; let at = lower.indexOf(t.toLowerCase()); while (at >= 0 && found.length < 3) { found.push(at); at = lower.indexOf(t.toLowerCase(), at + 1500); } return found; }))].sort((a, b) => a - b);
  if (!spots.length) {
    const qaMatch = /\b(?:question[-\s]and[-\s]answer|questions?\s+and\s+answers?|q\s*&\s*a\s*(?:session|portion))\b/i.exec(text);
    if (!qaMatch || qaMatch.index < 1200) return text.slice(0, Math.min(budget, text.length));
    const half = Math.floor((budget - 30) / 2);
    const remarks = text.slice(0, Math.min(half, qaMatch.index)).trim();
    const qa = text.slice(qaMatch.index, Math.min(text.length, qaMatch.index + half)).trim();
    return `${remarks}\n…\n${qa}`.slice(0, budget);
  }
  const share = Math.max(900, Math.floor(budget / spots.length));
  const pieces: string[] = [];
  let last = -1;
  for (const at of spots) {
    const from = Math.max(last + 1, at - Math.floor(share * 0.3)), to = Math.min(text.length, from + share);
    if (from >= to) continue;
    pieces.push(text.slice(from, to).trim());
    last = to;
  }
  return pieces.join("\n…\n").slice(0, budget);
}
