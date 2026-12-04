import { fiscalPeriodKey, readFiscalPeriod } from "./fiscal-period.ts";
import type { SecFiscalPeriod } from "../report-contract.ts";
import { normalizeTicker } from "../../../../foundation/financials/runtime/policy.ts";
import { cleanSecAccession, type SecFilingWithSummary } from "./sec.ts";
import { decodePageCursor, encodePageCursor } from "./config.ts";
import { D1SecRepository } from "./d1.ts";
import { readCachedSecFeed } from "./feed.ts";
import { compareFilingListKeys, mergeCompanyFilings, type MergedFilingEntry, type MergeFilingsResult } from "../quarter-merge.ts";
import { LEGACY_QUARTER_BUNDLE_PREFIX, normalizeStoredTopicMeta, QUARTER_ALIAS_PREFIX, REPORT_TOPIC_PREFIX } from "../quarter-bundle.ts";
import type { EventsPublication } from "../sec-events/events-contract.ts";
import { eventsCacheKey } from "../sec-events/read.ts";
import { companyName } from "../../../../lib/catalog/issuer-directory.ts";
import { AnalysisRequestError } from "../../../../lib/errors.ts";
import {
  ANALYSIS_FILING_PAGE_DEFAULT_LIMIT,
  ANALYSIS_FILING_PAGE_MAX_LIMIT,
  type AnalysisRunSummary,
  type FilingReportBundleMeta,
  type PublicAnalysisStatus,
  type PublicFilingCompany,
  type PublicFilingDetail,
  type PublicFilingPage,
  type PublicSecFiling,
} from "../filings-contract.ts";
import { ANALYSIS_API_SCHEMA_VERSION, splitReportVersion } from "../../../../lib/versions.ts";

/**
 * The filing read queries. This module reaches storage, so it belongs to the analysis backend and
 * nothing in the Web Worker may import it — the wire types it used to define now live in
 * `lib/analysis-contract/filings.ts` and are re-exported here so existing importers keep resolving.
 */
export type {
  AnalysisRunSummary,
  PublicAnalysisStatus,
  PublicFilingCompany,
  PublicFilingDetail,
  PublicFilingPage,
  PublicSecFiling,
};

const TOPIC_SUBJECT_RE = /^(?:earnings|event):[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

function cleanReportSubject(raw: string): string | null {
  const acc = cleanSecAccession(raw);
  if (acc) return acc;
  const trimmed = raw.trim();
  return TOPIC_SUBJECT_RE.test(trimmed) ? trimmed : null;
}

async function readPersistedTopics(repository: D1SecRepository, ticker: string): Promise<FilingReportBundleMeta[]> {
  if (typeof repository.listCacheByPrefix !== "function") return [];
  const [topicRows, legacyRows] = await Promise.all([
    repository.listCacheByPrefix<FilingReportBundleMeta>(`${REPORT_TOPIC_PREFIX}${ticker}:`).catch(() => []),
    repository.listCacheByPrefix<FilingReportBundleMeta>(`${LEGACY_QUARTER_BUNDLE_PREFIX}${ticker}:`).catch(() => []),
  ]);
  const byTopic = new Map<string, FilingReportBundleMeta>();
  for (const row of topicRows) {
    const norm = normalizeStoredTopicMeta(row.payload);
    if (norm && !byTopic.has(norm.topicId)) byTopic.set(norm.topicId, norm);
  }
  for (const row of legacyRows) {
    const norm = normalizeStoredTopicMeta(row.payload);
    if (norm && !byTopic.has(norm.topicId)) byTopic.set(norm.topicId, norm);
  }
  return [...byTopic.values()];
}

export async function getMergedEarningsContext(
  repository: D1SecRepository,
  rawTicker: string,
): Promise<MergeFilingsResult> {
  const ticker = normalizeTicker(rawTicker);
  if (!ticker) throw new AnalysisRequestError("INVALID_TICKER", "Ticker is invalid.");
  const [page, eventsCached, persistedBundles] = await Promise.all([
    repository.listPublicFilings(ticker, null, 80),
    typeof repository.getCache === "function"
      ? repository.getCache<EventsPublication>(eventsCacheKey(ticker)).catch(() => null)
      : Promise.resolve(null),
    readPersistedTopics(repository, ticker),
  ]);
  const resolved = page.filings.map(resolvePublishedFiling);
  const fiscalPeriods = (await readFiscalPeriodsBatch(repository, resolved)) ?? new Map<string, SecFiscalPeriod | null>();
  return mergeCompanyFilings({
    filings: resolved,
    fiscalPeriods,
    persistedBundles,
    events: eventsCached?.payload?.events ?? [],
  });
}

export async function getAbsorbedEarningsAccessions(
  repository: D1SecRepository,
  rawTicker: string,
): Promise<Set<string>> {
  const ticker = normalizeTicker(rawTicker);
  if (!ticker) throw new AnalysisRequestError("INVALID_TICKER", "Ticker is invalid.");
  const [index, events, persistedBundles] = await Promise.all([
    repository.listPublicFilingIndex(ticker),
    typeof repository.getCache === "function"
      ? repository.getCache<EventsPublication>(eventsCacheKey(ticker)).catch(() => null)
      : Promise.resolve(null),
    readPersistedTopics(repository, ticker),
  ]);
  return mergeCompanyFilings({
    ...index,
    persistedBundles,
    fiscalPeriods: new Map(),
    events: events?.payload?.events ?? [],
  }).absorbedAccessions;
}

export async function getPublicFilingPage(
  repository: D1SecRepository,
  rawTicker: string,
  rawCursor: string | null,
  rawLimit: string | null,
  { showReports = true, includeReportBody = true } = {},
): Promise<PublicFilingPage> {
  const ticker = normalizeTicker(rawTicker);
  if (!ticker) throw new AnalysisRequestError("INVALID_TICKER", "Ticker is invalid.");
  if (rawCursor && !decodePageCursor(rawCursor)) throw new AnalysisRequestError("INVALID_CURSOR", "Cursor is invalid.");
  const limit = parseFilingLimit(rawLimit);
  const cursor = decodePageCursor(rawCursor);
  const [cachedFeed, total, page] = await Promise.all([
    readCachedSecFeed(repository, ticker),
    cursor ? Promise.resolve(null) : repository.countPublicFilings(ticker),
    showReports
      ? pageReportTopics(repository, ticker, cursor, limit, { includeReportBody })
      : repository.listPublicFilings(ticker, rawCursor, limit, { hydrateReport: false }).then(page => ({
          filings: page.filings.map(filing => ({ filing, fiscalPeriod: null, isEarningsReport: false, reportBundle: null })),
          nextCursor: page.nextCursor,
        })),
  ]);
  const sliced = page.filings;
  const company = cachedFeed?.company ?? (sliced[0]?.filing.cik ? companyFromFiling(sliced[0].filing) : await companyFromDirectory(repository, ticker));
  const jobs = showReports ? await readJobSummaries(repository, ticker, sliced.map(item => item.filing.accessionNumber)) : null;
  const filings = await Promise.all(sliced.map(item =>
    toPublicFiling(repository, item.filing, company?.name ?? ticker, {
      resolved: item.filing,
      job: !showReports ? null : jobs ? jobs.get(item.filing.accessionNumber) ?? { status: null, updatedAt: null, errorCode: null } : undefined,
      fiscalPeriod: item.fiscalPeriod,
      isEarningsReport: item.isEarningsReport,
      reportBundle: item.reportBundle,
    })));
  return {
    apiSchemaVersion: ANALYSIS_API_SCHEMA_VERSION,
    ticker,
    company,
    filings,
    nextCursor: page.nextCursor,
    total,
    checkedAt: cachedFeed?.fetchedAt ?? null,
  };
}

const listKey = ({ filing, isEarningsReport }: MergedFilingEntry) =>
  ({ filingDate: filing.filingDate, accessionNumber: filing.accessionNumber, isEarningsReport });

async function pageReportTopics(
  repository: D1SecRepository,
  ticker: string,
  cursor: ReturnType<typeof decodePageCursor>,
  limit: number,
  { includeReportBody = true } = {},
) {
  const [index, events, persistedBundles] = await Promise.all([
    repository.listPublicFilingIndex(ticker),
    repository.getCache<EventsPublication>(eventsCacheKey(ticker)).catch(() => null),
    readPersistedTopics(repository, ticker),
  ]);
  const merged = mergeCompanyFilings({ ...index, persistedBundles, fiscalPeriods: new Map(), events: events?.payload.events ?? [] });
  const cursorKey = cursor && { ...cursor, isEarningsReport: cursor.isEarningsReport
    ?? (merged.filings.find(({ filing }) => filing.accessionNumber === cursor.accessionNumber)?.isEarningsReport ?? false) };
  const remaining = cursorKey ? merged.filings.filter(item => compareFilingListKeys(listKey(item), cursorKey) > 0) : merged.filings;
  const selected = remaining.slice(0, limit);
  const last = selected.at(-1);
  const nextCursor = last && remaining.length > limit ? encodePageCursor(listKey(last)) : null;
  const hydrated = (await repository.getPublicFilingsByAccession(ticker, selected.map(item => item.filing.accessionNumber), { includeReportBody })).map(resolvePublishedFiling);
  const byAccession = new Map(hydrated.map(filing => [filing.accessionNumber, filing]));
  const fiscalCandidates = new Map(hydrated.map(filing => [filing.accessionNumber, filing]));
  const rawByAccession = new Map(index.filings.map(filing => [filing.accessionNumber, filing]));
  for (const item of selected) {
    for (const source of item.reportBundle?.sources ?? []) {
      const raw = source.accessionNumber && rawByAccession.get(source.accessionNumber);
      if (raw && !fiscalCandidates.has(raw.accessionNumber)) fiscalCandidates.set(raw.accessionNumber, raw);
    }
  }
  const fiscalPeriods = await readFiscalPeriodsBatch(repository, [...fiscalCandidates.values()]);
  const filings = selected.map(item => {
    const filing = byAccession.get(item.filing.accessionNumber);
    if (!filing) return item;
    const bundle = item.reportBundle;
    const fiscal = filing.analysis?.fiscalPeriod ?? fiscalPeriods?.get(filing.accessionNumber)
      ?? bundle?.sources.map(source => fiscalPeriods?.get(source.accessionNumber ?? "")).find(Boolean) ?? null;
    return {
      ...item,
      fiscalPeriod: fiscal,
      filing: { ...filing, filingDate: item.filing.filingDate, reportDate: filing.reportDate || item.filing.reportDate,
        summary: summaryWithBundle(filing.summary, bundle) },
    };
  });
  return { filings, nextCursor };
}

function summaryWithBundle(summary: SecFilingWithSummary["summary"], bundle: FilingReportBundleMeta | null) {
  return summary && bundle ? {
    ...summary,
    ...(bundle.headline ? { headline: bundle.headline } : {}),
    ...(bundle.overallSignal !== undefined ? { overallSignal: bundle.overallSignal } : {}),
    ...(bundle.highlights?.length ? { highlights: bundle.highlights } : {}),
    ...(bundle.reportText ? { report: bundle.reportText } : {}),
  } : summary;
}

/**
 * A limit is a bound, not a suggestion. Anything unparseable falls back to the default rather than
 * rejecting, which is what this endpoint has always done; anything out of range is clamped, so no
 * caller can widen the page beyond what the backend is willing to serve.
 */
function parseFilingLimit(rawLimit: string | null): number {
  const parsed = Math.trunc(Number(rawLimit ?? ANALYSIS_FILING_PAGE_DEFAULT_LIMIT));
  const requested = Number.isFinite(parsed) && parsed !== 0 ? parsed : ANALYSIS_FILING_PAGE_DEFAULT_LIMIT;
  return Math.min(ANALYSIS_FILING_PAGE_MAX_LIMIT, Math.max(1, requested));
}

export async function getPublicFiling(
  repository: D1SecRepository,
  rawTicker: string,
  rawAccession: string,
  snapshot?: { reportDate: string; reportVersion: string },
  { showReports = true, includeLegacyAnalysis = true } = {},
): Promise<PublicFilingDetail | null> {
  const ticker = normalizeTicker(rawTicker);
  const subjectOrAccession = cleanReportSubject(rawAccession);
  if (!ticker || !subjectOrAccession) return null;
  if (!showReports) {
    if (!cleanSecAccession(subjectOrAccession)) return null;
    const filing = await repository.getPublicFiling(ticker, subjectOrAccession, { hydrateReport: false });
    if (!filing) return null;
    const company = companyFromFiling(filing) ?? await companyFromDirectory(repository, ticker);
    return { apiSchemaVersion: ANALYSIS_API_SCHEMA_VERSION, ticker, company,
      filing: await toPublicFiling(repository, filing, company?.name ?? ticker, {
        resolved: filing, job: null, fiscalPeriod: null,
      }) };
  }
  if (snapshot) {
    const filing = await repository.getReportSnapshot(ticker, subjectOrAccession, snapshot.reportDate, snapshot.reportVersion);
    if (!filing) return null;
    const company = companyFromFiling(filing) ?? await companyFromDirectory(repository, ticker);
    return { apiSchemaVersion: ANALYSIS_API_SCHEMA_VERSION, ticker, company,
      filing: await toPublicFiling(repository, filing, company?.name ?? ticker) };
  }
  const [cachedFeed, alias, directTopicRow] = await Promise.all([
    typeof repository.getCache === "function" ? readCachedSecFeed(repository, ticker) : Promise.resolve(null),
    typeof repository.getCache === "function" && !TOPIC_SUBJECT_RE.test(subjectOrAccession)
      ? repository.getCache<{ topicId?: string; canonicalAccession: string; artifactSubject?: string; periodEnd: string }>(`${QUARTER_ALIAS_PREFIX}${ticker}:${subjectOrAccession}`).then(r => r?.payload ?? null).catch(() => null)
      : Promise.resolve(null),
    typeof repository.getCache === "function" && TOPIC_SUBJECT_RE.test(subjectOrAccession)
      ? repository.getCache<FilingReportBundleMeta>(`${REPORT_TOPIC_PREFIX}${ticker}:${subjectOrAccession}`).then(r => normalizeStoredTopicMeta(r?.payload)).catch(() => null)
      : Promise.resolve(null),
  ]);
  let targetAccession = directTopicRow?.canonicalAccession ?? alias?.canonicalAccession ?? subjectOrAccession;
  let filing = !TOPIC_SUBJECT_RE.test(targetAccession)
    ? ((await repository.getPublicFiling(ticker, targetAccession, { includeLegacyAnalysis }))
        ?? (targetAccession !== subjectOrAccession && !TOPIC_SUBJECT_RE.test(subjectOrAccession)
          ? await repository.getPublicFiling(ticker, subjectOrAccession, { includeLegacyAnalysis })
          : null))
    : null;
  let reportBundle: FilingReportBundleMeta | null = directTopicRow ?? null;
  if (!reportBundle && typeof repository.getCache === "function") {
    const topicId = alias?.topicId ?? (alias?.periodEnd ? `earnings:${alias.periodEnd}` : null);
    if (topicId) {
      reportBundle = normalizeStoredTopicMeta((await repository.getCache<FilingReportBundleMeta>(`${REPORT_TOPIC_PREFIX}${ticker}:${topicId}`).catch(() => null))?.payload);
    }
    const bundlePeriod = alias?.periodEnd ?? (filing?.reportDate ? filing.reportDate.slice(0, 10) : null);
    if (!reportBundle && bundlePeriod) {
      reportBundle = normalizeStoredTopicMeta((await repository.getCache<FilingReportBundleMeta>(`${REPORT_TOPIC_PREFIX}${ticker}:earnings:${bundlePeriod}`).catch(() => null))?.payload)
        ?? normalizeStoredTopicMeta((await repository.getCache<FilingReportBundleMeta>(`${LEGACY_QUARTER_BUNDLE_PREFIX}${ticker}:${bundlePeriod}`).catch(() => null))?.payload);
    }
  }
  if (!reportBundle || !filing) {
    const merged = await getMergedEarningsContext(repository, ticker).catch(() => null);
    const resolvedCanonical = merged?.canonicalByAccession.get(targetAccession) ?? merged?.canonicalByAccession.get(subjectOrAccession);
    if (!filing && resolvedCanonical && !TOPIC_SUBJECT_RE.test(resolvedCanonical)) {
      filing = await repository.getPublicFiling(ticker, resolvedCanonical, { includeLegacyAnalysis });
      targetAccession = resolvedCanonical;
    }
    reportBundle ??= merged?.bundleByAccession.get(targetAccession) ?? merged?.bundleByAccession.get(subjectOrAccession) ?? null;
  }
  const company = cachedFeed?.company ?? (filing ? companyFromFiling(filing) : null) ?? await companyFromDirectory(repository, ticker);
  if (!filing && !reportBundle) return null;
  if (!filing && reportBundle) {
    const latestSource = reportBundle.sources[0];
    const filingDate = reportBundle.updatedAt?.slice(0, 10) ?? latestSource?.filingDate ?? reportBundle.periodEnd;
    const syntheticFiling: SecFilingWithSummary = {
      ticker,
      cik: company?.cik ?? "",
      cikNumber: Number(company?.cik) || 0,
      companyName: company?.name ?? ticker,
      form: latestSource?.form ?? "EVENT",
      filingDate,
      reportDate: reportBundle.periodEnd,
      accessionNumber: reportBundle.canonicalAccession || reportBundle.topicId,
      primaryDocument: "topic.md",
      description: reportBundle.topicKind,
      items: "",
      documentUrl: latestSource?.url ?? "",
      indexUrl: latestSource?.edgarUrl ?? latestSource?.url ?? "",
      summary: {
        ticker,
        form: latestSource?.form ?? "EVENT",
        filingDate,
        accessionNumber: reportBundle.canonicalAccession || reportBundle.topicId,
        headline: reportBundle.headline ?? "",
        bullets: [],
        analystView: "",
        report: reportBundle.reportText ?? undefined,
        overallSignal: reportBundle.overallSignal ?? null,
        highlights: reportBundle.highlights ?? [],
        source: "external",
        generatedAt: reportBundle.updatedAt ?? filingDate,
      },
      analysis: null,
    };
    return {
      apiSchemaVersion: ANALYSIS_API_SCHEMA_VERSION,
      ticker,
      company,
      filing: await toPublicFiling(repository, syntheticFiling, company?.name ?? ticker, {
        resolved: syntheticFiling,
        isEarningsReport: reportBundle.topicKind === "earnings" || reportBundle.sources.length > 0,
        reportBundle,
      }),
    };
  }
  const resolvedFiling = { ...filing!, summary: summaryWithBundle(filing!.summary, reportBundle) };
  return {
    apiSchemaVersion: ANALYSIS_API_SCHEMA_VERSION,
    ticker,
    company,
    filing: await toPublicFiling(repository, resolvedFiling, company?.name ?? ticker, { resolved: resolvedFiling, isEarningsReport: reportBundle ? reportBundle.topicKind === "earnings" : false, reportBundle }),
  };
}

function resolvePublishedFiling(filing: SecFilingWithSummary): SecFilingWithSummary {
  // A report the filing path published is the whole of what a reader sees for this filing, whatever an earlier run left.
  if (filing.summary?.generatedBy === "pi"||filing.summary?.generatedBy === "operator") filing = { ...filing, analysis: undefined };
  if (filing.analysis?.publication) {
    const { filing: published, summary } = filing.analysis.publication;
    // A report first published under the earnings release stays on this filing's own row.
    filing = { ...(published.accessionNumber === filing.accessionNumber ? published : filing), summary, analysis: filing.analysis };
  }
  return filing;
}

async function toPublicFiling(
  repository: D1SecRepository,
  rawFiling: SecFilingWithSummary,
  companyName: string,
  prefetched?: { resolved?: SecFilingWithSummary; job?: JobSummary | null; fiscalPeriod?: SecFiscalPeriod | null; isEarningsReport?: boolean; reportBundle?: FilingReportBundleMeta | null },
): Promise<PublicSecFiling> {
  const jobAccession = rawFiling.accessionNumber;
  const filing = prefetched?.resolved ?? resolvePublishedFiling(rawFiling);
  const job = prefetched && "job" in prefetched && prefetched.job !== undefined
    ? prefetched.job
    : await readJobSummary(repository, filing.ticker, jobAccession);
  const report = filing.analysis;
  /**
   * Unchanged mapping — existing readers branch on these four values. It describes the *published
   * report*: a report that exists is complete or partial according to its own verification status,
   * and one that does not is `processing` while a run is in flight, `not_collected` otherwise.
   * `not_collected` covering a failed run is exactly why `analysisRun` below exists; the failure is
   * reported there rather than by quietly redefining this field.
   */
  const analysisStatus: PublicAnalysisStatus = report
    ? report.dataQuality.verificationStatus === "verified" && report.dataQuality.analysisStatus !== "partial" ? "complete" : "partial"
    : job?.status === "queued" || job?.status === "running" ? "processing" : "not_collected";
  const { analysisSchemaVersion, contentRevision } = splitReportVersion(report?.reportVersion ?? null);
  const fiscalPeriod = report?.fiscalPeriod !== undefined
    ? report.fiscalPeriod
    : prefetched && "fiscalPeriod" in prefetched && prefetched.fiscalPeriod !== undefined
      ? prefetched.fiscalPeriod
      : typeof repository.getCache === "function" ? await readFiscalPeriod(repository, filing) : null;
  return {
    fiscalPeriod,
    ...(prefetched?.isEarningsReport !== undefined ? { isEarningsReport: prefetched.isEarningsReport } : {}),
    ...(prefetched?.reportBundle ? { reportBundle: prefetched.reportBundle } : {}),
    accessionNumber: filing.accessionNumber,
    ticker: filing.ticker,
    companyName,
    form: filing.form,
    filingDate: filing.filingDate,
    reportDate: filing.reportDate,
    description: filing.description,
    summary: filing.summary,
    analysis: report,
    analysisStatus,
    reportVersion: report?.reportVersion ?? null,
    edgarUrl: filing.indexUrl,
    documentUrl: filing.documentUrl,
    provenance: "sec_edgar",
    // The report carries the period it was written for. A summary-only filing — an 8-K, say — has
    // no structured report and therefore no report period; that is a real null, not a gap.
    periodId: report?.periodId ?? null,
    analysisSchemaVersion,
    contentRevision,
    analysisRun: toRunSummary(job),
  };
}

type JobSummary = { status: "queued" | "running" | "complete" | "failed" | null; updatedAt: string | null; errorCode: string | null };

/**
 * Job history is metadata about the run, not the result. A repository that cannot answer reports
 * `unknown` rather than taking a readable filing down with it — but the filing itself, and its
 * published report, still propagate their failures.
 */
async function readJobSummary(repository: D1SecRepository, ticker: string, accessionNumber: string): Promise<JobSummary | null> {
  try {
    return await repository.getLatestAnalysisJobSummary(ticker, accessionNumber);
  } catch {
    return null;
  }
}

async function readJobSummaries(repository: D1SecRepository, ticker: string, accessionNumbers: readonly string[]): Promise<Map<string, JobSummary> | null> {
  if (typeof repository.getLatestAnalysisJobSummaries !== "function") return null;
  try {
    return await repository.getLatestAnalysisJobSummaries(ticker, accessionNumbers);
  } catch {
    return null;
  }
}

async function readFiscalPeriodsBatch(repository: D1SecRepository, filings: readonly SecFilingWithSummary[]): Promise<Map<string, SecFiscalPeriod | null> | null> {
  if (typeof repository.getCaches !== "function") return null;
  const needed = filings.filter(f => f.analysis?.fiscalPeriod === undefined && /^(10-Q|10-K|20-F)(\/A)?$/.test(f.form));
  if (!needed.length) return new Map();
  const cached = await repository.getCaches<SecFiscalPeriod | null>(needed.map(fiscalPeriodKey));
  const out = new Map<string, SecFiscalPeriod | null>();
  for (const filing of needed) {
    const entry = cached.get(fiscalPeriodKey(filing));
    const period = entry?.payload?.periodEnd === filing.reportDate && entry.payload.sourceAccession === filing.accessionNumber ? entry.payload : null;
    out.set(filing.accessionNumber, period);
  }
  return out;
}

function toRunSummary(job: JobSummary | null): AnalysisRunSummary {
  if (!job) return { state: "unknown", updatedAt: null, errorCode: null };
  if (!job.status) return { state: "none", updatedAt: null, errorCode: null };
  const state = job.status === "complete" ? "succeeded" : job.status === "failed" ? "failed" : job.status;
  return { state, updatedAt: job.updatedAt, errorCode: job.errorCode };
}

function companyFromFiling(filing: SecFilingWithSummary): PublicFilingCompany | null {
  if (!filing.companyName || filing.companyName === filing.ticker) return null;
  return { ticker: filing.ticker, name: filing.companyName, cik: filing.cik };
}

async function companyFromDirectory(repository: D1SecRepository, ticker: string): Promise<PublicFilingCompany | null> {
  const name = typeof repository.getCache === "function" ? await companyName(repository, ticker) : null;
  return name ? { ticker, name, cik: "" } : null;
}
