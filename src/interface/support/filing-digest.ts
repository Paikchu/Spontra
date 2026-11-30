import type { PublicFilingDigest, PublicSecFiling } from "../../agents/company/earnings/index.ts";
import type { Locale } from "../../lib/locale.ts";
import { filingFiscalFields, formatFilingPeriodLabel } from "./filing-period-label.ts";
import { formatSecMetricLabel, formatSecMetricValue } from "./sec-metric-format.ts";

export const REPORT_SUBJECT = /^(?:\d{10}-\d{2}-\d{6}|(?:earnings|event):[A-Za-z0-9][A-Za-z0-9._-]{0,119})$/;

function shortCompanyName(raw: string): string {
  const cleaned = raw.trim().replace(/(?:,?\s+(?:Inc\.?|Incorporated|Corporation|Corp\.?|Limited|Ltd\.?|PLC|L\.L\.C\.|LLC|N\.V\.|S\.A\.|AG|Company|Co\.?))+$/i, "").trim();
  return cleaned || raw.trim();
}

/** One filing as the map lists it: labels instead of metric keys, text instead of evidence ids, and never the analysis envelope. */
export function digestFiling(filing: PublicSecFiling, locale: Locale = "en"): PublicFilingDigest {
  const summary = filing.summary, analysis = filing.analysis;
  const bundle = filing.reportBundle ?? null;
  const isEarnings = filing.isEarningsReport === true;
  const hideMultiSourceUrl = isEarnings || Boolean(bundle && bundle.sources.length > 1);
  const fields = filingFiscalFields(filing);
  const periodLabel = fields ? formatFilingPeriodLabel(filing, locale) : null;
  const published = analysis?.publication;
  const text = (v: unknown) => typeof v === "string" ? v : "";
  const shortName = shortCompanyName(filing.companyName || filing.ticker);
  const reportTitle = isEarnings ? (locale === "zh-CN" ? `${shortName}${periodLabel ? ` ${periodLabel}` : ""} 财报研读` : `${shortName}${periodLabel ? ` ${periodLabel}` : ""} Earnings Review`) : (bundle?.title ?? null);
  const overallSignal = summary?.overallSignal && (summary.overallSignal.direction === "up" || summary.overallSignal.direction === "down") && (summary.overallSignal.strength === 1 || summary.overallSignal.strength === 2 || summary.overallSignal.strength === 3) ? { direction: summary.overallSignal.direction, strength: summary.overallSignal.strength } : null;
  const highlights = Array.isArray(summary?.highlights) ? summary.highlights.filter((h): h is { signal: "positive" | "negative" | "risk" | "neutral"; text: string } => Boolean(h && typeof h.text === "string" && h.text.trim() && ["positive", "negative", "risk", "neutral"].includes(h.signal))).slice(0, 4).map(h => ({ signal: h.signal, text: text(h.text).trim() })) : [];
  return {
    accessionNumber: filing.accessionNumber, form: isEarnings ? "EARNINGS" : filing.form, filingDate: filing.filingDate, reportDate: filing.reportDate,
    periodEnd: fields?.periodEnd ?? null, periodLabel,
    fiscalYear: fields?.fiscalYear ?? null, fiscalQuarter: fields?.fiscalQuarter ?? null, fiscalYearEndMonth: fields?.fiscalYearEndMonth ?? null, labelSource: fields?.labelSource,
    date: filing.filingDate,
    headline: text(summary?.headline) || text(analysis?.headline),
    bullets: (summary?.bullets ?? []).map(b => ({ label: text(b.label), detail: text(b.detail), importance: b.importance })).slice(0, 12),
    analystView: text(summary?.analystView),
    warnings: [...(summary?.discovery?.warnings ?? []), ...(analysis?.dataQuality.warnings ?? [])].filter(w => typeof w === "string").slice(0, 8),
    generatedAt: summary?.generatedAt ?? null,
    keyMetrics: (analysis?.keyMetrics ?? []).slice(0, 8).map(m => ({ key: m.metricKey, label: formatSecMetricLabel(m.metricKey, locale), value: formatSecMetricValue(m.metricKey, m.currentValue, m.unit, m.currency, locale), yoy: m.yoy ?? null, qoq: m.qoq ?? null, status: m.status })),
    changes: [...(analysis?.changes.qoq ?? []).map(c => ({ compare: "QoQ" as const, ...c })), ...(analysis?.changes.yoy ?? []).map(c => ({ compare: "YoY" as const, ...c }))]
      .filter(c => c.changeType !== "not_mentioned" && (c.currentStatement || c.priorStatement)).slice(0, 8).map(c => ({ compare: c.compare, topic: c.topicKey, statement: c.currentStatement ?? c.priorStatement ?? "" })),
    risks: (analysis?.changes.risks ?? []).map(c => text(c.statement)).filter(Boolean).slice(0, 6),
    guidance: (analysis?.changes.guidance ?? []).map(c => text(c.statement)).filter(Boolean).slice(0, 6),
    verification: analysis?.dataQuality.verificationStatus ?? null, analysisStatus: filing.analysisStatus,
    hasReport: !!summary?.report,
    snapshot: published && analysis ? { accession: published.filing.accessionNumber, reportDate: published.filing.reportDate || published.filing.filingDate, reportVersion: analysis.reportVersion } : null,
    edgarUrl: hideMultiSourceUrl ? "" : filing.edgarUrl, documentUrl: hideMultiSourceUrl ? "" : filing.documentUrl,
    ...(isEarnings ? { isEarningsReport: true } : {}),
    ...(reportTitle ? { reportTitle } : {}),
    ...(bundle ? { topicId: bundle.topicId, topicKind: bundle.topicKind, reportVersionNumber: bundle.version } : {}),
    ...(overallSignal ? { overallSignal } : {}),
    ...(highlights.length ? { highlights } : {}),
  };
}
