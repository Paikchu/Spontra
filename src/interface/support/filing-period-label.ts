import type { FiscalPeriodFields } from "../../lib/period.ts";
import type { PublicSecFiling } from "../../agents/company/earnings/index.ts";
import { fiscalIdentity, periodLabel, quarterNumber } from "../../lib/fiscal-label.ts";
import type { Locale } from "../../lib/locale.ts";

const PERIODIC = /^(10-Q|10-K|20-F|40-F)(\/A)?$/;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Reporting period end for a periodic filing or an earnings release; null for a standalone event. */
export function filingPeriodEnd(
  filing: Pick<PublicSecFiling, "form" | "reportDate" | "fiscalPeriod" | "isEarningsReport" | "reportBundle">,
): string | null {
  if (filing.isEarningsReport && filing.reportBundle?.periodEnd) {
    const end = filing.fiscalPeriod?.periodEnd || filing.reportBundle.periodEnd;
    return ISO.test(end) ? end : null;
  }
  if (!PERIODIC.test(filing.form)) return null;
  const end = filing.fiscalPeriod?.periodEnd || filing.reportDate;
  return ISO.test(end) ? end : null;
}

/** Issuer quarter for a filing. DEI focus is kept when it agrees with the fiscal calendar; a missing focus is derived. */
export function filingFiscalFields(
  filing: Pick<
    PublicSecFiling,
    "ticker" | "form" | "reportDate" | "fiscalPeriod" | "fiscalYearEndMonth" | "isEarningsReport" | "reportBundle"
  >,
): (FiscalPeriodFields & { periodEnd: string }) | null {
  const periodEnd = filingPeriodEnd(filing);
  if (!periodEnd) return null;
  const focus = filing.fiscalPeriod;
  const quarter = focus && focus.periodEnd === periodEnd ? quarterNumber(focus.fiscalPeriod) : null;
  return {
    periodEnd,
    ...fiscalIdentity({
      ticker: filing.ticker,
      fiscalYearEndMonth: filing.fiscalYearEndMonth,
      periodEnd,
      xbrl: quarter && focus ? { fiscalYear: focus.fiscalYear, fiscalQuarter: quarter } : null,
    }),
  };
}

/** The issuer quarter, or the period-end phrase when the quarter cannot be determined. Events keep their form name. */
export function formatFilingPeriodLabel(filing: PublicSecFiling, locale: Locale = "en"): string {
  const fields = filingFiscalFields(filing);
  if (!fields) return filing.form;
  if (/^(10-K|20-F|40-F)(\/A)?$/.test(filing.form)) {
    const year = filing.fiscalPeriod?.fiscalYear ?? fields.fiscalYear;
    if (year) return locale === "zh-CN" ? year + " 财年" : "FY" + String(year).slice(-2);
    return locale === "zh-CN" ? "截至 " + fields.periodEnd + " 的财年" : "Year ended " + fields.periodEnd;
  }
  const labels = periodLabel({ ticker: filing.ticker, ...fields }, locale);
  return labels.primary ?? labels.unknown;
}
