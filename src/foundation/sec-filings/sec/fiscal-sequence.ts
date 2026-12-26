import type { SecFiscalPeriod } from "../report-contract.ts";
import { quarterNumber } from "../../../lib/fiscal-label.ts";
import { daysBetween as days } from "../../../lib/dates.ts";

export type FiscalLabel = { fiscalYear: number; quarter: 1 | 2 | 3 | 4; periodEnd: string };

const QUARTER_DAYS = 365.25 / 4;
const position = (label: Pick<FiscalLabel, "fiscalYear" | "quarter">) => label.fiscalYear * 4 + label.quarter - 1;

export function inFiscalSequence<T extends FiscalLabel>(labels: T[]): T[] {
  const order = labels.map((label, index) => ({ label, index })).sort((a, b) => a.label.periodEnd.localeCompare(b.label.periodEnd));
  const out = [...labels];
  let previous: FiscalLabel | null = null;
  for (const { label, index } of order) {
    let current: T = label;
    if (previous && position(current) <= position(previous)) {
      const reached = position(previous) + Math.round(days(previous.periodEnd, current.periodEnd) / QUARTER_DAYS);
      if (reached > position(previous) && reached % 4 === current.quarter - 1) current = { ...current, fiscalYear: Math.floor(reached / 4) };
    }
    out[index] = current;
    if (!previous || position(current) > position(previous)) previous = current;
  }
  return out;
}

export function quarterAfterYearEnd(anchors: FiscalLabel[], periodEnd: string): FiscalLabel | null {
  const anchor = anchors.filter(a => a.quarter === 4 && a.periodEnd < periodEnd).sort((a, b) => a.periodEnd.localeCompare(b.periodEnd)).at(-1);
  if (!anchor) return null;
  const quarters = Math.round(days(anchor.periodEnd, periodEnd) / QUARTER_DAYS);
  if (quarters < 1 || quarters > 4) return null;
  return { fiscalYear: anchor.fiscalYear + 1, quarter: quarters as FiscalLabel["quarter"], periodEnd };
}

export function fiscalPeriodsInSequence(periods: SecFiscalPeriod[]): SecFiscalPeriod[] {
  const labelled = periods.flatMap((period, index) => { const quarter = quarterNumber(period.fiscalPeriod); return quarter ? [{ fiscalYear: period.fiscalYear, quarter, periodEnd: period.periodEnd, index }] : []; });
  const out = [...periods];
  for (const label of inFiscalSequence(labelled)) out[label.index] = { ...periods[label.index]!, fiscalYear: label.fiscalYear };
  return out;
}
