/** Keeps the paragraphs that mention the terms, in document order, within a character budget. */
export function excerpt(text: string, terms: string[], budget: number): string {
  // Tables carry amounts, not descriptions, and would spend the budget on separators.
  const paragraphs = text.split(/\n{2,}/).map(p => p.trim()).filter(p => p.length >= 40 && (p.match(/\|/g)?.length ?? 0) < 12);
  if (!terms.length) return paragraphs.join("\n\n").slice(0, budget);
  const scored = paragraphs.map((p, index) => ({ p, index, score: terms.reduce((sum, t) => sum + (p.toLowerCase().split(t).length - 1), 0) }))
    .filter(x => x.score > 0).sort((a, b) => b.score - a.score || a.index - b.index);
  const chosen: typeof scored = [];
  let used = 0;
  for (const item of scored) {
    const size = Math.min(item.p.length, 2_500);
    if (used + size > budget) continue;
    chosen.push(item); used += size;
  }
  return chosen.sort((a, b) => a.index - b.index).map(x => x.p.slice(0, 2_500)).join("\n\n");
}
