import type { PublicFilingDigest, PublicSecFiling } from "../../agents/company/earnings/index.ts";
import type { Locale } from "../../lib/locale.ts";
import { filingFiscalFields, formatFilingPeriodLabel } from "./filing-period-label.ts";

export const REPORT_SUBJECT = /^(?:\d{10}-\d{2}-\d{6}|(?:earnings|event):[A-Za-z0-9][A-Za-z0-9._-]{0,119})$/;

function shortCompanyName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(
      /(?:,?\s+(?:Inc\.?|Incorporated|Corporation|Corp\.?|Limited|Ltd\.?|PLC|L\.L\.C\.|LLC|N\.V\.|S\.A\.|AG|Company|Co\.?))+$/i,
      "",
    )
    .trim();
  return cleaned || raw.trim();
}

/** One filing as the stream lists it. */
export function digestFiling(filing: PublicSecFiling, locale: Locale = "en"): PublicFilingDigest {
  const summary = filing.summary;
  const bundle = filing.reportBundle ?? null;
  const isEarnings = filing.isEarningsReport === true;
  const hideMultiSourceUrl = !isEarnings && Boolean(bundle && bundle.sources.length > 1);
  const fields = filingFiscalFields(filing);
  const periodLabel = fields ? formatFilingPeriodLabel(filing, locale) : null;
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  const shortName = shortCompanyName(filing.companyName || filing.ticker);
  const title = isEarnings
    ? locale === "zh-CN"
      ? `${shortName}${periodLabel ? ` ${periodLabel}` : ""} 财报研读`
      : `${shortName}${periodLabel ? ` ${periodLabel}` : ""} Earnings Review`
    : (bundle?.title ?? null);
  const reportTitle = isEarnings && filing.form ? title + " · " + filing.form : title;
  const overallSignal =
    summary?.overallSignal &&
    (summary.overallSignal.direction === "up" || summary.overallSignal.direction === "down") &&
    (summary.overallSignal.strength === 1 ||
      summary.overallSignal.strength === 2 ||
      summary.overallSignal.strength === 3)
      ? { direction: summary.overallSignal.direction, strength: summary.overallSignal.strength }
      : null;
  const highlights = Array.isArray(summary?.highlights)
    ? summary.highlights
        .filter((h): h is { signal: "positive" | "negative" | "risk" | "neutral"; text: string } =>
          Boolean(
            h &&
              typeof h.text === "string" &&
              h.text.trim() &&
              ["positive", "negative", "risk", "neutral"].includes(h.signal),
          ),
        )
        .slice(0, 4)
        .map((h) => ({ signal: h.signal, text: text(h.text).trim() }))
    : [];
  return {
    accessionNumber: filing.accessionNumber,
    form: filing.form,
    filingDate: filing.filingDate,
    reportDate: filing.reportDate,
    periodEnd: fields?.periodEnd ?? null,
    periodLabel,
    date: filing.filingDate,
    headline: text(summary?.headline),
    bullets: (summary?.bullets ?? [])
      .map((b) => ({ label: text(b.label), detail: text(b.detail), importance: b.importance }))
      .slice(0, 12),
    analystView: text(summary?.analystView),
    generatedAt: summary?.generatedAt ?? null,
    hasReport: !!summary?.report,
    edgarUrl: hideMultiSourceUrl ? "" : filing.edgarUrl,
    ...(isEarnings ? { isEarningsReport: true, earningsDate: filing.filingDate } : {}),
    ...(bundle?.sharedAccessions?.length ? { sharedReport: true } : {}),
    ...(reportTitle ? { reportTitle } : {}),
    ...(bundle ? { topicId: bundle.topicId, topicKind: bundle.topicKind, reportVersionNumber: bundle.version } : {}),
    ...(overallSignal ? { overallSignal } : {}),
    ...(highlights.length ? { highlights } : {}),
  };
}
