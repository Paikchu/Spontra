import {
  D1SecRepository,
  getAbsorbedEarningsAccessions,
  getPublicFiling,
  getPublicFilingPage,
  readEventsPublication,
  readEventsResponse,
  trimEventsForRail,
  type EventsPublication,
  type PublicFilingDetail,
  type PublicFilingDigestPage,
} from "../../../agents/company/earnings/index.ts";
import { shownLayers } from "../../../foundation/policy/feature-settings.ts";
import type { Layer } from "../../../foundation/policy/features-contract.ts";
import {
  artifactId,
  listPublishedArtifactEditions,
  readArtifactEdition,
  readPublishedArtifact,
  type ArtifactStoreEnv,
} from "../../../foundation/publishing/artifact/store.ts";
import type { PublishedArtifact } from "../../../foundation/publishing/artifact-contract.ts";
import type { Locale } from "../../../lib/locale.ts";
import { digestFiling, REPORT_SUBJECT } from "../../support/filing-digest.ts";
import type { InterfaceReadEnv } from "../../types.ts";
import {
  readIssuerCalendar,
  requireTicker,
  translateResource,
  withoutSummary,
} from "../access.ts";

export async function getPublicFilingDigests(
  database: D1Database,
  rawTicker: string,
  locale: Locale | null,
  resolvedLayers?: Record<Layer, boolean>,
): Promise<PublicFilingDigestPage | null> {
  try {
    const ticker = requireTicker(rawTicker);
    const layers = resolvedLayers ?? await shownLayers(database, ticker);
    if (!layers.map) return null;
    const showReports = layers.filings;
    const repository = new D1SecRepository(database);
    const [page, calendar] = await Promise.all([
      getPublicFilingPage(repository, rawTicker, null, "50", { showReports, includeReportBody: false }),
      readIssuerCalendar(database, ticker, { includeNames: false }),
    ]);
    if (page.ticker !== ticker || !Array.isArray(page.filings)) return null;
    const localized = showReports
      ? await translateResource(database, locale, "filings", rawTicker, page.filings)
      : page.filings.map(withoutSummary);
    const filings = localized
      .map(f => ({ ...f, fiscalYearEndMonth: calendar.fiscalYearEndMonth }))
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

const artifactSettled = (artifact: PublishedArtifact) => !artifact.translation || artifact.translation.status === "ready";

export async function getPublicFilingDetail(
  env: InterfaceReadEnv,
  rawTicker: string,
  accession: string,
  locale: Locale | null,
  options: {
    artifactVersion?: string | null;
    artifactHash?: string | null;
    layers?: Record<Layer, boolean>;
  } = {},
): Promise<{ detail: PublicFilingDetail; cacheable: boolean } | null> {
  if (!REPORT_SUBJECT.test(accession)) return null;
  const database = env.DB!;
  const ticker = requireTicker(rawTicker);
  const layers = options.layers ?? await shownLayers(database, ticker);
  if (!layers.map) return null;
  const showReports = layers.filings;
  const edition = options.artifactVersion ?? null;
  const editionHash = options.artifactHash ?? null;
  const exactEdition = edition !== null || editionHash !== null;
  if (exactEdition && (!edition || !/^[1-9]\d{0,8}$/.test(edition) || !editionHash || !/^[0-9a-f]{64}$/.test(editionHash))) {
    return null;
  }
  const repository = new D1SecRepository(database);
  const [detail, calendar] = await Promise.all([
    getPublicFiling(repository, rawTicker, accession, { showReports }),
    readIssuerCalendar(database, ticker, { includeNames: false }),
  ]);
  if (!detail || detail.ticker !== ticker || detail.filing?.ticker !== ticker) return null;
  const { fiscalYearEndMonth } = calendar;
  if (!showReports) {
    return {
      detail: {
        apiSchemaVersion: detail.apiSchemaVersion,
        ticker,
        company: detail.company ? { ticker: detail.company.ticker, name: detail.company.name, cik: detail.company.cik } : null,
        filing: { ...withoutSummary(detail.filing), fiscalYearEndMonth },
        artifact: null,
        artifactVersions: [],
      },
      cacheable: false,
    };
  }
  const primarySubject = detail.filing.reportBundle?.artifactSubject ?? detail.filing.accessionNumber;
  const candidateSubjects = [...new Set([
    detail.filing.reportBundle?.artifactSubject,
    detail.filing.reportBundle?.topicId,
    detail.filing.reportBundle?.canonicalAccession,
    ...(detail.filing.reportBundle?.sharedAccessions ?? []),
    detail.filing.accessionNumber,
    ...(detail.filing.reportBundle?.sources ?? []).map(s => s.accessionNumber),
  ].filter((s): s is string => typeof s === "string" && s.length > 0))];
  const storeEnv = env as unknown as ArtifactStoreEnv;

  const resolveArtifact = async (): Promise<PublishedArtifact | null> => {
    if (exactEdition) {
      for (const subject of candidateSubjects) {
        const candidate = await readArtifactEdition(
          storeEnv,
          artifactId("filing-report", detail.ticker, subject),
          Number(edition),
          locale,
          { requirePublicationProof: true },
        );
        if (candidate && (candidate.sourceHash ?? candidate.hash) === editionHash) {
          return candidate;
        }
      }
      return null;
    }
    return (await readPublishedArtifact(storeEnv, "filing-report", detail.ticker, primarySubject, locale))
      ?? (!detail.filing.reportBundle?.sharedAccessions?.length && primarySubject !== detail.filing.accessionNumber
        ? await readPublishedArtifact(storeEnv, "filing-report", detail.ticker, detail.filing.accessionNumber, locale)
        : null);
  };

  const [report, artifact, rawVersions] = await Promise.all([
    translateResource(
      database,
      locale,
      "filing",
      rawTicker,
      { summary: detail.filing.summary, reportBundle: detail.filing.reportBundle },
      detail.filing.reportBundle?.canonicalAccession ?? detail.filing.accessionNumber,
    ),
    resolveArtifact(),
    listPublishedArtifactEditions(storeEnv, "filing-report", detail.ticker, candidateSubjects, { requirePublicationProof: true }).catch(() => []),
  ]);
  if (exactEdition && !artifact) return null;
  const filingPayload = {
    ...detail.filing,
    summary: report.summary,
    ...(report.reportBundle ? { reportBundle: report.reportBundle } : {}),
    ...(artifact && detail.filing.analysisStatus === "not_collected" ? { analysisStatus: "complete" as const } : {}),
    fiscalYearEndMonth,
  };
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
  const normalizedArtifact = artifact && typeof artifact.html === "string" && typeof artifact.css === "string" ? artifact : null;
  return {
    detail: {
      apiSchemaVersion: detail.apiSchemaVersion,
      ticker,
      company: detail.company ? { ticker: detail.company.ticker, name: detail.company.name, cik: detail.company.cik } : null,
      filing: filingPayload,
      artifact: normalizedArtifact,
      artifactVersions,
    },
    cacheable: !normalizedArtifact || artifactSettled(normalizedArtifact),
  };
}

export async function getPublicEvents(
  database: D1Database,
  rawTicker: string,
  locale: Locale | null,
  resolvedLayers?: Record<Layer, boolean>,
): Promise<EventsPublication | null> {
  try {
    const ticker = requireTicker(rawTicker);
    const layers = resolvedLayers ?? await shownLayers(database, ticker);
    if (!layers.map) return null;
    const hidden = !layers.filings;
    const [payload, absorbed] = await Promise.all([
      readEventsResponse(database, rawTicker, { hidden }),
      hidden ? Promise.resolve(null) : getAbsorbedEarningsAccessions(new D1SecRepository(database), rawTicker).catch(() => null),
    ]);
    if (payload.status !== "ready") return null;
    if (payload.events?.events.length && absorbed?.size) {
      payload.events = {
        ...payload.events,
        events: payload.events.events.filter(e => !absorbed.has(e.id)),
      };
    }
    payload.events = await translateResource(database, locale, "events", rawTicker, payload.events);
    const parsed = readEventsPublication(payload.events, ticker);
    return parsed ? trimEventsForRail(parsed) : null;
  } catch {
    return null;
  }
}
