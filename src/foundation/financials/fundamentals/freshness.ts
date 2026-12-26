type Point = { periodEnd: string; valueDecimal: string | null };
type Series = { category: string; points: readonly Point[] };

const FLOWS = new Set(["income_statement", "cash_flow"]);
const DAY = 86_400_000;

export function latestFundamentalsQuarter(series: readonly Series[]): string | null {
  let latest: string | null = null;
  for (const s of series) if (FLOWS.has(s.category)) for (const p of s.points) if (p.valueDecimal != null && (!latest || p.periodEnd > latest)) latest = p.periodEnd;
  return latest;
}

export function fundamentalsBehind(fundamentalsQuarter: string | null, pageQuarter: string | null): boolean {
  if (!pageQuarter) return false;
  return !fundamentalsQuarter || Date.parse(fundamentalsQuarter) < Date.parse(pageQuarter) - 20 * DAY;
}
