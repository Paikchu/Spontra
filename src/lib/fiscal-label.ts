import type { FiscalLabelSource, FiscalPeriodFields, FiscalQuarterNumber } from "./period.ts";
import type { Locale } from "./locale.ts";
import { nominalFiscalMonth } from "./dates.ts";

/**
 * Each issuer's fiscal calendar as the server reports it (SEC submissions `fiscalYearEnd`, else the period end of its
 * latest annual report), remembered when a page loads the issuer. An issuer not remembered has no fiscal quarter unless
 * the caller passes its year-end month.
 */
/** `annualForm`: the form of the issuer's latest annual report ("10-K", "20-F", "40-F"); absent from an older read. */
export type IssuerCalendar = { fiscalYearEndMonth: number | null; name: string | null; annualForm?: string | null };

/**
 * The month a fiscal year ends in, from a year-end date (`MMDD`, `YYYY-MM-DD`). A 52/53-week year that closes in the
 * first week of a month closes the year of the month before it (a year "ending January 31" can close on February 1).
 */
export function yearEndMonth(date: string | null | undefined): number | null {
  const match = /^(?:\d{4}-)?(\d{2})-?(\d{2})$/.exec(date?.trim() ?? "");
  if (!match) return null;
  const month = Number(match[1]), day = Number(match[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return nominalFiscalMonth(0, month, day).month;
}

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export type XbrlFocus = { fiscalYear: number; fiscalQuarter: FiscalQuarterNumber };

type ResolvedPeriod = FiscalPeriodFields & { periodEnd: string; periodStart: string | null };

export type PeriodCopy = ResolvedPeriod & {
  /** "2027 财年 Q2" / "FY27 Q2", or null when the quarter cannot be determined. */
  primary: string | null;
  /** "截至 2026.06.30 的季度" / "Quarter ended Jun 30, 2026". */
  unknown: string;
};

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

function parts(value: string): { y: number; m: number; d: number } | null {
  const match = ISO.exec(value);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return { y, m, d };
}

/** Calendar quarter of a period end (2026-06-30 → "2026 Q2"). Kept for older clients. */
export function calendarLabel(periodEnd: string): string {
  const date = parts(periodEnd);
  if (!date) return periodEnd;
  return `${date.y} Q${Math.ceil(date.m / 3)}`;
}

/**
 * Quarter of `periodEnd` on a fiscal year that ends in `fyEndMonth`.
 * First-week closes belong to the previous nominal month. The fiscal year is that month's calendar
 * year when it is on or before `fyEndMonth`, otherwise the next year.
 */
function deriveFiscalQuarter(periodEnd: string, fyEndMonth: number): { fiscalYear: number; fiscalQuarter: FiscalQuarterNumber } | null {
  const date = parts(periodEnd);
  if (!date || fyEndMonth < 1 || fyEndMonth > 12) return null;
  const { year, month } = nominalFiscalMonth(date.y, date.m, date.d);
  const startMonth = fyEndMonth === 12 ? 1 : fyEndMonth + 1;
  let delta = month - startMonth;
  if (delta < 0) delta += 12;
  const fiscalQuarter = (Math.floor(delta / 3) + 1) as FiscalQuarterNumber;
  if (fiscalQuarter < 1 || fiscalQuarter > 4) return null;
  return { fiscalYear: month <= fyEndMonth ? year : year + 1, fiscalQuarter };
}

/** DEI focus as a numbered quarter. FY is the fourth; half-year and nine-month foci are not quarters. */
export function quarterNumber(fiscalPeriod: string): FiscalQuarterNumber | null {
  if (fiscalPeriod === "FY") return 4;
  const match = /^Q([1-4])$/.exec(fiscalPeriod);
  return match ? Number(match[1]) as FiscalQuarterNumber : null;
}

/**
 * Issuer quarter for one period end. A DEI focus whose quarter matches the fiscal calendar keeps `xbrl`
 * as the source; a year that is off by one (a DEI focus repeating the prior fiscal year) uses the calendar year.
 * A focus that disagrees on the quarter is ignored. No calendar and no focus is `unknown`.
 */
export function fiscalIdentity(input: { ticker?: string | null; fiscalYearEndMonth?: number | null; periodEnd: string; xbrl?: XbrlFocus | null }): FiscalPeriodFields {
  const month = validMonth(input.fiscalYearEndMonth);
  const derived = month ? deriveFiscalQuarter(input.periodEnd, month) : null;
  const xbrl = input.xbrl && input.xbrl.fiscalQuarter >= 1 && input.xbrl.fiscalQuarter <= 4 && Number.isInteger(input.xbrl.fiscalYear) ? input.xbrl : null;
  if (derived && xbrl && xbrl.fiscalQuarter === derived.fiscalQuarter && Math.abs(xbrl.fiscalYear - derived.fiscalYear) <= 1) {
    return { fiscalYear: derived.fiscalYear, fiscalQuarter: derived.fiscalQuarter, fiscalYearEndMonth: month, labelSource: "xbrl" };
  }
  if (derived) return { fiscalYear: derived.fiscalYear, fiscalQuarter: derived.fiscalQuarter, fiscalYearEndMonth: month, labelSource: "derived" };
  if (xbrl) return { fiscalYear: xbrl.fiscalYear, fiscalQuarter: xbrl.fiscalQuarter, fiscalYearEndMonth: month, labelSource: "xbrl" };
  return { fiscalYear: null, fiscalQuarter: null, fiscalYearEndMonth: month, labelSource: "unknown" };
}

function validMonth(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 12 ? value : null;
}

function validQuarter(value: number | null | undefined): FiscalQuarterNumber | null {
  return value === 1 || value === 2 || value === 3 || value === 4 ? value : null;
}

/**
 * Use a stamped identity when the source is explicit. `unknown` stays unknown.
 * Fields left off an older payload are derived from the issuer calendar.
 */
function resolvePeriod(input: {
  ticker?: string | null;
  periodEnd: string;
  periodStart?: string | null;
  fiscalYear?: number | null;
  fiscalQuarter?: number | null;
  fiscalYearEndMonth?: number | null;
  labelSource?: FiscalLabelSource | null;
}): ResolvedPeriod {
  const quarter = validQuarter(input.fiscalQuarter);
  const year = typeof input.fiscalYear === "number" && Number.isInteger(input.fiscalYear) ? input.fiscalYear : null;
  const stampedMonth = validMonth(input.fiscalYearEndMonth);
  let fields: FiscalPeriodFields;
  if (input.labelSource === "unknown") fields = { fiscalYear: null, fiscalQuarter: null, fiscalYearEndMonth: stampedMonth, labelSource: "unknown" };
  else if ((input.labelSource === "xbrl" || input.labelSource === "derived") && year != null && quarter) {
    fields = { fiscalYear: year, fiscalQuarter: quarter, fiscalYearEndMonth: stampedMonth, labelSource: input.labelSource };
  } else fields = fiscalIdentity({ ticker: input.ticker, fiscalYearEndMonth: stampedMonth, periodEnd: input.periodEnd });
  return { ...fields, periodEnd: input.periodEnd, periodStart: input.periodStart ?? null };
}

function dot(periodEnd: string): string {
  return periodEnd.replaceAll("-", ".");
}

function enLong(periodEnd: string): string {
  const date = parts(periodEnd);
  if (!date) return periodEnd;
  return `${MONTHS_SHORT[date.m - 1]} ${date.d}, ${date.y}`;
}

/** The one label function for the site. Pass a stamped period or just ticker + period end. */
export function periodLabel(input: {
  ticker?: string | null;
  periodEnd: string;
  periodStart?: string | null;
  fiscalYear?: number | null;
  fiscalQuarter?: number | null;
  fiscalYearEndMonth?: number | null;
  labelSource?: FiscalLabelSource | null;
}, locale: Locale = "en"): PeriodCopy {
  const resolved = resolvePeriod(input);
  const zh = locale === "zh-CN";
  const unknown = zh ? `截至 ${dot(resolved.periodEnd)} 的季度` : `Quarter ended ${enLong(resolved.periodEnd)}`;
  if (resolved.labelSource === "unknown" || resolved.fiscalYear == null || resolved.fiscalQuarter == null) {
    return { ...resolved, primary: null, unknown };
  }
  const yy = String(resolved.fiscalYear).slice(-2);
  const primary = zh ? `${resolved.fiscalYear} 财年 Q${resolved.fiscalQuarter}` : `FY${yy} Q${resolved.fiscalQuarter}`;
  return { ...resolved, primary, unknown };
}
