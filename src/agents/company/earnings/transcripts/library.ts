import type { TranscriptItem, TranscriptDetail, TranscriptList } from '../transcripts-contract.ts';
import type { SecFiscalPeriod } from '../report-contract.ts';
import { dataTickersFor } from '../../../../core.ts';
import { companyPolicyEnvironment, featureTickersFor } from '../../../../foundation/financials/data/company-policy.ts';
import { FEATURES } from '../../../../foundation/policy/features-contract.ts';
import type { AnalysisEnv } from '../../../../operations.ts';
import { parseFiscalPeriod } from '../sec/fiscal-period.ts';
import { inFiscalSequence, quarterAfterYearEnd, type FiscalLabel } from '../sec/fiscal-sequence.ts';
import { quarterNumber } from '../../../../lib/fiscal-label.ts';
import { outboxStatement, flushOutbox } from '../../../../pipeline/outbox.ts';
import { researchSearchConfigured } from '../../../../ai/web-search/research-search.ts';
import { AlphaVantageTranscriptProvider, TranscriptAccessError, TranscriptQuotaError, type TranscriptDocument } from './alpha-vantage.ts';
import { WebTranscriptProvider } from './web-transcript.ts';

const columns = `id,ticker,period_end periodEnd,accession,filing_url filingUrl,filed_at filedAt,
 fiscal_year fiscalYear,fiscal_quarter fiscalQuarter,status,title,source_url sourceUrl,characters,
 error_code errorCode,fetched_at fetchedAt,next_attempt_at nextAttemptAt,updated_at updatedAt`;
/** After a burst refusal the next request waits this long; Alpha Vantage's free key allows one a second, a few a minute. */
const THROTTLE_WAIT_MS = 65_000;
/** Days within which a foreign issuer's 6-K first reports a quarter. */
const RELEASE_DAYS = 120;

/** Every row key of a prefix as an index range, so the scan never reads the rest of sec_cache. */
const range = (prefix: string) => [prefix, prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)];

/**
 * Discover only actual archived reports, including history, with no external request: periodic reports (a 10-K or
 * 20-F is its fiscal year's fourth-quarter call), and a foreign issuer's quarters, which its 6-K results carry.
 */
export async function seedTranscripts(env: AnalysisEnv, now = new Date(), tickers?: string[]): Promise<void> {
  tickers ??= dataTickersFor(await companyPolicyEnvironment(env));
  const stamp = now.toISOString(), list = JSON.stringify(tickers);
  // A 6-K's report date is its filing date; the quarter it reports is the one the revenue history read from it. Only
  // the release that first reported the quarter counts (a year-later 6-K carries it as a comparative), and it goes in
  // first, so a fourth quarter released by 6-K is dated by that release rather than the 20-F months later.
  const [historyFrom, historyTo] = range('sec:revenue-history:v1:');
  await env.DB!.prepare(`INSERT INTO company_transcripts(id,ticker,period_end,accession,form,filing_url,filed_at,raw_key,next_attempt_at,updated_at)
    SELECT ticker||'-'||period_end,ticker,period_end,accession,form,filing_url,filed_at,
      (SELECT json_extract(a.payload,'$.rawKey') FROM sec_cache a WHERE a.cache_key >= 'sec:disclosure-audit:v1:'||ticker||':'
        AND a.cache_key < 'sec:disclosure-audit:v1:'||ticker||';' AND json_extract(a.payload,'$.source.accessionNumber')=accession
        AND json_extract(a.payload,'$.rawKey') IS NOT NULL LIMIT 1),?,? FROM (
      SELECT json_extract(h.payload,'$.ticker') ticker,json_extract(q.value,'$.periodEnd') period_end,json_extract(q.value,'$.source.accession') accession,
        json_extract(q.value,'$.source.form') form,json_extract(q.value,'$.source.url') filing_url,json_extract(q.value,'$.source.filedAt') filed_at
      FROM sec_cache h, json_each(h.payload,'$.quarters') q
      WHERE h.cache_key >= ? AND h.cache_key < ? AND json_extract(q.value,'$.source.form') IN ('6-K','6-K/A')
        AND json_extract(h.payload,'$.ticker') IN (SELECT value FROM json_each(?))
    ) WHERE period_end IS NOT NULL AND accession IS NOT NULL AND filing_url IS NOT NULL AND filed_at IS NOT NULL
      AND julianday(filed_at)-julianday(period_end) BETWEEN 0 AND ${RELEASE_DAYS}
      AND EXISTS (SELECT 1 FROM sec_cache a WHERE a.cache_key >= 'sec:disclosure-audit:v1:'||ticker||':' AND a.cache_key < 'sec:disclosure-audit:v1:'||ticker||';'
        AND json_extract(a.payload,'$.source.accessionNumber')=accession AND json_extract(a.payload,'$.rawKey') IS NOT NULL)
    ON CONFLICT(ticker,period_end) DO NOTHING`).bind(stamp,stamp,historyFrom,historyTo,list).run();
  await env.DB!.prepare(`INSERT INTO company_transcripts(id,ticker,period_end,accession,form,filing_url,filed_at,raw_key,next_attempt_at,updated_at)
    SELECT ticker||'-'||period_end,ticker,period_end,accession,form,filing_url,filed_at,raw_key,?,? FROM (
      SELECT json_extract(payload,'$.ticker') ticker,json_extract(payload,'$.source.reportDate') period_end,
      json_extract(payload,'$.source.accessionNumber') accession,json_extract(payload,'$.source.form') form,json_extract(payload,'$.source.documentUrl') filing_url,
      json_extract(payload,'$.source.filedAt') filed_at,json_extract(payload,'$.rawKey') raw_key,
      ROW_NUMBER() OVER(PARTITION BY json_extract(payload,'$.ticker'),json_extract(payload,'$.source.reportDate')
        ORDER BY json_extract(payload,'$.source.filedAt') DESC) position
      FROM sec_cache WHERE cache_key LIKE 'sec:disclosure-audit:v1:%'
        AND json_extract(payload,'$.source.form') IN ('10-Q','10-K','10-Q/A','10-K/A','20-F','20-F/A','40-F','40-F/A')
        AND json_extract(payload,'$.ticker') IN (SELECT value FROM json_each(?))
    ) WHERE position=1 AND period_end IS NOT NULL AND raw_key IS NOT NULL
    ON CONFLICT(ticker,period_end) DO NOTHING`).bind(stamp,stamp,list).run();
}

type LabelledRow = { id: string; ticker: string; period_end: string; fiscal_year: number; fiscal_quarter: number; status: string };

/**
 * Each company's fiscal labels: the fiscal periods the SEC reports recorded (`sec:fiscal-period:v1:*`) and the labels
 * this library gave its rows, one per period end (the recorded one first), put in sequence (fiscal-sequence.ts).
 */
async function labelsInSequence(db: D1Database, tickers?: string[]): Promise<{ labels: Map<string, Map<string, FiscalLabel>>; rows: LabelledRow[] }> {
  const [from, to] = range('sec:fiscal-period:v1:');
  const recorded = (await db.prepare('SELECT cache_key,payload FROM sec_cache WHERE cache_key >= ? AND cache_key < ?').bind(from, to).all<{ cache_key: string; payload: string }>()).results;
  const rows = (await db.prepare(`SELECT id,ticker,period_end,fiscal_year,fiscal_quarter,status FROM company_transcripts WHERE fiscal_year IS NOT NULL AND fiscal_quarter IS NOT NULL`)
    .bind().all<LabelledRow>()).results;
  const byTicker = new Map<string, Map<string, FiscalLabel>>();
  const add = (ticker: string, label: FiscalLabel) => {
    if (tickers && !tickers.includes(ticker)) return;
    const own = byTicker.get(ticker) ?? new Map<string, FiscalLabel>();
    if (!own.has(label.periodEnd)) own.set(label.periodEnd, label);
    byTicker.set(ticker, own);
  };
  for (const row of recorded) {
    const ticker = row.cache_key.slice(from.length).split(':')[0]!;
    let period: SecFiscalPeriod | null = null;
    try { period = JSON.parse(row.payload) as SecFiscalPeriod | null; } catch { continue; }
    const quarter = period ? quarterNumber(period.fiscalPeriod) : null;
    if (period && quarter && /^\d{4}-\d{2}-\d{2}$/.test(period.periodEnd)) add(ticker, { fiscalYear: period.fiscalYear, quarter, periodEnd: period.periodEnd });
  }
  for (const row of rows) if ([1, 2, 3, 4].includes(row.fiscal_quarter)) add(row.ticker, { fiscalYear: row.fiscal_year, quarter: row.fiscal_quarter as FiscalLabel['quarter'], periodEnd: row.period_end });
  const labels = new Map([...byTicker].map(([ticker, own]) => [ticker, new Map(inFiscalSequence([...own.values()]).map(l => [l.periodEnd, l]))]));
  return { labels, rows };
}

/**
 * A row whose label the sequence corrects asked the provider for another quarter's call: it takes the corrected label
 * and is fetched again, its stored text dropped (a call from a year before, under this period's name).
 */
async function relabelTranscripts(db: D1Database, stamp: string): Promise<number> {
  const { labels, rows } = await labelsInSequence(db);
  const wrong = rows.flatMap(row => {
    const label = labels.get(row.ticker)?.get(row.period_end);
    return label && (label.fiscalYear !== row.fiscal_year || label.quarter !== row.fiscal_quarter) ? [{ row, label }] : [];
  });
  if (!wrong.length) return 0;
  await db.batch(wrong.map(({ row, label }) => db.prepare(`UPDATE company_transcripts SET fiscal_year=?,fiscal_quarter=?,
      status=CASE WHEN status='fetching' THEN status ELSE 'queued' END,attempts=0,error_code=NULL,title=NULL,source_url=NULL,content=NULL,characters=0,fetched_at=NULL,
      next_attempt_at=?,updated_at=? WHERE id=? AND fiscal_year=? AND fiscal_quarter=?`)
    .bind(label.fiscalYear, label.quarter, stamp, stamp, row.id, row.fiscal_year, row.fiscal_quarter)));
  console.warn(JSON.stringify({ event: 'transcript-relabelled', rows: wrong.map(({ row, label }) => `${row.id}:FY${row.fiscal_year}Q${row.fiscal_quarter}->FY${label.fiscalYear}Q${label.quarter}`) }));
  return wrong.length;
}

/**
 * The library rows ready for one company whose label is still the sequence's, newest first: a row the sequence corrects
 * holds another quarter's call until it is fetched again. Readers use these; they never call the provider themselves.
 */
export async function readyTranscripts(db: D1Database, ticker: string, sincePeriodEnd: string): Promise<Array<{
  id: string; periodEnd: string; accession: string; form: string; filedAt: string; fetchedAt: string | null; title: string; sourceUrl: string; content: string; fiscalYear: number; fiscalQuarter: 1 | 2 | 3 | 4;
}>> {
  const { results } = await db.prepare(`SELECT id,period_end periodEnd,accession,form,filed_at filedAt,fetched_at fetchedAt,title,source_url sourceUrl,content,fiscal_year fiscalYear,fiscal_quarter fiscalQuarter
    FROM company_transcripts WHERE ticker=? AND status='ready' AND content IS NOT NULL AND period_end>=? ORDER BY period_end DESC`).bind(ticker, sincePeriodEnd)
    .all<{ id: string; periodEnd: string; accession: string; form: string; filedAt: string; fetchedAt: string | null; title: string | null; sourceUrl: string | null; content: string; fiscalYear: number; fiscalQuarter: 1 | 2 | 3 | 4 }>();
  if (!results.length) return [];
  const labels = (await labelsInSequence(db, [ticker])).labels.get(ticker);
  return results.filter(row => {
    const label = labels?.get(row.periodEnd);
    return !label || (label.fiscalYear === row.fiscalYear && label.quarter === row.fiscalQuarter);
  }).map(row => ({ ...row, title: row.title ?? `${ticker} earnings call transcript`, sourceUrl: row.sourceUrl ?? '' }));
}

/** The library row for an earnings release: its own filing's row, else the period that ended in the 100 days before it. */
export async function transcriptForEvent(db: D1Database, ticker: string, accession: string, eventDate: string): Promise<{ status: string; fiscalYear: number | null; fiscalQuarter: number | null } | null> {
  const since = new Date(Date.parse(`${eventDate}T00:00:00Z`) - 100 * 86_400_000).toISOString().slice(0, 10);
  return db.prepare(`SELECT status,fiscal_year fiscalYear,fiscal_quarter fiscalQuarter FROM company_transcripts WHERE ticker=? AND (accession=? OR (period_end>=? AND period_end<?))
    ORDER BY accession=? DESC, period_end DESC LIMIT 1`).bind(ticker, accession, since, eventDate, accession).first();
}

type QueueRow = TranscriptItem & { raw_key: string; form: string; attempts: number };
class SourceMissing extends Error {}

/**
 * The fiscal quarter a row's call is filed under. A periodic report declares it (the SEC reports' recorded period, else
 * the document's DEI); a 6-K or earnings 8-K counts on from the issuer's newest fiscal year end, read from its archived
 * annual report when no label of the company's gives one. The label is then put in sequence with the company's others.
 */
async function labelRow(env: AnalysisEnv, row: QueueRow): Promise<FiscalLabel | null> {
  const db = env.DB!;
  const known = async () => [...((await labelsInSequence(db, [row.ticker])).labels.get(row.ticker)?.values() ?? [])].filter(l => l.periodEnd !== row.periodEnd);
  const declared = async (target: { raw_key: string; form: string; periodEnd: string; accession: string; filingUrl: string }): Promise<FiscalLabel | null> => {
    const recorded = await db.prepare('SELECT payload FROM sec_cache WHERE cache_key=?').bind(`sec:fiscal-period:v1:${row.ticker}:${target.accession}`).first<{ payload: string }>();
    let period = recorded ? JSON.parse(recorded.payload) as SecFiscalPeriod | null : null;
    if (period?.periodEnd !== target.periodEnd) {
      if (!target.raw_key) return null;
      const object = await env.SEC_FILINGS.get(target.raw_key);
      if (!object) throw new SourceMissing(target.raw_key);
      period = parseFiscalPeriod(await object.text(), { form: target.form, reportDate: target.periodEnd, accessionNumber: target.accession, documentUrl: target.filingUrl });
    }
    // DEI annual focus maps to the fourth-quarter call. Never guess from calendar months.
    const quarter = period ? quarterNumber(period.fiscalPeriod) : null;
    return period && quarter ? { fiscalYear: period.fiscalYear, quarter, periodEnd: target.periodEnd } : null;
  };
  let own: FiscalLabel | null = null;
  if (/^(?:6-K|8-K)/.test(row.form)) {
    own = quarterAfterYearEnd(await known(), row.periodEnd);
    if (!own) {
      // The newest annual report archived for the quarter's year end or before it, whether or not the library has a row
      // for its period: a release for the fourth quarter matches that annual report's year.
      const [from, to] = range(`sec:disclosure-audit:v1:${row.ticker}:`);
      const annual = await db.prepare(`SELECT json_extract(payload,'$.rawKey') raw_key,json_extract(payload,'$.source.form') form,json_extract(payload,'$.source.reportDate') periodEnd,
          json_extract(payload,'$.source.accessionNumber') accession,json_extract(payload,'$.source.documentUrl') filingUrl FROM sec_cache
        WHERE cache_key >= ? AND cache_key < ? AND json_extract(payload,'$.source.form') IN ('20-F','20-F/A','10-K','10-K/A','40-F','40-F/A') AND json_extract(payload,'$.source.reportDate') <= ?
          AND json_extract(payload,'$.rawKey') IS NOT NULL ORDER BY json_extract(payload,'$.source.reportDate') DESC,json_extract(payload,'$.source.filedAt') DESC LIMIT 1`)
        .bind(from, to, row.periodEnd).first<{ raw_key: string; form: string; periodEnd: string; accession: string; filingUrl: string }>();
      const year = annual ? await declared(annual) : null;
      if (year?.quarter === 4) own = year.periodEnd === row.periodEnd ? year : quarterAfterYearEnd([...await known(), year], row.periodEnd);
    }
  } else own = await declared({ raw_key: row.raw_key, form: row.form, periodEnd: row.periodEnd, accession: row.accession, filingUrl: row.filingUrl });
  if (!own) return null;
  return inFiscalSequence([...await known(), own]).find(l => l.periodEnd === row.periodEnd)!;
}

const WEB_TRANSCRIPT_DAILY_CAP = 25;

async function companyDisplayName(db: D1Database, ticker: string): Promise<string | null> {
  const cached = await db.prepare("SELECT json_extract(payload, '$.company.name') name FROM sec_cache WHERE cache_key = ?")
    .bind(`sec:filings:${ticker}`).first<{ name: string | null }>().catch(() => null);
  if (cached?.name?.trim()) return cached.name.trim();
  return null;
}

export async function ensureEarningsTranscriptQueued(
  env: AnalysisEnv,
  input: { ticker: string; periodEnd: string; accession: string; form: string; filingUrl: string; filedAt: string; rawKey?: string | null },
  now = new Date(),
): Promise<void> {
  if (!env.DB || !/^\d{4}-\d{2}-\d{2}$/.test(input.periodEnd)) return;
  const ticker = input.ticker.trim().toUpperCase();
  const stamp = now.toISOString();
  await env.DB.prepare(`INSERT INTO company_transcripts(id,ticker,period_end,accession,form,filing_url,filed_at,raw_key,next_attempt_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(ticker,period_end) DO NOTHING`)
    .bind(`${ticker}-${input.periodEnd}`, ticker, input.periodEnd, input.accession, input.form, input.filingUrl, input.filedAt, input.rawKey ?? '', stamp, stamp)
    .run().catch(() => undefined);
}

export type ManualTranscriptInput = {
  ticker: string;
  periodEnd: string;
  fiscalYear?: number;
  fiscalQuarter?: 1 | 2 | 3 | 4;
  title?: string;
  sourceUrl?: string;
  content: string;
  accession?: string;
};

export async function upsertManualTranscript(
  env: AnalysisEnv,
  input: ManualTranscriptInput,
  now = new Date(),
): Promise<{ id: string; ticker: string; periodEnd: string; fiscalYear: number; fiscalQuarter: 1 | 2 | 3 | 4; characters: number }> {
  const db = env.DB!;
  const ticker = input.ticker.trim().toUpperCase();
  const periodEnd = input.periodEnd.slice(0, 10);
  const content = input.content.trim();
  if (!/^[A-Z][A-Z0-9.-]{0,11}$/.test(ticker)) throw new Error('Invalid ticker');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(periodEnd)) throw new Error('Invalid periodEnd');
  if (content.length < 1500) throw new Error('Transcript content too short');

  const existing = await db.prepare(`SELECT fiscal_year fiscalYear, fiscal_quarter fiscalQuarter, accession, form, filing_url filingUrl, filed_at filedAt, raw_key rawKey
    FROM company_transcripts WHERE ticker = ? AND period_end = ? LIMIT 1`)
    .bind(ticker, periodEnd).first<{ fiscalYear: number | null; fiscalQuarter: number | null; accession: string; form: string; filingUrl: string; filedAt: string; rawKey: string }>().catch(() => null);
  const filingRow = !existing ? await db.prepare(`SELECT accession_number accession, form, document_url filingUrl, filing_date filedAt
    FROM sec_filings WHERE ticker = ? AND substr(report_date, 1, 10) = ? ORDER BY filing_date DESC LIMIT 1`)
    .bind(ticker, periodEnd).first<{ accession: string; form: string; filingUrl: string; filedAt: string }>().catch(() => null) : null;

  let fiscalYear = input.fiscalYear ?? existing?.fiscalYear ?? undefined;
  let fiscalQuarter = input.fiscalQuarter ?? (existing?.fiscalQuarter && [1, 2, 3, 4].includes(existing.fiscalQuarter) ? existing.fiscalQuarter as 1 | 2 | 3 | 4 : undefined);
  if (!fiscalYear || !fiscalQuarter) {
    const seq = (await labelsInSequence(db, [ticker])).labels.get(ticker)?.get(periodEnd);
    if (seq) {
      fiscalYear ??= seq.fiscalYear;
      fiscalQuarter ??= seq.quarter;
    } else {
      const yr = Number(periodEnd.slice(0, 4));
      const month = Number(periodEnd.slice(5, 7));
      fiscalYear ??= yr;
      fiscalQuarter ??= (Math.min(4, Math.max(1, Math.ceil(month / 3))) as 1 | 2 | 3 | 4);
    }
  }

  const stamp = now.toISOString();
  const id = `${ticker}-${periodEnd}`;
  const title = input.title?.trim() || `${ticker} Q${fiscalQuarter} FY${fiscalYear} earnings call transcript`;
  const sourceUrl = input.sourceUrl?.trim() || existing?.filingUrl || filingRow?.filingUrl || '';
  const accession = input.accession?.trim() || existing?.accession || filingRow?.accession || `manual-${periodEnd}`;
  const form = existing?.form || filingRow?.form || 'TRANSCRIPT';
  const filedAt = existing?.filedAt || filingRow?.filedAt || stamp.slice(0, 10);
  const rawKey = existing?.rawKey || '';

  await db.batch([
    db.prepare(`INSERT INTO company_transcripts(id,ticker,period_end,accession,form,filing_url,filed_at,raw_key,fiscal_year,fiscal_quarter,status,title,source_url,content,characters,attempts,error_code,next_attempt_at,lease_until,fetched_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,'ready',?,?,?,?,0,NULL,?,NULL,?,?)
      ON CONFLICT(ticker,period_end) DO UPDATE SET
        fiscal_year=COALESCE(excluded.fiscal_year, company_transcripts.fiscal_year),
        fiscal_quarter=COALESCE(excluded.fiscal_quarter, company_transcripts.fiscal_quarter),
        status='ready', title=excluded.title, source_url=excluded.source_url, content=excluded.content, characters=excluded.characters,
        error_code=NULL, fetched_at=excluded.fetched_at, updated_at=excluded.updated_at, lease_until=NULL`)
      .bind(id, ticker, periodEnd, accession, form, sourceUrl, filedAt, rawKey, fiscalYear, fiscalQuarter, title, sourceUrl, content, content.length, stamp, stamp, stamp),
    outboxStatement(db, {
      type: 'transcript.stored',
      ticker,
      causeId: null,
      detail: { transcriptId: id, periodEnd, fiscalYear, fiscalQuarter, provider: 'manual' },
    }, stamp, { sql: "EXISTS(SELECT 1 FROM company_transcripts WHERE id=? AND status='ready' AND fetched_at=?)", binds: [id, stamp] }),
  ]);
  await flushOutbox(env).catch(() => 0);
  return { id, ticker, periodEnd, fiscalYear, fiscalQuarter, characters: content.length };
}

export type SyncTranscriptOptions = {
  ticker?: string;
  periodEnd?: string;
  force?: boolean;
};

export async function syncTranscript(
  env: AnalysisEnv,
  now = new Date(),
  fetcher: typeof fetch = fetch,
  causeId: string | null = null,
  options: SyncTranscriptOptions = {},
) {
  const webAvailable = researchSearchConfigured(env);
  if (env.TRANSCRIPTS_ENABLED !== 'true' || !env.DB || (!env.ALPHA_VANTAGE_API_KEY && !webAvailable)) return { status: 'disabled' };
  const policy = await companyPolicyEnvironment(env);
  // Fetch transcripts for companies with any upper feature (`filings`, `tree`, or `valuation`) enabled.
  const targetTicker = options.ticker?.trim().toUpperCase() || null;
  const targetPeriod = options.periodEnd?.slice(0, 10) || null;
  const enabledTickers = [...new Set(FEATURES.flatMap(f => featureTickersFor(policy, f)))].sort();
  const scopeTickers = targetTicker ? [targetTicker] : enabledTickers;
  if (!scopeTickers.length) return { status: 'idle' };
  const stamp = now.toISOString();
  await seedTranscripts(env, now, scopeTickers);
  if (targetTicker && targetPeriod) {
    const filingRow = await env.DB.prepare(`SELECT accession_number accession, form, document_url filingUrl, filing_date filedAt
      FROM sec_filings WHERE ticker = ? AND substr(report_date, 1, 10) = ?
      ORDER BY CASE WHEN form IN ('10-Q','10-K','20-F','40-F') THEN 0 ELSE 1 END, filing_date DESC LIMIT 1`)
      .bind(targetTicker, targetPeriod).first<{ accession: string; form: string; filingUrl: string; filedAt: string }>().catch(() => null);
    if (filingRow) {
      await ensureEarningsTranscriptQueued(env, { ticker: targetTicker, periodEnd: targetPeriod, accession: filingRow.accession, form: filingRow.form, filingUrl: filingRow.filingUrl, filedAt: filingRow.filedAt });
    }
  }
  await relabelTranscripts(env.DB, stamp);

  const avCap = Number(env.TRANSCRIPT_DAILY_CALLS) > 0 ? Number(env.TRANSCRIPT_DAILY_CALLS) : 25;
  const day = stamp.slice(0, 10);
  const [avSpentRow, webSpentRow] = await Promise.all([
    env.DB.prepare("SELECT units FROM feature_budget WHERE day=? AND feature='transcript'").bind(day).first<{ units: number }>(),
    env.DB.prepare("SELECT units FROM feature_budget WHERE day=? AND feature='transcript_web'").bind(day).first<{ units: number }>(),
  ]);
  const avRemaining = env.ALPHA_VANTAGE_API_KEY ? Math.max(0, avCap - (avSpentRow?.units ?? 0)) : 0;
  const webRemaining = webAvailable ? Math.max(0, WEB_TRANSCRIPT_DAILY_CAP - (webSpentRow?.units ?? 0)) : 0;
  if (avRemaining <= 0 && webRemaining <= 0) return { status: 'daily_budget' };

  const lease = new Date(now.getTime() + 120_000).toISOString();
  const forceTarget = Boolean(targetTicker && options.force);
  const row = await env.DB.prepare(`UPDATE company_transcripts SET status='fetching',lease_until=?,updated_at=? WHERE id=(
    SELECT id FROM company_transcripts WHERE ticker IN (SELECT value FROM json_each(?))
      ${targetPeriod ? 'AND period_end = ?' : ''}
      AND (${forceTarget
        ? "status IN ('queued','retry','unavailable','needs_period') OR (status='fetching' AND lease_until<=?)"
        : "(status IN ('queued','retry') AND next_attempt_at<=?) OR (status='fetching' AND lease_until<=?)"})
    ORDER BY period_end DESC,ticker LIMIT 1) RETURNING *,${columns}`)
    .bind(
      lease,
      stamp,
      JSON.stringify(scopeTickers),
      ...(targetPeriod ? [targetPeriod] : []),
      ...(forceTarget ? [stamp] : [stamp, stamp]),
    ).first<QueueRow>();
  if (!row) return { status: 'idle', ...(targetTicker ? { ticker: targetTicker, ...(targetPeriod ? { period: targetPeriod } : {}) } : {}) };

  const finish = async (status: string, code: string | null, next = stamp, uncount = false) => {
    await env.DB!.prepare(`UPDATE company_transcripts SET status=?,error_code=?,next_attempt_at=?,attempts=attempts-?,lease_until=NULL,updated_at=? WHERE id=? AND lease_until=?`)
      .bind(status, code, next, uncount ? 1 : 0, stamp, row.id, lease).run();
    return { status, ticker: row.ticker, period: row.periodEnd, ...(code ? { code } : {}) };
  };
  const tomorrow = new Date(now); tomorrow.setUTCHours(24, 10, 0, 0);

  try {
    const label = await labelRow(env, row);
    if (!label) return await finish('needs_period', /^(?:6-K|8-K)/.test(row.form) ? 'FISCAL_YEAR_UNKNOWN' : 'FISCAL_PERIOD_UNKNOWN');
    await env.DB.prepare('UPDATE company_transcripts SET fiscal_year=?,fiscal_quarter=? WHERE id=? AND lease_until=?')
      .bind(label.fiscalYear, label.quarter, row.id, lease).run();

    let material: TranscriptDocument | null = null;
    let provider: 'alpha-vantage' | 'web-search' | null = null;
    let lastCode: string | null = null;
    let burstOnly = false;

    if (env.ALPHA_VANTAGE_API_KEY && avRemaining > 0) {
      const reserved = await env.DB.prepare("INSERT INTO feature_budget(day,feature,units) VALUES(?,'transcript',1) ON CONFLICT(day,feature) DO UPDATE SET units=units+1 WHERE units<? RETURNING units")
        .bind(day, avCap).first();
      if (reserved) {
        try {
          const avDoc = await new AlphaVantageTranscriptProvider(env.ALPHA_VANTAGE_API_KEY, fetcher).fetch(row.ticker, { fiscalYear: label.fiscalYear, quarter: label.quarter, date: row.filedAt });
          if (avDoc?.text) {
            material = avDoc;
            provider = 'alpha-vantage';
          } else {
            lastCode = 'PROVIDER_NO_TRANSCRIPT';
          }
        } catch (avError) {
          const message = (avError instanceof Error ? avError.message : 'Unknown failure')
            .replaceAll(env.ALPHA_VANTAGE_API_KEY, '[redacted]').replace(/https?:\/\/\S+/g, '[url]').slice(0, 300);
          const detail = avError instanceof TranscriptQuotaError ? avError.detail : undefined;
          console.error(JSON.stringify({ event: 'transcript-library-error', provider: 'alpha-vantage', ticker: row.ticker, period: row.periodEnd, message, ...(detail ? { providerDetail: detail } : {}) }));
          if (avError instanceof TranscriptQuotaError && avError.scope === 'burst') {
            lastCode = 'PROVIDER_THROTTLED';
            burstOnly = true;
          } else if (avError instanceof TranscriptQuotaError) {
            await env.DB.prepare("INSERT INTO feature_budget(day,feature,units) VALUES(?,'transcript',?) ON CONFLICT(day,feature) DO UPDATE SET units=MAX(units,excluded.units)").bind(day, avCap).run();
            lastCode = 'PROVIDER_DAILY_LIMIT';
          } else if (avError instanceof TranscriptAccessError) {
            lastCode = 'PROVIDER_ACCESS';
          } else {
            lastCode = 'PROVIDER_ERROR';
          }
        }
      }
    }

    if (!material && webAvailable && webRemaining > 0) {
      const reservedWeb = await env.DB.prepare("INSERT INTO feature_budget(day,feature,units) VALUES(?,'transcript_web',1) ON CONFLICT(day,feature) DO UPDATE SET units=units+1 WHERE units<? RETURNING units")
        .bind(day, WEB_TRANSCRIPT_DAILY_CAP).first();
      if (reservedWeb) {
        try {
          const companyName = await companyDisplayName(env.DB, row.ticker);
          const webDoc = await new WebTranscriptProvider(env).fetch({
            ticker: row.ticker,
            companyName,
            fiscalYear: label.fiscalYear,
            quarter: label.quarter,
            periodEnd: row.periodEnd,
            filedAt: row.filedAt,
          });
          if (webDoc?.text) {
            material = webDoc;
            provider = 'web-search';
          } else {
            lastCode = lastCode && lastCode !== 'PROVIDER_NO_TRANSCRIPT' ? lastCode : 'PROVIDER_NO_TRANSCRIPT';
            burstOnly = false;
          }
        } catch (webError) {
          const message = (webError instanceof Error ? webError.message : 'Web fallback failed').slice(0, 300);
          console.error(JSON.stringify({ event: 'transcript-library-error', provider: 'web-search', ticker: row.ticker, period: row.periodEnd, message }));
          lastCode = 'PROVIDER_ERROR';
          burstOnly = false;
        }
      }
    }

    if (!material?.text) {
      if (burstOnly) {
        return await finish('retry', 'PROVIDER_THROTTLED', new Date(now.getTime() + THROTTLE_WAIT_MS).toISOString(), true);
      }
      if (lastCode === 'PROVIDER_DAILY_LIMIT' && !webAvailable) {
        return await finish('retry', 'PROVIDER_DAILY_LIMIT', tomorrow.toISOString(), true);
      }
      await env.DB.prepare('UPDATE company_transcripts SET attempts=attempts+1 WHERE id=? AND lease_until=?').bind(row.id, lease).run();
      return await finish(row.attempts >= 2 ? 'unavailable' : 'retry', lastCode ?? 'PROVIDER_NO_TRANSCRIPT', tomorrow.toISOString());
    }

    await env.DB.batch([
      env.DB.prepare(`UPDATE company_transcripts SET status='ready',title=?,source_url=?,content=?,characters=?,error_code=NULL,fetched_at=?,updated_at=?,lease_until=NULL WHERE id=? AND lease_until=?`)
        .bind(material.title, material.url, material.text, material.text.length, stamp, stamp, row.id, lease),
      outboxStatement(env.DB, {
        type: 'transcript.stored',
        ticker: row.ticker,
        causeId,
        detail: { transcriptId: row.id, periodEnd: row.periodEnd, fiscalYear: label.fiscalYear, fiscalQuarter: label.quarter, provider: provider ?? 'unknown' },
      }, stamp, { sql: "EXISTS(SELECT 1 FROM company_transcripts WHERE id=? AND status='ready' AND fetched_at=?)", binds: [row.id, stamp] }),
    ]);
    await flushOutbox(env).catch(() => 0);
    return { status: 'ready', ticker: row.ticker, period: row.periodEnd, characters: material.text.length, provider, sourceUrl: material.url };
  } catch (error) {
    if (error instanceof SourceMissing) return finish('retry', 'SOURCE_MISSING', tomorrow.toISOString());
    const message = (error instanceof Error ? error.message : 'Unknown failure')
      .replaceAll(env.ALPHA_VANTAGE_API_KEY ?? '', '[redacted]').replace(/https?:\/\/\S+/g, '[url]').slice(0, 300);
    console.error(JSON.stringify({ event: 'transcript-library-error', ticker: row.ticker, period: row.periodEnd, message }));
    return finish(row.attempts >= 2 ? 'unavailable' : 'retry', 'PROVIDER_ERROR', tomorrow.toISOString());
  }
}

export async function listTranscripts(env: AnalysisEnv, url: URL): Promise<TranscriptList> {
  const ticker = (url.searchParams.get('ticker') ?? '').toUpperCase(), offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
  const where = ticker ? 'WHERE ticker=?' : '', args = ticker ? [ticker] : [];
  const rows = await env.DB!.prepare(`SELECT ${columns} FROM company_transcripts ${where} ORDER BY period_end DESC,ticker LIMIT 100 OFFSET ?`).bind(...args, offset).all<TranscriptItem>();
  const count = await env.DB!.prepare(`SELECT count(*) n FROM company_transcripts ${where}`).bind(...args).first<{ n: number }>();
  const companies = await env.DB!.prepare('SELECT DISTINCT ticker FROM company_transcripts ORDER BY ticker').bind().all<{ ticker: string }>();
  return { transcripts: rows.results, companies: companies.results.map(r => r.ticker), total: count?.n ?? 0, offset, enabled: env.TRANSCRIPTS_ENABLED === 'true' };
}
export async function transcriptDetail(env: AnalysisEnv, id: string): Promise<TranscriptDetail | null> {
  return env.DB!.prepare(`SELECT ${columns},content FROM company_transcripts WHERE id=?`).bind(id).first<TranscriptDetail>();
}
