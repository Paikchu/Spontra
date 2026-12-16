import { D1CacheStore, type SecCacheRecord } from "../../../../foundation/storage/sec-cache.ts";
import { SecAnalysisJobRepository } from "./d1-jobs.ts";
import { SecMemoryRepository } from "./d1-memory.ts";
import type { D1Like, D1ResultStatement } from "../../../../foundation/storage/d1-support.ts";
import { publicationOutboxInserts } from "../../../../foundation/publishing/publication/publish.ts";
export { SEC_ANALYSIS_JOB_LEASE_MS } from "./d1-jobs.ts";

import type { SecFiling, SecFilingSummary, SecFilingWithSummary } from "./sec.ts";
import { decodePageCursor, encodePageCursor } from "./config.ts";

export type PublicFilingPage = {
  filings: SecFilingWithSummary[];
  nextCursor: string | null;
};

type PublicFilingRow = {
  filingId: string;
  ticker: string;
  accessionNumber: string;
  cik: string;
  form: string;
  filingDate: string;
  reportDate: string;
  documentUrl: string;
  indexUrl: string;
  companyName?: string | null;
  sortDate?: string;
  acceptedAt?: string;
  items?: string;
};

const filingColumns = `f.filing_id AS filingId, f.ticker, f.accession_number AS accessionNumber, f.cik, f.form,
  f.filing_date AS filingDate, f.accepted_at AS acceptedAt, f.items, f.report_date AS reportDate,
  f.document_url AS documentUrl, f.index_url AS indexUrl`;

function filingFromRow(row: PublicFilingRow): SecFilingWithSummary {
  return {
    ticker: row.ticker,
    cik: row.cik,
    cikNumber: Number(row.cik.replace(/\D/g, "")) || 0,
    companyName: row.companyName ?? row.ticker,
    form: row.form,
    filingDate: row.filingDate,
    reportDate: row.reportDate,
    accessionNumber: row.accessionNumber,
    primaryDocument: row.documentUrl.split("/").at(-1) ?? "",
    description: row.form,
    items: row.items ?? "",
    ...(row.acceptedAt ? { acceptedAt: row.acceptedAt } : {}),
    documentUrl: row.documentUrl,
    indexUrl: row.indexUrl,
    summary: null,
  };
}

/** A published report or 8-K summary, announced in the same batch: the event rail attaches the summary to its filing. */
function reportPublished(database: D1Like, summary: SecFilingSummary, accessionOnly = false) {
  return publicationOutboxInserts({ type: "report.published", ticker: summary.ticker, detail: { form: summary.form, accession: summary.accessionNumber, ...(accessionOnly ? {mode:"accession-only" as const} : {}) } }, summary.generatedAt)
    .map(({ sql, values }) => database.prepare(sql).bind(...values));
}

/** The filing list's row for one filing, as SQL and values, so a caller can commit it with its own statements. */
export function filingIndexInsert(filing: SecFiling): { sql: string; values: unknown[] } {
  return { sql: `
      INSERT INTO sec_filings (
        filing_id, ticker, accession_number, cik, form, filing_date, report_date,
        document_url, index_url, accepted_at, items, parser_version, ingest_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sec-structure.v1', 'indexed')
      ON CONFLICT(filing_id) DO UPDATE SET
        ticker = excluded.ticker, accession_number = excluded.accession_number,
        cik = excluded.cik, form = excluded.form, filing_date = excluded.filing_date,
        report_date = excluded.report_date, document_url = excluded.document_url,
        index_url = excluded.index_url, accepted_at = COALESCE(excluded.accepted_at, sec_filings.accepted_at),
        items = COALESCE(NULLIF(excluded.items, ''),sec_filings.items), ingest_status = CASE
          WHEN sec_filings.ingest_status = 'analyzed' THEN sec_filings.ingest_status
          ELSE excluded.ingest_status END
    `, values: [filing.accessionNumber, filing.ticker, filing.accessionNumber, filing.cik,
      filing.form, filing.filingDate, filing.reportDate, filing.documentUrl, filing.indexUrl, filing.acceptedAt ?? null, filing.items ?? ""] };
}

export class D1SecRepository {
  private readonly database: D1Like;
  private readonly cache: D1CacheStore;
  private readonly jobs: SecAnalysisJobRepository;
  private readonly memory: SecMemoryRepository;

  constructor(database: D1Like) {
    this.database = database;
    this.cache = new D1CacheStore(database);
    this.jobs = new SecAnalysisJobRepository(database);
    this.memory = new SecMemoryRepository(database);
  }

  getCache<T>(key: string): Promise<SecCacheRecord<T> | null> {
    return this.cache.getCache<T>(key);
  }

  listCacheByPrefix<T>(prefix: string): Promise<Array<{ cacheKey: string; payload: T; fetchedAt: string }>> {
    return this.cache.listCacheByPrefix<T>(prefix);
  }

  /** Batch read of cache entries by exact key, avoiding per-row queries on list pages. */
  getCaches<T>(keys: readonly string[]): Promise<Map<string, SecCacheRecord<T>>> {
    return this.cache.getCaches<T>(keys);
  }

  setCache<T>(key: string, payload: T, fetchedAt: string): Promise<void> {
    return this.cache.setCache<T>(key, payload, fetchedAt);
  }

  async getSummary(ticker: string, accessionNumber: string): Promise<SecFilingSummary | null> {
    const row = await this.database.prepare(`
      SELECT payload
      FROM sec_filing_summaries
      WHERE ticker = ? AND accession_number = ?
    `).bind(ticker, accessionNumber).first<{ payload: string }>();
    if (!row) return null;
    try {
      return JSON.parse(row.payload) as SecFilingSummary;
    } catch {
      return null;
    }
  }

  /** The statements that publish a summary and announce it, for a caller committing them with its own. */
  summaryStatements(filing: Pick<SecFiling, "ticker" | "accessionNumber" | "form">, summary: SecFilingSummary, also: D1ResultStatement[] = [], accessionOnly = false): D1ResultStatement[] {
    if (summary.ticker !== filing.ticker || summary.accessionNumber !== filing.accessionNumber || summary.form !== filing.form) {
      throw new Error("SEC summary does not match the filing it is being published against");
    }
    return [
      this.database.prepare(`
        INSERT INTO sec_filing_summaries (ticker, accession_number, generated_at, payload)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(ticker, accession_number) DO UPDATE SET
          generated_at = excluded.generated_at,
          payload = excluded.payload
      `).bind(summary.ticker, summary.accessionNumber, summary.generatedAt, JSON.stringify(summary)),
      ...also,
      ...reportPublished(this.database, summary,accessionOnly),
    ];
  }

  async upsertFilingIndex(filing: SecFiling): Promise<void> {
    const { sql, values } = filingIndexInsert(filing);
    await this.database.prepare(sql).bind(...values).run();
  }

  upsertAnalysisJob(...args: Parameters<SecAnalysisJobRepository["upsertAnalysisJob"]>) {
    return this.jobs.upsertAnalysisJob(...args);
  }

  getLatestAnalysisJobSummary(...args: Parameters<SecAnalysisJobRepository["getLatestAnalysisJobSummary"]>) {
    return this.jobs.getLatestAnalysisJobSummary(...args);
  }

  getLatestAnalysisJobSummaries(...args: Parameters<SecAnalysisJobRepository["getLatestAnalysisJobSummaries"]>) {
    return this.jobs.getLatestAnalysisJobSummaries(...args);
  }

  async listPublicFilings(rawTicker: string, rawCursor: string | null, rawLimit = 20, { hydrateReport = true, includeReportBody = true } = {}): Promise<PublicFilingPage> {
    const ticker = rawTicker.trim().toUpperCase();
    const limit = Math.min(50, Math.max(1, Math.trunc(rawLimit) || 20));
    const cursor = decodePageCursor(rawCursor);
    const where = cursor
      ? "WHERE ticker = ? AND (filing_date < ? OR (filing_date = ? AND accession_number < ?))"
      : "WHERE ticker = ?";
    const values = cursor
      ? [ticker, cursor.filingDate, cursor.filingDate, cursor.accessionNumber, limit + 1]
      : [ticker, limit + 1];
    const rows = await this.database.prepare(`
      SELECT filing_id AS filingId, ticker, accession_number AS accessionNumber, cik, form,
        filing_date AS filingDate, accepted_at AS acceptedAt, items, report_date AS reportDate, document_url AS documentUrl,
        index_url AS indexUrl, filing_date AS sortDate
      FROM sec_filings ${where}
      ORDER BY filing_date DESC, accession_number DESC LIMIT ?
    `).bind(...values).all<PublicFilingRow>();
    const hasMore = rows.results.length > limit;
    const pageRows = rows.results.slice(0, limit);
    const filings = hydrateReport ? await this.hydratePublicFilings(ticker, pageRows, { includeReportBody }) : pageRows.map(filingFromRow);
    const last = pageRows.at(-1);
    return {
      filings,
      nextCursor: hasMore && last ? encodePageCursor({ filingDate: last.sortDate ?? last.filingDate, accessionNumber: last.accessionNumber }) : null,
    };
  }

  /** The grouping index contains only filing fields and report signals. Full reports load after the page is selected. */
  async listPublicFilingIndex(ticker: string) {
    const rows = await this.database.prepare(`
      SELECT ${filingColumns}, coalesce(json_extract(s.payload, '$.eventCategory') = 'earnings_update', 0) AS earningsUpdate,
        (coalesce(trim(json_extract(s.payload, '$.headline')), '') <> ''
         OR coalesce(trim(json_extract(s.payload, '$.report')), '') <> '') AS hasReport
      FROM sec_filings f LEFT JOIN sec_filing_summaries s
        ON s.ticker = f.ticker AND s.accession_number = f.accession_number AND json_valid(s.payload)
      WHERE f.ticker = ? ORDER BY f.filing_date DESC, f.accession_number DESC`).bind(ticker).all<PublicFilingRow & { hasReport: number; earningsUpdate: number }>();
    return {
      filings: rows.results.map(filingFromRow),
      filingSignals: new Map(rows.results.map(row => [row.accessionNumber, { hasReport: !!row.hasReport, earningsUpdate: !!row.earningsUpdate }])),
    };
  }

  async getPublicFilingsByAccession(ticker: string, accessions: readonly string[], { includeReportBody = true } = {}): Promise<SecFilingWithSummary[]> {
    if (!accessions.length) return [];
    const rows = await this.database.prepare(`
      SELECT ${filingColumns} FROM sec_filings f
      WHERE f.ticker = ? AND f.accession_number IN (SELECT value FROM json_each(?))
    `).bind(ticker, JSON.stringify(accessions)).all<PublicFilingRow>();
    return this.hydratePublicFilings(ticker, rows.results, { includeReportBody });
  }

  private async hydratePublicFilings(ticker: string, pageRows: readonly PublicFilingRow[], { includeReportBody = true } = {}): Promise<SecFilingWithSummary[]> {
    if (!pageRows.length) return [];
    const accessions = [...new Set(pageRows.map(row => row.accessionNumber))];
    const accPlaceholders = accessions.map(() => "?").join(", ");
    const summaryRows = await this.database.prepare(`
      SELECT accession_number AS accessionNumber, payload
      FROM sec_filing_summaries
      WHERE ticker = ? AND accession_number IN (${accPlaceholders})
    `).bind(ticker, ...accessions).all<{ accessionNumber: string; payload: string }>();
    const summaries = new Map<string, SecFilingSummary>();
    for (const row of summaryRows.results) {
      try {
        const parsed = JSON.parse(row.payload) as SecFilingSummary;
        if (!includeReportBody && typeof parsed.report === "string" && parsed.report.trim().length > 0) {
          parsed.report = "1";
        }
        summaries.set(row.accessionNumber, parsed);
      } catch { /* skip malformed */ }
    }
    return pageRows.map((row) => ({
      ...filingFromRow(row),
      summary: summaries.get(row.accessionNumber) ?? null,
    }));
  }

  /** Counted on its own so paging pays for it once, on the first page, instead of on every page. */
  async countPublicFilings(rawTicker: string): Promise<number> {
    const row = await this.database.prepare("SELECT COUNT(*) AS count FROM sec_filings WHERE ticker = ?")
      .bind(rawTicker.trim().toUpperCase()).first<{ count: number }>();
    return Number(row?.count ?? 0);
  }

  async getPublicFiling(rawTicker: string, rawAccession: string, { hydrateReport = true } = {}): Promise<SecFilingWithSummary | null> {
    const row = await this.database.prepare(`
      SELECT filing_id AS filingId, ticker, accession_number AS accessionNumber, cik, form,
        filing_date AS filingDate, accepted_at AS acceptedAt, items, report_date AS reportDate, document_url AS documentUrl,
        index_url AS indexUrl
      FROM sec_filings
      WHERE ticker = ? AND accession_number = ?
      LIMIT 1
    `).bind(rawTicker.trim().toUpperCase(), rawAccession).first<PublicFilingRow>();
    if (!row) return null;
    if (!hydrateReport) return filingFromRow(row);
    return {
      ...filingFromRow(row),
      summary: await this.getSummary(row.ticker, row.accessionNumber),
    };
  }

  claimMemoryJob(...args: Parameters<SecMemoryRepository["claimMemoryJob"]>) {
    return this.memory.claimMemoryJob(...args);
  }

  commitMemoryJob(...args: Parameters<SecMemoryRepository["commitMemoryJob"]>) {
    return this.memory.commitMemoryJob(...args);
  }
}
