import { D1CacheStore, type SecCacheRecord } from "../../storage/sec-cache.ts";
import type { D1Like } from "../../storage/d1-support.ts";
import { isEarningsFiling, type SecFiling, type SecFilingWithSummary } from "./sec.ts";
import { decodePageCursor, encodePageCursor } from "./config.ts";
import { acceptanceTime } from "./chronology.ts";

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
  orderTime?: string;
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
    acceptedAt: acceptanceTime(row.acceptedAt),
    documentUrl: row.documentUrl,
    indexUrl: row.indexUrl,
    summary: null,
  };
}

export function filingIndexInsert(filing: SecFiling): { sql: string; values: unknown[] } {
  return {
    sql: `
      INSERT INTO sec_filings (
        filing_id, ticker, accession_number, cik, form, filing_date, report_date,
        document_url, index_url, accepted_at, items, parser_version, ingest_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sec-structure.v1', 'indexed')
      ON CONFLICT(filing_id) DO UPDATE SET
        ticker = excluded.ticker, accession_number = excluded.accession_number,
        cik = excluded.cik, form = excluded.form, filing_date = excluded.filing_date,
        report_date = excluded.report_date, document_url = excluded.document_url,
        index_url = excluded.index_url, accepted_at = COALESCE(excluded.accepted_at, sec_filings.accepted_at),
        items = COALESCE(NULLIF(excluded.items, ''), sec_filings.items), ingest_status = CASE
          WHEN sec_filings.ingest_status = 'analyzed' THEN sec_filings.ingest_status
          ELSE excluded.ingest_status END
    `,
    values: [
      filing.accessionNumber, filing.ticker, filing.accessionNumber, filing.cik,
      filing.form, filing.filingDate, filing.reportDate, filing.documentUrl, filing.indexUrl,
      filing.acceptedAt ?? null, filing.items ?? "",
    ],
  };
}

export class D1SecRepository {
  private readonly database: D1Like;
  private readonly cache: D1CacheStore;

  constructor(database: D1Like) {
    this.database = database;
    this.cache = new D1CacheStore(database);
  }

  getCache<T>(key: string): Promise<SecCacheRecord<T> | null> {
    return this.cache.getCache<T>(key);
  }

  listCacheByPrefix<T>(prefix: string): Promise<Array<{ cacheKey: string; payload: T; fetchedAt: string }>> {
    return this.cache.listCacheByPrefix<T>(prefix);
  }

  getCaches<T>(keys: readonly string[]): Promise<Map<string, SecCacheRecord<T>>> {
    return this.cache.getCaches<T>(keys);
  }

  setCache<T>(key: string, payload: T, fetchedAt: string): Promise<void> {
    return this.cache.setCache<T>(key, payload, fetchedAt);
  }

  async upsertFilingIndex(filing: SecFiling): Promise<void> {
    const { sql, values } = filingIndexInsert(filing);
    await this.database.prepare(sql).bind(...values).run();
  }

  async listPublicFilings(rawTicker: string, rawCursor: string | null, rawLimit = 20): Promise<PublicFilingPage> {
    const ticker = rawTicker.trim().toUpperCase();
    const limit = Math.min(50, Math.max(1, Math.trunc(rawLimit) || 20));
    const cursor = decodePageCursor(rawCursor);
    // Normalize offsets and fractions before applying LIMIT. Old cursors
    // without times continue using their original date/accession order.
    const orderTime = cursor && cursor.acceptedAt === undefined ? "''"
      : "COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', CASE WHEN length(accepted_at)>=19 THEN accepted_at END),'')";
    const where = cursor ? ` AND (filing_date, ${orderTime}, accession_number) < (?, ?, ?)` : "";
    const values = cursor ? [ticker, cursor.filingDate, cursor.acceptedAt ?? "", cursor.accessionNumber, limit + 1] : [ticker, limit + 1];
    const rows = await this.database.prepare(`
      SELECT filing_id AS filingId, ticker, accession_number AS accessionNumber, cik, form,
        filing_date AS filingDate, accepted_at AS acceptedAt, items, report_date AS reportDate, document_url AS documentUrl,
        index_url AS indexUrl, ${orderTime} AS orderTime
      FROM sec_filings WHERE ticker = ?${where}
      ORDER BY filing_date DESC, orderTime DESC, accession_number DESC LIMIT ?
    `).bind(...values).all<PublicFilingRow>();
    const hasMore = rows.results.length > limit;
    const pageRows = rows.results.slice(0, limit);
    const last = pageRows.at(-1);
    return {
      filings: pageRows.map(filingFromRow),
      nextCursor: hasMore && last ? encodePageCursor({
        filingDate: last.filingDate, accessionNumber: last.accessionNumber,
        ...(!cursor || cursor.acceptedAt !== undefined ? { acceptedAt: last.orderTime ?? "" } : {}),
      }) : null,
    };
  }

  async getPublicFilingsByAccession(ticker: string, accessions: readonly string[]): Promise<SecFilingWithSummary[]> {
    if (!accessions.length) return [];
    const rows = await this.database.prepare(`
      SELECT ${filingColumns} FROM sec_filings f
      WHERE f.ticker = ? AND f.accession_number IN (SELECT value FROM json_each(?))
    `).bind(ticker, JSON.stringify(accessions)).all<PublicFilingRow>();
    return rows.results.map(filingFromRow);
  }

  async latestEarningsReport(rawTicker: string): Promise<SecFilingWithSummary | null> {
    // Prefer the full statements when a release and a periodic report arrive on the same day.
    const rows = await this.database.prepare(`
      SELECT ${filingColumns} FROM sec_filings f
      WHERE f.ticker = ? AND NOT EXISTS (
        SELECT 1 FROM sec_activity a WHERE a.ticker=f.ticker AND a.accession=f.accession_number
          AND (a.financial=0 OR a.historical=1)
      ) AND (f.form NOT IN ('6-K','6-K/A') OR EXISTS (
        SELECT 1 FROM sec_activity a WHERE a.ticker=f.ticker AND a.accession=f.accession_number AND a.financial=1
      ) OR EXISTS (
        SELECT 1 FROM research_current_publications c WHERE c.subject_key='earnings:'||f.ticker||':'||f.accession_number
      )) AND f.form IN ('10-Q','10-K','20-F','40-F','6-K','8-K',
        '10-Q/A','10-K/A','20-F/A','40-F/A','6-K/A','8-K/A')
      ORDER BY f.filing_date DESC, f.form IN ('8-K','8-K/A','6-K','6-K/A'), f.accepted_at DESC, f.accession_number DESC
    `).bind(rawTicker.trim().toUpperCase()).all<PublicFilingRow>();
    for (const row of rows.results) {
      const filing = filingFromRow(row);
      if (isEarningsFiling(filing)) return filing;
    }
    return null;
  }

  /** Frequent event filings can push the last full business description off the first page. */
  async latestAnnualReport(rawTicker: string): Promise<SecFilingWithSummary | null> {
    const row = await this.database.prepare(`
      SELECT ${filingColumns} FROM sec_filings f
      WHERE f.ticker = ? AND f.form IN ('10-K', '20-F', '40-F')
      ORDER BY f.filing_date DESC, f.accession_number DESC LIMIT 1
    `).bind(rawTicker.trim().toUpperCase()).first<PublicFilingRow>();
    return row ? filingFromRow(row) : null;
  }

  async countPublicFilings(rawTicker: string): Promise<number> {
    const row = await this.database.prepare("SELECT COUNT(*) AS count FROM sec_filings WHERE ticker = ?")
      .bind(rawTicker.trim().toUpperCase()).first<{ count: number }>();
    return Number(row?.count ?? 0);
  }

  async getPublicFiling(rawTicker: string, rawAccession: string): Promise<SecFilingWithSummary | null> {
    const row = await this.database.prepare(`
      SELECT filing_id AS filingId, ticker, accession_number AS accessionNumber, cik, form,
        filing_date AS filingDate, accepted_at AS acceptedAt, items, report_date AS reportDate, document_url AS documentUrl,
        index_url AS indexUrl
      FROM sec_filings
      WHERE ticker = ? AND accession_number = ?
      LIMIT 1
    `).bind(rawTicker.trim().toUpperCase(), rawAccession).first<PublicFilingRow>();
    return row ? filingFromRow(row) : null;
  }
}
