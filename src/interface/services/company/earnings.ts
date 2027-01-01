import { earningsCards } from "../../../agents/research/index.ts";
import {
  D1SecRepository,
  isEarningsFiling,
  readEventsResponse,
  type EventsPublication,
  type PublicFilingDetail,
  type PublicSecFiling,
} from "../../../foundation/sec-filings/index.ts";
import { shownLayers } from "../../../foundation/policy/feature-settings.ts";
import type { Layer } from "../../../foundation/policy/features-contract.ts";
import { ANALYSIS_API_SCHEMA_VERSION } from "../../../lib/common.ts";
import { secArchiveDocumentUrl, secArchiveRoot } from "../../../foundation/sec-archive/sec-sources.ts";
import { readIssuerCalendar, requireTicker } from "../access.ts";

const ACCESSION_RE = /^\d{10}-\d{2}-\d{6}$/;

async function briefs(db: D1Database, ticker: string, enabled: boolean) {
  const events = enabled ? (await readEventsResponse(db, ticker)).events?.events : [];
  return new Map((events ?? []).map(e => [e.id, e]));
}

function filingBrief(event: EventsPublication["events"][number] | undefined): PublicSecFiling["summary"] {
  const s = event?.summary;
  if (!event || !s) return null;
  return {ticker:event.ticker,form:event.form,filingDate:event.filedAt,accessionNumber:event.id,source:"filing",
    headline:s.headline,analystView:s.analystView,generatedAt:s.generatedAt,bullets:s.bullets};
}

type CurrentPubRow = {
  accession_number: string;
  publication_id: string;
  title: string;
  summary: string;
  published_at: string;
  version_number: number;
};

export async function getPublicFilingDigests(
  database: D1Database,
  rawTicker: string,
  _locale: unknown,
  resolvedLayers?: Record<Layer, boolean>,
): Promise<{
  schemaVersion: "filing-digests.v2";
  ticker: string;
  filings: PublicSecFiling[];
  total: number | null;
  checkedAt: string | null;
} | null> {
  try {
    const ticker = requireTicker(rawTicker);
    const layers = resolvedLayers ?? (await shownLayers(database, ticker));
    if (!layers.map) return null;
    const repo = new D1SecRepository(database);
    const [page, total, calendar, pubs] = await Promise.all([
      repo.listPublicFilings(ticker, null, 50),
      repo.countPublicFilings(ticker).catch(() => null),
      readIssuerCalendar(database, ticker, { includeNames: false }),
      layers.filings
        ? database
            .prepare(
              `SELECT c.accession_number, c.publication_id, p.title, p.summary, p.published_at, p.version_number
               FROM research_current_publications c
               JOIN research_publications p ON p.publication_id = c.publication_id
               WHERE c.ticker = ? AND c.skill_id = 'earnings' AND c.accession_number IS NOT NULL`,
            )
            .bind(ticker)
            .all<CurrentPubRow>()
            .then((r) => r.results)
            .catch(() => [] as CurrentPubRow[])
        : Promise.resolve([] as CurrentPubRow[]),
    ]);

    const notices = await briefs(database,ticker,layers.filings);
    const pubByAccession = new Map(pubs.map((p) => [p.accession_number, p]));
    const cards = await earningsCards(database, page.filings.flatMap(f => {
      const pub = pubByAccession.get(f.accessionNumber);
      return pub && isEarningsFiling(f) ? [pub.publication_id] : [];
    }));
    const filings: PublicSecFiling[] = page.filings.map((f) => {
      const pub = pubByAccession.get(f.accessionNumber);
      const edgarUrl = f.indexUrl || secArchiveDocumentUrl(secArchiveRoot(f.cikNumber, f.accessionNumber), `${f.accessionNumber}-index.html`);
      return {
        accessionNumber: f.accessionNumber,
        ticker: f.ticker,
        companyName: f.companyName,
        form: f.form,
        filingDate: f.filingDate,
        acceptedAt: f.acceptedAt,
        reportDate: f.reportDate,
        description: f.description || f.form,
        summary: filingBrief(notices.get(f.accessionNumber)),
        fiscalYearEndMonth: calendar.fiscalYearEndMonth,
        isEarningsReport: notices.get(f.accessionNumber)?.financial ?? isEarningsFiling(f),
        analysisStatus: pub ? "complete" : "not_collected",
        reportVersion: pub ? `v${pub.version_number}` : null,
        publicationId: pub?.publication_id ?? null,
        publicationTitle: pub?.title ?? null,
        publicationSummary: pub?.summary ?? null,
        ...(pub && cards.get(pub.publication_id)),
        publishedAt: pub?.published_at ?? null,
        edgarUrl,
        documentUrl: f.documentUrl,
        provenance: "sec_edgar",
        periodId: null,
        analysisSchemaVersion: null,
        contentRevision: pub ? String(pub.version_number) : null,
        analysisRun: {
          state: pub ? "succeeded" : "none",
          updatedAt: pub?.published_at ?? null,
          errorCode: null,
        },
      };
    });

    return {
      schemaVersion: "filing-digests.v2",
      ticker,
      filings,
      total,
      checkedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export async function getPublicFilingDetail(
  database: D1Database,
  rawTicker: string,
  accession: string,
  resolvedLayers?: Record<Layer, boolean>,
): Promise<PublicFilingDetail | null> {
  if (!ACCESSION_RE.test(accession)) return null;
  const ticker = requireTicker(rawTicker);
  const layers = resolvedLayers ?? (await shownLayers(database, ticker));
  if (!layers.map) return null;
  const repo = new D1SecRepository(database);
  const [filing, calendar, pub] = await Promise.all([
    repo.getPublicFiling(ticker, accession),
    readIssuerCalendar(database, ticker, { includeNames: false }),
    layers.filings
      ? database
          .prepare(
            `SELECT c.accession_number, c.publication_id, p.title, p.summary, p.published_at, p.version_number
             FROM research_current_publications c
             JOIN research_publications p ON p.publication_id = c.publication_id
             WHERE c.ticker = ? AND c.skill_id = 'earnings' AND c.accession_number = ?
             LIMIT 1`,
          )
          .bind(ticker, accession)
          .first<CurrentPubRow>()
          .catch(() => null)
      : Promise.resolve(null),
  ]);
  if (!filing) return null;
  const notice = (await briefs(database,ticker,layers.filings)).get(accession);
  const card = pub && isEarningsFiling(filing)
    ? (await earningsCards(database, [pub.publication_id])).get(pub.publication_id) : undefined;
  const edgarUrl = filing.indexUrl || secArchiveDocumentUrl(secArchiveRoot(filing.cikNumber, filing.accessionNumber), `${filing.accessionNumber}-index.html`);
  return {
    apiSchemaVersion: ANALYSIS_API_SCHEMA_VERSION,
    ticker,
    company: { ticker, name: calendar.name || filing.companyName || ticker, cik: filing.cik },
    reportAvailable: Boolean(pub),
    publicationId: pub?.publication_id ?? null,
    filing: {
      accessionNumber: filing.accessionNumber,
      ticker: filing.ticker,
      companyName: filing.companyName,
      form: filing.form,
      filingDate: filing.filingDate,
      acceptedAt: filing.acceptedAt,
      reportDate: filing.reportDate,
      description: filing.description || filing.form,
      summary: filingBrief(notice),
      fiscalYearEndMonth: calendar.fiscalYearEndMonth,
      isEarningsReport: notice?.financial ?? isEarningsFiling(filing),
      analysisStatus: pub ? "complete" : "not_collected",
      reportVersion: pub ? `v${pub.version_number}` : null,
      publicationId: pub?.publication_id ?? null,
      publicationTitle: pub?.title ?? null,
      publicationSummary: pub?.summary ?? null,
      ...card,
      publishedAt: pub?.published_at ?? null,
      edgarUrl,
      documentUrl: filing.documentUrl,
      provenance: "sec_edgar",
      periodId: null,
      analysisSchemaVersion: null,
      contentRevision: pub ? String(pub.version_number) : null,
      analysisRun: {
        state: pub ? "succeeded" : "none",
        updatedAt: pub?.published_at ?? null,
        errorCode: null,
      },
    },
  };
}

export async function getPublicEvents(
  database: D1Database,
  rawTicker: string,
): Promise<{ events: EventsPublication | null; checkedAt: string | null }> {
  const ticker = requireTicker(rawTicker);
  const res = await readEventsResponse(database, ticker).catch(() => null);
  return {
    events: res?.events ?? null,
    checkedAt: res?.events?.checkedAt ?? null,
  };
}
