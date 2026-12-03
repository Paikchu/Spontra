import {
  D1SecRepository,
  getMergedEarningsContext,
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
  options: { cursor?: string | null; limit?: string | null } = {},
): Promise<InterfaceResult<PublicFilingPage & { ticker: string; checkedAt?: string | null; total?: number | null }> | null> {
  const ticker = requireTicker(rawTicker);
  const layers = await resolveCompanyLayers(database, ticker);
  if (!layers.map) return null;
  const showReports = !(await isFeatureHidden(database, ticker, layers, "filings", rawTicker));
  const page = await getPublicFilingPage(
    new D1SecRepository(database),
    rawTicker,
    options.cursor ?? null,
    options.limit ?? null,
    { showReports },
  );
  const filings = showReports
    ? await translateResource(database, locale, "filings", rawTicker, page.filings)
    : page.filings.map(withoutSummary);
  const calendar = await readIssuerCalendar(database, page.ticker);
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
): Promise<PublicFilingDigestPage | null> {
  try {
    const raw = await getRawFilingsPage(database, ticker, locale, { limit: "50" });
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
  } = {},
): Promise<InterfaceResult<PublicFilingDetail> | "invalid_edition" | null> {
  const database = env.DB!;
  const ticker = requireTicker(rawTicker);
  const layers = await resolveCompanyLayers(database, ticker);
  if (!layers.map) return null;
  const showReports = !(await isFeatureHidden(database, ticker, layers, "filings", rawTicker));
  const hasSnapshot = options.reportVersion !== undefined && options.reportVersion !== null
    || options.reportDate !== undefined && options.reportDate !== null;
  const detail = await getPublicFiling(
    new D1SecRepository(database),
    rawTicker,
    accession,
    hasSnapshot ? { reportVersion: options.reportVersion ?? "", reportDate: options.reportDate ?? "" } : undefined,
    { showReports },
  );
  if (!detail) return null;
  const { fiscalYearEndMonth } = await readIssuerCalendar(database, detail.ticker);
  if (!showReports) {
    return {
      payload: { ...detail, artifact: null, artifactVersions: [], filing: { ...withoutSummary(detail.filing), fiscalYearEndMonth } },
      cachePolicy: "no-store",
    };
  }
  const report = await translateResource(
    database,
    locale,
    "filing",
    rawTicker,
    { summary: detail.filing.summary, analysis: detail.filing.analysis, reportBundle: detail.filing.reportBundle },
    detail.filing.accessionNumber,
  );
  const edition = options.artifactVersion ?? null;
  const editionHash = options.artifactHash ?? null;
  const exactEdition = edition !== null || editionHash !== null;
  if (exactEdition && (!edition || !/^[1-9]\d{0,8}$/.test(edition) || !editionHash || !/^[0-9a-f]{64}$/.test(editionHash))) {
    return "invalid_edition";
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
  let artifact: PublishedArtifact | null = null;
  if (exactEdition) {
    for (const subject of candidateSubjects) {
      const candidate = await readEnrichedFilingArtifactEdition(
        storeEnv,
        artifactId("filing-report", detail.ticker, subject),
        Number(edition),
        locale,
        { requirePublicationProof: true },
      );
      if (candidate && (candidate.sourceHash ?? candidate.hash) === editionHash) {
        artifact = candidate;
        break;
      }
    }
    if (!artifact) return "invalid_edition";
  } else if (!hasSnapshot) {
    artifact = (await readEnrichedFilingArtifact(storeEnv, "filing-report", detail.ticker, primarySubject, locale))
      ?? (primarySubject !== detail.filing.accessionNumber
        ? await readEnrichedFilingArtifact(storeEnv, "filing-report", detail.ticker, detail.filing.accessionNumber, locale)
        : null);
  }
  const rawVersions = await listFilingArtifactEditions(storeEnv, detail.ticker, candidateSubjects, { requirePublicationProof: true }).catch(() => []);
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
  const localizedArtifact = artifact ? await withFilingImpactTranslations(database, artifact, locale) : null;
  return {
    payload: {
      ...detail,
      artifact: localizedArtifact,
      artifactVersions,
      filing: {
        ...detail.filing,
        summary: report.summary,
        analysis: report.analysis,
        ...(report.reportBundle ? { reportBundle: report.reportBundle } : {}),
        fiscalYearEndMonth,
      },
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
  } = {},
): Promise<{ detail: PublicFilingDetail; cacheable: boolean } | null> {
  if (!REPORT_SUBJECT.test(accession)) return null;
  const result = await getRawFilingDetail(env, ticker, accession, locale, options);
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
): Promise<InterfaceResult<EventsResponse> | null> {
  const ticker = requireTicker(rawTicker);
  const layers = await resolveCompanyLayers(database, ticker);
  if (!layers.map) return null;
  const payload = await readEventsResponse(database, rawTicker, {
    hidden: await isFeatureHidden(database, ticker, layers, "filings", rawTicker),
  });
  if (payload.events?.events.length) {
    const merged = await getMergedEarningsContext(new D1SecRepository(database), rawTicker).catch(() => null);
    if (merged?.absorbedAccessions.size) {
      payload.events = {
        ...payload.events,
        events: payload.events.events.filter(e => !merged.absorbedAccessions.has(e.id)),
      };
    }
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
): Promise<EventsPublication | null> {
  try {
    const raw = await getRawEvents(database, ticker, locale);
    if (!raw || raw.payload.status !== "ready") return null;
    const parsed = readEventsPublication(raw.payload.events, ticker);
    return parsed ? trimEventsForRail(parsed) : null;
  } catch {
    return null;
  }
}
