import {
  D1SecRepository,
  getAbsorbedEarningsAccessions,
  getPublicFiling,
  getPublicFilingPage,
  listFilingArtifactEditions,
  readEnrichedFilingArtifact,
  readEnrichedFilingArtifactEdition,
  readEventsPublication,
  readEventsResponse,
  trimEventsForRail,
  type EventsPublication,
  type EventsResponse,
  type PublicFilingDetail,
  type PublicFilingDigestPage,
  type PublicFilingPage,
} from "../../../agents/company/earnings/index.ts";
import type { Layer } from "../../../foundation/policy/features-contract.ts";
import { artifactId, type ArtifactStoreEnv } from "../../../foundation/publishing/artifact/store.ts";
import type { PublishedArtifact } from "../../../foundation/publishing/artifact-contract.ts";
import type { Locale } from "../../../lib/locale.ts";
import { digestFiling, REPORT_SUBJECT } from "../../support/filing-digest.ts";
import type { InterfaceReadEnv, InterfaceResult } from "../../types.ts";
import {
  isFeatureHidden,
  readIssuerCalendar,
  requireTicker,
  resolveCompanyLayers,
  translateResource,
  withFilingImpactTranslations,
  withoutSummary,
} from "../access.ts";

export async function getRawFilingsPage(
  database: D1Database,
  rawTicker: string,
  locale: Locale | null,
  options: { cursor?: string | null; limit?: string | null; layers?: Record<Layer, boolean>; includeReportBody?: boolean; includeNames?: boolean } = {},
): Promise<InterfaceResult<PublicFilingPage & { ticker: string; checkedAt?: string | null; total?: number | null }> | null> {
  const ticker = requireTicker(rawTicker);
  const layers = options.layers ?? await resolveCompanyLayers(database, ticker);
  if (!layers.map) return null;
  const showReports = !(await isFeatureHidden(database, ticker, layers, "filings", rawTicker));
  const repository = new D1SecRepository(database);
  const [page, calendar] = await Promise.all([
    getPublicFilingPage(
      repository,
      rawTicker,
      options.cursor ?? null,
      options.limit ?? null,
      { showReports, includeReportBody: options.includeReportBody ?? true },
    ),
    readIssuerCalendar(database, ticker, { includeNames: options.includeNames }),
  ]);
  const filings = showReports
    ? await translateResource(database, locale, "filings", rawTicker, page.filings)
    : page.filings.map(withoutSummary);
  return {
    payload: {
      ...page,
      filings: filings.map(f => ({ ...f, fiscalYearEndMonth: calendar.fiscalYearEndMonth })),
    },
    cachePolicy: showReports ? "cacheable" : "no-store",
  };
}

export async function getPublicFilingDigests(
  database: D1Database,
  ticker: string,
  locale: Locale | null,
  resolvedLayers?: Record<Layer, boolean>,
): Promise<PublicFilingDigestPage | null> {
  try {
    const raw = await getRawFilingsPage(database, ticker, locale, {
      limit: "50",
      layers: resolvedLayers,
      includeReportBody: false,
      includeNames: false,
    });
    if (!raw) return null;
    const page = raw.payload;
    if (page.ticker !== ticker || !Array.isArray(page.filings)) return null;
    const filings = page.filings
      .filter(f => f && f.ticker === ticker && REPORT_SUBJECT.test(f.accessionNumber))
      .map(f => digestFiling(f, locale ?? "en"));
    return {
      schemaVersion: "filing-digests.v1",
      ticker,
      filings,
      total: page.total ?? null,
      checkedAt: page.checkedAt ?? null,
    };
  } catch {
    return null;
  }
}

export async function getRawFilingDetail(
  env: InterfaceReadEnv,
  rawTicker: string,
  accession: string,
  locale: Locale | null,
  options: {
    reportVersion?: string | null;
    reportDate?: string | null;
    artifactVersion?: string | null;
    artifactHash?: string | null;
    includeImpact?: boolean;
    includeNames?: boolean;
    layers?: Record<Layer, boolean>;
  } = {},
): Promise<InterfaceResult<PublicFilingDetail> | "invalid_edition" | null> {
  const database = env.DB!;
  const ticker = requireTicker(rawTicker);
  const layers = options.layers ?? await resolveCompanyLayers(database, ticker);
  if (!layers.map) return null;
  const showReports = !(await isFeatureHidden(database, ticker, layers, "filings", rawTicker));
  const hasSnapshot = options.reportVersion !== undefined && options.reportVersion !== null
    || options.reportDate !== undefined && options.reportDate !== null;
  const edition = options.artifactVersion ?? null;
  const editionHash = options.artifactHash ?? null;
  const exactEdition = edition !== null || editionHash !== null;
  if (exactEdition && (!edition || !/^[1-9]\d{0,8}$/.test(edition) || !editionHash || !/^[0-9a-f]{64}$/.test(editionHash))) {
    return "invalid_edition";
  }
  const repository = new D1SecRepository(database);
  const [rawDetail, calendar] = await Promise.all([
    getPublicFiling(
      repository,
      rawTicker,
      accession,
      hasSnapshot ? { reportVersion: options.reportVersion ?? "", reportDate: options.reportDate ?? "" } : undefined,
      { showReports, includeLegacyAnalysis: hasSnapshot },
    ),
    readIssuerCalendar(database, ticker, { includeNames: options.includeNames }),
  ]);
  if (!rawDetail) return null;
  let detail = rawDetail;
  const { fiscalYearEndMonth } = calendar;
  if (!showReports) {
    return {
      payload: { ...detail, artifact: null, artifactVersions: [], filing: { ...withoutSummary(detail.filing), fiscalYearEndMonth } },
      cachePolicy: "no-store",
    };
  }
  const primarySubject = detail.filing.reportBundle?.artifactSubject ?? detail.filing.accessionNumber;
  const candidateSubjects = [...new Set([
    detail.filing.reportBundle?.artifactSubject,
    detail.filing.reportBundle?.topicId,
    detail.filing.reportBundle?.canonicalAccession,
    detail.filing.accessionNumber,
    ...(detail.filing.reportBundle?.sources ?? []).map(s => s.accessionNumber),
  ].filter((s): s is string => typeof s === "string" && s.length > 0))];
  const storeEnv = env as unknown as ArtifactStoreEnv;
  const includeImpact = options.includeImpact !== false;

  const resolveArtifact = async (): Promise<PublishedArtifact | null> => {
    if (exactEdition) {
      for (const subject of candidateSubjects) {
        const candidate = await readEnrichedFilingArtifactEdition(
          storeEnv,
          artifactId("filing-report", detail.ticker, subject),
          Number(edition),
          locale,
          { requirePublicationProof: true, includeImpact },
        );
        if (candidate && (candidate.sourceHash ?? candidate.hash) === editionHash) {
          return candidate;
        }
      }
      return null;
    }
    if (!hasSnapshot) {
      return (await readEnrichedFilingArtifact(storeEnv, "filing-report", detail.ticker, primarySubject, locale, { includeImpact }))
        ?? (primarySubject !== detail.filing.accessionNumber
          ? await readEnrichedFilingArtifact(storeEnv, "filing-report", detail.ticker, detail.filing.accessionNumber, locale, { includeImpact })
          : null);
    }
    return null;
  };

  const [report, artifactResolved, rawVersions] = await Promise.all([
    translateResource(
      database,
      locale,
      "filing",
      rawTicker,
      { summary: detail.filing.summary, analysis: detail.filing.analysis, reportBundle: detail.filing.reportBundle },
      detail.filing.accessionNumber,
    ),
    resolveArtifact(),
    listFilingArtifactEditions(storeEnv, detail.ticker, candidateSubjects, { requirePublicationProof: true }).catch(() => []),
  ]);
  if (exactEdition && !artifactResolved) return "invalid_edition";
  const artifact = artifactResolved;
  let filingPayload = {
    ...detail.filing,
    summary: report.summary,
    analysis: report.analysis,
    ...(report.reportBundle ? { reportBundle: report.reportBundle } : {}),
    fiscalYearEndMonth,
  };
  // Legacy pre-artifact periodic filings still read sec_published_reports only when no artifact exists.
  if (!artifact && !hasSnapshot && /^(10-K|10-Q|20-F|40-F)/.test(detail.filing.form)) {
    const legacy = await getPublicFiling(repository, rawTicker, accession, undefined, { showReports, includeLegacyAnalysis: true });
    if (legacy?.filing.analysis) {
      const legacyTranslated = await translateResource(
        database,
        locale,
        "filing",
        rawTicker,
        { summary: legacy.filing.summary, analysis: legacy.filing.analysis, reportBundle: legacy.filing.reportBundle },
        legacy.filing.accessionNumber,
      );
      detail = legacy;
      filingPayload = {
        ...legacy.filing,
        summary: legacyTranslated.summary,
        analysis: legacyTranslated.analysis,
        ...(legacyTranslated.reportBundle ? { reportBundle: legacyTranslated.reportBundle } : {}),
        fiscalYearEndMonth,
      };
    }
  } else if (artifact && filingPayload.analysisStatus === "not_collected") {
    filingPayload = { ...filingPayload, analysisStatus: "complete" };
  }
  let currentKey: string | null = null;
  if (!exactEdition && artifact) {
    currentKey = `${artifact.subject}:${artifact.version}:${artifact.sourceHash ?? artifact.hash}`;
  } else {
    for (const subject of candidateSubjects) {
      const head = rawVersions.find(v => v.subject === subject && v.isCurrent);
      if (head) {
        currentKey = `${head.subject}:${head.version}:${head.hash}`;
        break;
      }
    }
  }
  const artifactVersions = rawVersions
    .map(v => ({ ...v, isCurrent: currentKey === `${v.subject}:${v.version}:${v.hash}` }))
    .sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent) || b.publishedAt.localeCompare(a.publishedAt) || b.version - a.version);
  const localizedArtifact = artifact && includeImpact ? await withFilingImpactTranslations(database, artifact, locale) : artifact;
  return {
    payload: {
      ...detail,
      artifact: localizedArtifact,
      artifactVersions,
      filing: filingPayload,
    },
    cachePolicy: localizedArtifact && !artifactSettled(localizedArtifact) ? "no-store" : "cacheable",
  };
}

const artifactSettled = (artifact: PublishedArtifact) => !artifact.translation || artifact.translation.status === "ready";

export async function getPublicFilingDetail(
  env: InterfaceReadEnv,
  ticker: string,
  accession: string,
  locale: Locale | null,
  options: {
    reportVersion?: string | null;
    reportDate?: string | null;
    artifactVersion?: string | null;
    artifactHash?: string | null;
    includeImpact?: boolean;
    layers?: Record<Layer, boolean>;
  } = {},
): Promise<{ detail: PublicFilingDetail; cacheable: boolean } | null> {
  if (!REPORT_SUBJECT.test(accession)) return null;
  const result = await getRawFilingDetail(env, ticker, accession, locale, { ...options, includeNames: false });
  if (!result || result === "invalid_edition") return null;
  const detail = result.payload;
  if (detail.ticker !== ticker || detail.filing?.ticker !== ticker) return null;
  const artifact = detail.artifact && typeof detail.artifact.html === "string" && typeof detail.artifact.css === "string"
    ? detail.artifact
    : null;
  const normalized: PublicFilingDetail = {
    apiSchemaVersion: detail.apiSchemaVersion,
    ticker,
    company: detail.company ? { ticker: detail.company.ticker, name: detail.company.name, cik: detail.company.cik } : null,
    filing: detail.filing,
    artifact,
    artifactVersions: detail.artifactVersions ?? [],
  };
  const cacheable = !normalized.artifact || artifactSettled(normalized.artifact);
  return { detail: normalized, cacheable };
}

export async function getRawEvents(
  database: D1Database,
  rawTicker: string,
  locale: Locale | null,
  resolvedLayers?: Record<Layer, boolean>,
): Promise<InterfaceResult<EventsResponse> | null> {
  const ticker = requireTicker(rawTicker);
  const layers = resolvedLayers ?? await resolveCompanyLayers(database, ticker);
  if (!layers.map) return null;
  const hidden = await isFeatureHidden(database, ticker, layers, "filings", rawTicker);
  const [payload, absorbed] = await Promise.all([
    readEventsResponse(database, rawTicker, { hidden }),
    hidden ? Promise.resolve(null) : getAbsorbedEarningsAccessions(new D1SecRepository(database), rawTicker).catch(() => null),
  ]);
  if (payload.events?.events.length && absorbed?.size) {
    payload.events = {
      ...payload.events,
      events: payload.events.events.filter(e => !absorbed.has(e.id)),
    };
  }
  payload.events = await translateResource(database, locale, "events", rawTicker, payload.events);
  return {
    payload,
    cachePolicy: payload.status === "ready" ? "cacheable" : "no-store",
  };
}

export async function getPublicEvents(
  database: D1Database,
  ticker: string,
  locale: Locale | null,
  resolvedLayers?: Record<Layer, boolean>,
): Promise<EventsPublication | null> {
  try {
    const raw = await getRawEvents(database, ticker, locale, resolvedLayers);
    if (!raw || raw.payload.status !== "ready") return null;
    const parsed = readEventsPublication(raw.payload.events, ticker);
    return parsed ? trimEventsForRail(parsed) : null;
  } catch {
    return null;
  }
}
