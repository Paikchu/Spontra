import { parseSecReaderReport } from "../sec-reader-schema.ts";
import { SecAnalysisJobRepository } from "./d1-jobs.ts";
import { loadReportContinuity } from "./continuity.ts";
import { inReportingCurrency } from "./history.ts";
import { SecMemoryRepository } from "./d1-memory.ts";
import { parseJson, hashJson, type D1Like, type D1ResultStatement } from "./d1-support.ts";
import { publicationOutboxInserts } from "../../publishing/publication/publish.ts";
export { SEC_ANALYSIS_JOB_LEASE_MS } from "./d1-jobs.ts";

import type { SecFiling, SecFilingSummary, SecFilingWithSummary } from "./sec.ts";
import {
  buildPeriodIdentity,
  SEC_ANALYSIS_PROMPT_VERSION,
  type CompanyMemoryItem,
  type HistoricalObservation,
  type PublishedSecReport,
  type SecHistorySnapshot,
} from "./analysis.ts";
import { buildCompanyMemorySummary } from "./memory.ts";
import type { SecAnalysisArtifact, SecAnalysisContext, SecCacheRecord, SecRepository } from "./types.ts";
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
    analysis: null,
  };
}

/** A published report or 8-K summary, announced in the same batch: the event rail attaches the summary to its filing. */
function reportPublished(database: D1Like, summary: SecFilingSummary) {
  return publicationOutboxInserts({ type: "report.published", ticker: summary.ticker, detail: { form: summary.form, accession: summary.accessionNumber } }, summary.generatedAt)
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

export class D1SecRepository implements SecRepository {
  private readonly database: D1Like;
  private readonly jobs: SecAnalysisJobRepository;
  private readonly memory: SecMemoryRepository;

  constructor(database: D1Like) {
    this.database = database;
    this.jobs = new SecAnalysisJobRepository(database);
    this.memory = new SecMemoryRepository(database);
  }

  async getCache<T>(key: string): Promise<SecCacheRecord<T> | null> {
    const row = await this.database.prepare(`
      SELECT payload, fetched_at AS fetchedAt
      FROM sec_cache
      WHERE cache_key = ?
    `).bind(key).first<{ payload: string; fetchedAt: string }>();
    if (!row) return null;
    try {
      return { payload: JSON.parse(row.payload) as T, fetchedAt: row.fetchedAt };
    } catch {
      return null;
    }
  }

  async listCacheByPrefix<T>(prefix: string): Promise<Array<{ cacheKey: string; payload: T; fetchedAt: string }>> {
    const rows = await this.database.prepare(`
      SELECT cache_key AS cacheKey, payload, fetched_at AS fetchedAt
      FROM sec_cache
      WHERE cache_key >= ? AND cache_key < ?
    `).bind(prefix, `${prefix}\uffff`).all<{ cacheKey: string; payload: string; fetchedAt: string }>();
    const out: Array<{ cacheKey: string; payload: T; fetchedAt: string }> = [];
    for (const row of rows.results) {
      try { out.push({ cacheKey: row.cacheKey, payload: JSON.parse(row.payload) as T, fetchedAt: row.fetchedAt }); }
      catch { /* ignore malformed row */ }
    }
    return out;
  }

  /** Batch read of cache entries by exact key, avoiding per-row queries on list pages. */
  async getCaches<T>(keys: readonly string[]): Promise<Map<string, SecCacheRecord<T>>> {
    const out = new Map<string, SecCacheRecord<T>>();
    const unique = [...new Set(keys)];
    for (let i = 0; i < unique.length; i += 80) {
      const slice = unique.slice(i, i + 80);
      const placeholders = slice.map(() => "?").join(", ");
      const rows = await this.database.prepare(`
        SELECT cache_key AS cacheKey, payload, fetched_at AS fetchedAt
        FROM sec_cache
        WHERE cache_key IN (${placeholders})
      `).bind(...slice).all<{ cacheKey: string; payload: string; fetchedAt: string }>();
      for (const row of rows.results) {
        try {
          out.set(row.cacheKey, { payload: JSON.parse(row.payload) as T, fetchedAt: row.fetchedAt });
        } catch {
          /* Skip malformed cache entry. */
        }
      }
    }
    return out;
  }

  async setCache<T>(key: string, payload: T, fetchedAt: string): Promise<void> {
    await this.database.prepare(`
      INSERT INTO sec_cache (cache_key, payload, fetched_at)
      VALUES (?, ?, ?)
      ON CONFLICT(cache_key) DO UPDATE SET
        payload = excluded.payload,
        fetched_at = excluded.fetched_at
    `).bind(key, JSON.stringify(payload), fetchedAt).run();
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

  /** `also`: statements that must commit with the summary, such as the memory job a periodic report starts. */
  async setSummary(filing: Pick<SecFiling, "ticker" | "accessionNumber" | "form">, summary: SecFilingSummary, also: D1ResultStatement[] = []): Promise<void> {
    const statements = [...this.summaryStatements(filing, summary, also)];
    if (this.database.batch) await this.database.batch(statements);
    else for (const statement of statements) await statement.run();
  }

  /** The statements that publish a summary and announce it, for a caller committing them with its own. */
  summaryStatements(filing: Pick<SecFiling, "ticker" | "accessionNumber" | "form">, summary: SecFilingSummary, also: D1ResultStatement[] = []): D1ResultStatement[] {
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
      ...reportPublished(this.database, summary),
    ];
  }

  async upsertFilingIndex(filing: SecFiling): Promise<void> {
    const { sql, values } = filingIndexInsert(filing);
    await this.database.prepare(sql).bind(...values).run();
  }

  upsertAnalysisJob(...args: Parameters<SecAnalysisJobRepository["upsertAnalysisJob"]>) {
    return this.jobs.upsertAnalysisJob(...args);
  }

  getAnalysisJobStatus(...args: Parameters<SecAnalysisJobRepository["getAnalysisJobStatus"]>) {
    return this.jobs.getAnalysisJobStatus(...args);
  }

  getLatestAnalysisJobStatus(...args: Parameters<SecAnalysisJobRepository["getLatestAnalysisJobStatus"]>) {
    return this.jobs.getLatestAnalysisJobStatus(...args);
  }

  getLatestAnalysisJobSummary(...args: Parameters<SecAnalysisJobRepository["getLatestAnalysisJobSummary"]>) {
    return this.jobs.getLatestAnalysisJobSummary(...args);
  }

  getLatestAnalysisJobSummaries(...args: Parameters<SecAnalysisJobRepository["getLatestAnalysisJobSummaries"]>) {
    return this.jobs.getLatestAnalysisJobSummaries(...args);
  }

  /**
   * A storage failure used to be caught here and returned as `null`, which every caller then
   * rendered as "this filing has no analysis". A D1 outage therefore looked exactly like a filing
   * nobody had analysed yet — an infrastructure failure served as an empty success. The error now
   * propagates so the read router can answer 503, which is the only answer that is true.
   */
  async getPublishedReport(ticker: string, periodId: string): Promise<PublishedSecReport | null> {
    const row = await this.database.prepare(`
      SELECT payload
      FROM sec_published_reports
      WHERE ticker = ? AND period_id = ?
        AND verification_status IN ('verified', 'partial')
      ORDER BY generated_at DESC, rowid DESC
      LIMIT 1
    `).bind(ticker, periodId).first<{ payload: string }>();
    return row ? normalizeStoredReader(parseJson<PublishedSecReport>(row.payload)) : null;
  }

  async getReportSnapshot(ticker: string, accession: string, reportDate: string, reportVersion: string): Promise<SecFilingWithSummary | null> {
    const row = await this.database.prepare(`
      SELECT payload FROM sec_published_reports
      WHERE ticker = ? AND report_version = ?
        AND verification_status IN ('verified', 'partial')
      LIMIT 1
    `).bind(ticker, reportVersion).first<{ payload: string }>();
    const report = row ? normalizeStoredReader(parseJson<PublishedSecReport>(row.payload)) : null;
    const snapshot = report?.publication;
    if (!report || !snapshot || snapshot.filing.ticker !== ticker
      || snapshot.filing.accessionNumber !== accession
      || (snapshot.filing.reportDate || snapshot.filing.filingDate) !== reportDate) return null;
    return { ...snapshot.filing, summary: snapshot.summary, analysis: report };
  }

  async listPublicFilings(rawTicker: string, rawCursor: string | null, rawLimit = 20, { hydrateReport = true } = {}): Promise<PublicFilingPage> {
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
    const filings = hydrateReport ? await this.hydratePublicFilings(ticker, pageRows) : pageRows.map(filingFromRow);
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
         OR coalesce(trim(json_extract(s.payload, '$.report')), '') <> ''
         OR EXISTS (
           SELECT 1 FROM sec_published_reports r
           WHERE r.ticker = f.ticker AND r.period_id = coalesce(
             (SELECT p.period_id FROM sec_filing_periods p WHERE p.filing_id = f.filing_id ORDER BY p.role = 'primary' DESC LIMIT 1),
             f.ticker || ':' || f.report_date || ':' || CASE WHEN f.form GLOB '10-Q*' THEN 'quarter' ELSE 'annual' END)
             AND (f.form GLOB '10-[QK]*' OR f.form GLOB '20-F*' OR f.form GLOB '40-F*')
             AND r.verification_status IN ('verified', 'partial')
         )) AS hasReport
      FROM sec_filings f LEFT JOIN sec_filing_summaries s
        ON s.ticker = f.ticker AND s.accession_number = f.accession_number AND json_valid(s.payload)
      WHERE f.ticker = ? ORDER BY f.filing_date DESC, f.accession_number DESC`).bind(ticker).all<PublicFilingRow & { hasReport: number; earningsUpdate: number }>();
    return {
      filings: rows.results.map(filingFromRow),
      filingSignals: new Map(rows.results.map(row => [row.accessionNumber, { hasReport: !!row.hasReport, earningsUpdate: !!row.earningsUpdate }])),
    };
  }

  async getPublicFilingsByAccession(ticker: string, accessions: readonly string[]): Promise<SecFilingWithSummary[]> {
    if (!accessions.length) return [];
    const rows = await this.database.prepare(`
      SELECT ${filingColumns} FROM sec_filings f
      WHERE f.ticker = ? AND f.accession_number IN (SELECT value FROM json_each(?))
    `).bind(ticker, JSON.stringify(accessions)).all<PublicFilingRow>();
    return this.hydratePublicFilings(ticker, rows.results);
  }

  private async hydratePublicFilings(ticker: string, pageRows: readonly PublicFilingRow[]): Promise<SecFilingWithSummary[]> {
    if (!pageRows.length) return [];
    const accessions = [...new Set(pageRows.map(row => row.accessionNumber))];
    const filingIds = [...new Set(pageRows.map(row => row.filingId))];
    const accPlaceholders = accessions.map(() => "?").join(", ");
    const idPlaceholders = filingIds.map(() => "?").join(", ");
    const [summaryRows, periodRows] = await Promise.all([
      this.database.prepare(`
        SELECT accession_number AS accessionNumber, payload
        FROM sec_filing_summaries
        WHERE ticker = ? AND accession_number IN (${accPlaceholders})
      `).bind(ticker, ...accessions).all<{ accessionNumber: string; payload: string }>(),
      this.database.prepare(`
        SELECT filing_id AS filingId, period_id AS periodId
        FROM sec_filing_periods
        WHERE filing_id IN (${idPlaceholders})
        ORDER BY role = 'primary' DESC
      `).bind(...filingIds).all<{ filingId: string; periodId: string }>(),
    ]);
    const summaries = new Map<string, SecFilingSummary>();
    for (const row of summaryRows.results) {
      try { summaries.set(row.accessionNumber, JSON.parse(row.payload) as SecFilingSummary); } catch { /* skip malformed */ }
    }
    const periods = new Map<string, string>();
    for (const row of periodRows.results) {
      if (!periods.has(row.filingId)) periods.set(row.filingId, row.periodId);
    }
    const periodIds = new Set<string>();
    const rowPeriodId = pageRows.map(row => {
      const reportPeriodId = /^(10-K|10-Q|20-F|40-F)/.test(row.form) && row.reportDate
        ? periods.get(row.filingId) ?? buildPeriodIdentity(row.ticker, row.form, row.reportDate).periodId : null;
      if (reportPeriodId) periodIds.add(reportPeriodId);
      return reportPeriodId;
    });
    const reports = new Map<string, PublishedSecReport>();
    if (periodIds.size) {
      const ids = [...periodIds];
      const placeholders = ids.map(() => "?").join(", ");
      const reportRows = await this.database.prepare(`
        SELECT period_id AS periodId, payload
        FROM sec_published_reports
        WHERE ticker = ? AND period_id IN (${placeholders})
          AND verification_status IN ('verified', 'partial')
        ORDER BY generated_at DESC, rowid DESC
      `).bind(ticker, ...ids).all<{ periodId: string; payload: string }>();
      for (const row of reportRows.results) {
        if (!reports.has(row.periodId)) {
          const parsed = normalizeStoredReader(parseJson<PublishedSecReport>(row.payload));
          if (parsed) reports.set(row.periodId, parsed);
        }
      }
    }
    return pageRows.map((row, index) => ({
      ...filingFromRow(row),
      summary: summaries.get(row.accessionNumber) ?? null,
      analysis: rowPeriodId[index] ? reports.get(rowPeriodId[index]!) ?? null : null,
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
    return hydrateReport ? this.hydratePublicFiling(row) : filingFromRow(row);
  }

  private async hydratePublicFiling(row: PublicFilingRow): Promise<SecFilingWithSummary> {
    const filing: SecFiling = {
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
    };
    const summary = await this.getSummary(row.ticker, row.accessionNumber);
    const period = await this.database.prepare(`
      SELECT period_id AS periodId FROM sec_filing_periods WHERE filing_id = ? ORDER BY role = 'primary' DESC LIMIT 1
    `).bind(row.filingId).first<{ periodId: string }>();
    // A published report belongs to the periodic filing; a current report is read on its own.
    const reportPeriodId = /^(10-K|10-Q|20-F|40-F)/.test(row.form) && row.reportDate
      ? period?.periodId ?? buildPeriodIdentity(row.ticker, row.form, row.reportDate).periodId : null;
    const analysis = reportPeriodId ? await this.getPublishedReport(row.ticker, reportPeriodId) : null;
    return { ...filing, summary, analysis };
  }

  async getAnalysisContext(filing: SecFiling): Promise<SecAnalysisContext> {
    const { periodId, periodScope } = buildPeriodIdentity(filing.ticker, filing.form, filing.reportDate);
    const qoqPeriodId = periodScope === "quarter"
      ? (await this.database.prepare(`
        SELECT period_id AS periodId
        FROM sec_periods
        WHERE ticker = ? AND period_scope = 'quarter' AND end_date < ?
        ORDER BY end_date DESC
        LIMIT 1
      `).bind(filing.ticker, filing.reportDate).first<{ periodId: string }>())?.periodId ?? null
      : null;
    const yoyPeriodId = await this.findYearAgoPeriod(filing.ticker, filing.reportDate, periodScope);
    const activeMemoryRows = await this.database.prepare(`
      SELECT memory_id AS memoryId, module_key AS moduleKey, topic_key AS topicKey, statement,
        memory_type AS memoryType, materiality_score AS materialityScore,
        confidence, first_seen_period AS firstSeenPeriod,
        last_confirmed_period AS lastConfirmedPeriod, status, evidence_ids AS evidenceIds,
        kind, horizon, next_test AS nextTest, falsifier, due_period AS duePeriod,
        source_job_ids AS sourceJobIds
      FROM sec_memory_items
      WHERE ticker = ? AND (status IN ('active', 'provisional') OR (status = 'stale' AND due_period IS NOT NULL))
      ORDER BY CASE WHEN due_period IS NOT NULL THEN 0 ELSE 1 END, materiality_score DESC
      LIMIT 20
    `).bind(filing.ticker).all<{
      moduleKey: string;
      topicKey: string;
      statement: string;
      memoryId: string;
      memoryType: "guidance" | "risk" | "commitment" | "definition" | "driver" | "one_off";
      materialityScore: number;
      confidence: "high" | "medium" | "low";
      firstSeenPeriod: string;
      lastConfirmedPeriod: string;
      status: string;
      evidenceIds: string;
      kind: "fact" | "judgment";
      horizon: string | null;
      nextTest: string | null;
      falsifier: string | null;
      duePeriod: string | null;
      sourceJobIds: string;
    }>();
    const thread = await this.database.prepare(`
      SELECT summary FROM sec_company_memory_threads WHERE ticker = ?
    `).bind(filing.ticker).first<{ summary: string }>();
    const historyRows = await this.database.prepare(`
      SELECT fact_id AS observationId, series_id AS seriesId, metric_key AS metricKey,
        value_decimal AS value, unit, currency, basis, observation_start AS startDate,
        observation_end AS endDate, source_accession AS sourceAccession,
        source_filed_at AS sourceFiledAt, source_version AS sourceVersion,
        xbrl_concept AS xbrlConcept, derivation_formula AS derivationFormula,
        dimensions
      FROM sec_facts
      WHERE filing_id IN (SELECT filing_id FROM sec_filings WHERE ticker = ?)
        AND quality_status = 'validated_xbrl'
        AND source_version != 'legacy_unvalidated'
      ORDER BY observation_end DESC, source_filed_at DESC
    `).bind(filing.ticker).all<{
      observationId: string; seriesId: HistoricalObservation["seriesId"]; metricKey: string; value: string; unit: string; currency: string;
      basis: "gaap" | "derived"; startDate: string | null; endDate: string; sourceAccession: string; sourceFiledAt: string; sourceVersion: string;
      xbrlConcept: string; derivationFormula: string; dimensions: string;
    }>();
    const history = historyFromRows(historyRows.results);
    const memoryItems: CompanyMemoryItem[] = activeMemoryRows.results.map((row) => ({
      memoryId: row.memoryId,
      ticker: filing.ticker,
      kind: row.kind,
      topicKey: row.topicKey,
      statement: row.statement,
      status: row.status as CompanyMemoryItem["status"],
      materialityScore: row.materialityScore,
      confidence: row.confidence,
      evidenceIds: parseJson<string[]>(row.evidenceIds) ?? [],
      firstSeenPeriod: row.firstSeenPeriod,
      lastConfirmedPeriod: row.lastConfirmedPeriod,
      horizon: row.horizon ?? undefined,
      nextTest: row.nextTest ?? undefined,
      falsifier: row.falsifier ?? undefined,
      duePeriod: row.duePeriod ?? undefined,
      sourceJobIds: parseJson<string[]>(row.sourceJobIds) ?? [],
    }));
    return {
      currentPeriodId: periodId,
      reportContinuity: await loadReportContinuity(this.database, filing),
      qoqPeriodId,
      yoyPeriodId,
      history,
      companyMemorySummary: (thread?.summary ?? buildCompanyMemorySummary(memoryItems)).slice(0, 2_500),
      memoryItems,
    };
  }

  async saveHistory(filing: SecFiling, history: SecHistorySnapshot): Promise<void> {
    await this.database.prepare(`
      INSERT INTO sec_filings (
        filing_id, ticker, accession_number, cik, form, filing_date, report_date,
        document_url, index_url, parser_version, ingest_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'sec-structure.v1', 'history_loaded')
      ON CONFLICT(filing_id) DO UPDATE SET ticker = excluded.ticker, ingest_status = excluded.ingest_status
    `).bind(
      filing.accessionNumber, filing.ticker, filing.accessionNumber, filing.cik, filing.form,
      filing.filingDate, filing.reportDate, filing.documentUrl, filing.indexUrl,
    ).run();
    for (const series of history.series) {
      for (const observation of [...series.quarters, ...series.annual]) await this.saveHistoricalObservation(filing, observation);
    }
  }

  private async upsertAnalyzedFiling(filing: SecFiling): Promise<void> {
    await this.database.prepare(`
      INSERT INTO sec_filings (
        filing_id, ticker, accession_number, cik, form, filing_date, report_date,
        document_url, index_url, parser_version, ingest_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'analyzed')
      ON CONFLICT(filing_id) DO UPDATE SET
        form = excluded.form,
        filing_date = excluded.filing_date,
        report_date = excluded.report_date,
        document_url = excluded.document_url,
        index_url = excluded.index_url,
        parser_version = excluded.parser_version,
        ingest_status = excluded.ingest_status
    `).bind(
      filing.accessionNumber,
      filing.ticker,
      filing.accessionNumber,
      filing.cik,
      filing.form,
      filing.filingDate,
      filing.reportDate,
      filing.documentUrl,
      filing.indexUrl,
      "sec-structure.v1",
    ).run();
  }

  async saveAnalysis(artifact: SecAnalysisArtifact, includePublication = true): Promise<void> {
    const filing = artifact.filing;
    await this.upsertAnalyzedFiling(filing);

    const qoqPeriodId = artifact.comparisons.find((comparison) => comparison.comparisonType === "qoq")?.priorPeriodId ?? null;
    const yoyPeriodId = artifact.comparisons.find((comparison) => comparison.comparisonType === "yoy")?.priorPeriodId ?? null;
    await this.database.prepare(`
      INSERT INTO sec_periods (
        period_id, ticker, fiscal_year, fiscal_quarter, period_scope,
        end_date, qoq_period_id, yoy_period_id
      ) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?)
      ON CONFLICT(period_id) DO UPDATE SET
        qoq_period_id = excluded.qoq_period_id,
        yoy_period_id = excluded.yoy_period_id
    `).bind(artifact.periodId, filing.ticker, artifact.periodScope, filing.reportDate, qoqPeriodId, yoyPeriodId).run();
    await this.database.prepare(`
      INSERT OR IGNORE INTO sec_filing_periods (filing_id, period_id, role)
      VALUES (?, ?, ?)
    `).bind(filing.accessionNumber, artifact.periodId, "primary").run();

    if (includePublication && artifact.report.dataQuality.verificationStatus !== "failed") {
      await this.database.prepare(`
        INSERT INTO sec_published_reports (ticker, period_id, report_version, payload, verification_status)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(ticker, period_id, report_version) DO NOTHING
      `).bind(filing.ticker, artifact.periodId, artifact.report.reportVersion, JSON.stringify(artifact.report), artifact.report.dataQuality.verificationStatus).run();
    }

    const runTime = new Date().toISOString();
    const stages = [
      ...(artifact.brief ? [{ stage: "brief", input: artifact.brief, status: artifact.brief.missingSeriesIds.length ? "partial" : "complete", outputR2Key: artifact.artifactKeys?.brief }] : []),
      ...(artifact.artifactKeys?.plan ? [{ stage: "manager-plan", input: artifact.artifactKeys.plan, status: "complete", outputR2Key: artifact.artifactKeys.plan }] : []),
      ...(artifact.artifactKeys?.nodes ? [{ stage: "nodes", input: artifact.artifactKeys.nodes, status: artifact.managerReview?.status ?? "complete", outputR2Key: artifact.artifactKeys.nodes }] : []),
      ...(artifact.managerReview ? [{ stage: "manager-review", input: artifact.managerReview, status: artifact.managerReview.status, outputR2Key: artifact.artifactKeys?.["manager-review"] }] : []),
      { stage: "summary", input: artifact.report, status: artifact.report.dataQuality.verificationStatus, outputR2Key: artifact.artifactKeys?.synthesis },
    ];
    for (const stage of stages) {
      const runId = `${filing.accessionNumber}:${stage.stage}:${hashJson(stage.input)}`;
      const round = Number(stage.stage.match(/round[-:]?(\d+)/)?.[1] ?? 0);
      await this.database.prepare(`
        INSERT OR IGNORE INTO sec_analysis_runs (
          run_id, ticker, filing_id, stage, input_hash,
          model_version, prompt_version, status, token_usage, started_at, completed_at,
          output_r2_key, round, stop_reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?, ?)
      `).bind(
        runId,
        filing.ticker,
        filing.accessionNumber,
        stage.stage,
        hashJson(stage.input),
        "runtime-model",
        SEC_ANALYSIS_PROMPT_VERSION,
        stage.status,
        runTime,
        runTime,
        stage.outputR2Key ?? null,
        round,
        artifact.managerReview?.stopReason ?? null,
      ).run();
    }
  }

  async commitFinalPublication(artifact: SecAnalysisArtifact, summary: SecFilingSummary): Promise<string> {
    if (artifact.report.dataQuality.verificationStatus === "failed") throw new Error("Failed SEC analysis cannot be published");
    if (summary.ticker !== artifact.filing.ticker || summary.accessionNumber !== artifact.filing.accessionNumber) {
      throw new Error("SEC summary does not match the filing it is being published against");
    }
    if (!this.database.batch) throw new Error("D1 batch is required for atomic SEC publication");
    const memoryJobId = `${artifact.filing.ticker}:${artifact.periodId}:${artifact.report.reportVersion}:memory`;
    const sourceR2Key = artifact.artifactKeys?.synthesis;
    if (!sourceR2Key) throw new Error("SEC publication is missing its R2 memory source");
    const statements = [
      this.database.prepare(`
        INSERT INTO sec_published_reports (ticker, period_id, report_version, payload, verification_status)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(ticker, period_id, report_version) DO NOTHING
      `).bind(artifact.filing.ticker, artifact.periodId, artifact.report.reportVersion, JSON.stringify(artifact.report), artifact.report.dataQuality.verificationStatus),
      this.database.prepare(`
        INSERT INTO sec_filing_summaries (ticker, accession_number, generated_at, payload)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(ticker, accession_number) DO UPDATE SET generated_at = excluded.generated_at, payload = excluded.payload
      `).bind(summary.ticker, summary.accessionNumber, summary.generatedAt, JSON.stringify(summary)),
      this.database.prepare(`
        INSERT INTO sec_memory_jobs (job_id, ticker, filing_id, period_id, status, source_r2_key, updated_at)
        VALUES (?, ?, ?, ?, 'pending', ?, CURRENT_TIMESTAMP)
        ON CONFLICT(job_id) DO NOTHING
      `).bind(memoryJobId, artifact.filing.ticker, artifact.filing.accessionNumber, artifact.periodId, sourceR2Key),
      ...reportPublished(this.database, summary),
    ];
    await this.database.batch(statements);
    return memoryJobId;
  }

  claimMemoryJob(...args: Parameters<SecMemoryRepository["claimMemoryJob"]>) {
    return this.memory.claimMemoryJob(...args);
  }

  commitMemoryJob(...args: Parameters<SecMemoryRepository["commitMemoryJob"]>) {
    return this.memory.commitMemoryJob(...args);
  }

  private async saveHistoricalObservation(filing: SecFiling, observation: HistoricalObservation): Promise<void> {
    const periodId = `${filing.ticker}:${observation.endDate}:${observation.periodScope}`;
    const dimensions = {
      ticker: filing.ticker,
      periodScope: observation.periodScope,
      startDate: observation.startDate ?? "",
      endDate: observation.endDate,
      unit: observation.unit,
      currency: observation.currency ?? "",
    };
    const dimensionsHash = hashJson(dimensions);
    await this.database.prepare(`
      INSERT INTO sec_periods (period_id, ticker, fiscal_year, fiscal_quarter, period_scope, start_date, end_date, duration_days)
      VALUES (?, ?, NULL, NULL, ?, ?, ?, NULL)
      ON CONFLICT(period_id) DO UPDATE SET start_date = excluded.start_date, end_date = excluded.end_date
    `).bind(periodId, filing.ticker, observation.periodScope, observation.startDate ?? null, observation.endDate).run();
    await this.database.prepare(`
      INSERT INTO sec_facts (
        fact_id, filing_id, period_id, metric_key, series_id, dimensions_hash, dimensions,
        value_decimal, raw_value, unit, currency, basis, evidence_label, xbrl_concept,
        context_ref, derivation_formula, evidence_id, quality_status, observation_start,
        observation_end, source_filed_at, source_accession, source_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'fact_source_reported', ?, '', ?, ?, 'validated_xbrl', ?, ?, ?, ?, ?)
      ON CONFLICT(period_id, series_id, dimensions_hash, basis) DO UPDATE SET
        filing_id = excluded.filing_id,
        value_decimal = excluded.value_decimal,
        raw_value = excluded.raw_value,
        unit = excluded.unit,
        currency = excluded.currency,
        xbrl_concept = excluded.xbrl_concept,
        derivation_formula = excluded.derivation_formula,
        evidence_id = excluded.evidence_id,
        quality_status = excluded.quality_status,
        observation_start = excluded.observation_start,
        observation_end = excluded.observation_end,
        source_filed_at = excluded.source_filed_at,
        source_accession = excluded.source_accession,
        source_version = excluded.source_version
      WHERE excluded.source_filed_at >= sec_facts.source_filed_at
    `).bind(
      observation.observationId,
      filing.accessionNumber,
      periodId,
      observation.metricKey,
      observation.seriesId,
      dimensionsHash,
      JSON.stringify(dimensions),
      observation.value,
      observation.value,
      observation.unit,
      observation.currency ?? "",
      observation.basis,
      observation.xbrlConcept ?? "",
      observation.derivationFormula ?? "",
      `xbrl:${observation.sourceAccession}:${observation.xbrlConcept ?? observation.seriesId}`,
      observation.startDate ?? null,
      observation.endDate,
      observation.sourceFiledAt,
      observation.sourceAccession,
      observation.sourceVersion,
    ).run();
  }

  private async findYearAgoPeriod(ticker: string, reportDate: string, periodScope: string): Promise<string | null> {
    if (periodScope === "annual") {
      return (await this.database.prepare(`
        SELECT period_id AS periodId FROM sec_periods
        WHERE ticker = ? AND period_scope = 'annual' AND end_date < ?
        ORDER BY end_date DESC LIMIT 1
      `).bind(ticker, reportDate).first<{ periodId: string }>())?.periodId ?? null;
    }
    return (await this.database.prepare(`
      SELECT period_id AS periodId FROM sec_periods
      WHERE ticker = ? AND period_scope = 'quarter'
        AND end_date <= date(?, '-300 day')
        AND end_date >= date(?, '-450 day')
      ORDER BY end_date DESC LIMIT 1
    `).bind(ticker, reportDate, reportDate).first<{ periodId: string }>())?.periodId ?? null;
  }

}

export function historyFromRows(rows: Array<{
  observationId: string; seriesId: HistoricalObservation["seriesId"]; metricKey: string; value: string; unit: string; currency: string;
  basis: "gaap" | "derived"; startDate: string | null; endDate: string; sourceAccession: string; sourceFiledAt: string; sourceVersion: string;
  xbrlConcept: string; derivationFormula: string; dimensions: string;
}>): SecHistorySnapshot {
  const observations: HistoricalObservation[] = inReportingCurrency(rows).flatMap((row) => {
    const dimensions = parseJson<{ periodScope?: "quarter" | "annual" }>(row.dimensions);
    const periodScope = dimensions?.periodScope;
    if (periodScope !== "quarter" && periodScope !== "annual") return [];
    return [{
      observationId: row.observationId,
      seriesId: row.seriesId,
      metricKey: row.metricKey,
      value: row.value,
      unit: row.unit,
      currency: row.currency || undefined,
      basis: row.basis,
      periodScope,
      startDate: row.startDate ?? undefined,
      endDate: row.endDate,
      sourceAccession: row.sourceAccession,
      sourceFiledAt: row.sourceFiledAt,
      sourceVersion: row.sourceVersion,
      qualityStatus: "validated_xbrl",
      xbrlConcept: row.xbrlConcept || undefined,
      derivationFormula: row.derivationFormula || undefined,
    }];
  });
  return {
    registryVersion: observations[0]?.sourceVersion ?? "sec-canonical-series.v1",
    series: [...new Set(observations.map((item) => item.seriesId))].map((seriesId) => ({
      seriesId,
      quarters: observations.filter((item) => item.seriesId === seriesId && item.periodScope === "quarter").slice(0, 8),
      annual: observations.filter((item) => item.seriesId === seriesId && item.periodScope === "annual").slice(0, 5),
    })),
  };
}

/** Invalid media is isolated; a damaged/unknown document falls back to its saved prose. */
function normalizeStoredReader(report: PublishedSecReport | null): PublishedSecReport | null {
  if (!report?.reader) return report;
  const parsed = parseSecReaderReport(report.reader);
  const next = { ...report, reader: parsed.reader };
  if (parsed.warnings.length) next.dataQuality = { ...report.dataQuality, warnings: [...new Set([...(report.dataQuality?.warnings ?? []), ...parsed.warnings])] };
  return next;
}
