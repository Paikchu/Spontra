import type { BusinessFlowQuarter } from '../business-flow-contract.ts';
import type { RevenueHistoryQuarter } from '../revenue-history-contract.ts';
import { discoveryStateKey, type CollectableFiling } from '../../sec-archive/discovery-state.ts';
import { historyForIssuer, historyKey } from './history.ts';
import type { SecReader } from './provider.ts';
import { extractDisclosedQuarters, type DocumentSource } from './parser.ts';
import { checkCompleteFlow } from '../runtime/completeness.ts';
import { edgarArchiveCik } from '../../sec-archive/sec-sources.ts';
import { SEC_DOCUMENT_MAX_BYTES } from '../runtime/limits.ts';
import type { MaterialSnapshot } from '../../filing-material/contract.ts';
import { materialTables, noteLabels, READ_NOTE_VERSION, readWithNote, recheckPositions, type RejectedNote, type NoteModel, type NoteOutcome, type ReadNote } from './read-note.ts';

/** A filing collection has not read yet, from discovery's listing and the filing index. */
export type NewFiling = { accession: string; form: string; filedAt: string; reportDate: string | null; url: string };
const DAY = 86_400_000;
const periodic = (form: string) => /^(?:10-[QK]|20-F|40-F)(?:\/A)?$/.test(form);
const release = (q: BusinessFlowQuarter) => /^Earnings release/i.test(q.sources[0]?.title ?? '');
const replacesRelease = (filing: NewFiling, quarter: BusinessFlowQuarter) => {
  const source = quarter.sources[0];
  const published = source?.publishedAt ?? quarter.reportedAt;
  if (!source?.id || !published || !/^10-[QK](?:\/A)?$/.test(filing.form)) return false;
  const from8K = /^(?:Earnings release \(Form |SEC (?:filing )?)8-K\b/i.test(source.title) || /^SEC 8-K\b/i.test(quarter.basisLabel);
  return from8K && !!filing.accession && filing.accession !== source.id
    && filing.reportDate === quarter.periodEnd && filing.filedAt >= published.slice(0, 10);
};

/**
 * The filings that may report a quarter after the newest published one, oldest first, or null before discovery has listed them.
 * Only unresolved releases and 10-Qs get a one-time deterministic check on a future collection.
 * Before the newest quarter has ended 70 days, only a quarterly report
 * replacing an earnings release can add to it. A 10-Q or 10-K for the announced period can arrive the same day.
 */
export async function newFilings(db: D1Database, ticker: string, cik: string, newest: BusinessFlowQuarter): Promise<NewFiling[] | null> {
  // Discovery's own listing, not the reports index (sec_filings): a data-only issuer has no reports index, and the
  // index is written after collection starts. Null while discovery has not recorded the listing's details.
  const listed = await db.prepare("SELECT json_extract(payload, '$.collected') collected FROM sec_cache WHERE cache_key = ?").bind(discoveryStateKey(ticker)).first<{ collected: string | null }>();
  if (!listed?.collected) return null;
  let filings: CollectableFiling[] = [];
  try { filings = JSON.parse(listed.collected); } catch { return null; }
  if (!filings.length) return [];
  const read = new Set((await db.prepare(`SELECT accession FROM filing_read_notes WHERE cik = ? AND version = ?
    AND NOT (COALESCE(status,'') = 'unresolved' AND form IN ('8-K','10-Q') AND COALESCE(route,'') <> 'rechecked')
    AND accession IN (${filings.map(() => '?').join(',')})`)
    .bind(cik, READ_NOTE_VERSION, ...filings.map(f => f.accession)).all<{ accession: string }>()).results.map(r => r.accession));
  const sourceFiled = newest.sources[0]?.publishedAt ?? newest.reportedAt ?? newest.periodEnd;
  const quarterOver = new Date(Date.parse(newest.periodEnd) + 70 * DAY).toISOString().slice(0, 10);
  return [...new Map(filings.filter(f => !read.has(f.accession)).map(f => [f.accession, f])).values()]
    .filter(f => replacesRelease(f, newest)
      || (f.filedAt > sourceFiled && (f.filedAt >= quarterOver || (release(newest) && periodic(f.form)))))
    .sort((a, b) => a.filedAt.localeCompare(b.filedAt) || a.accession.localeCompare(b.accession))
    .map(f => ({ accession: f.accession, form: f.form, filedAt: f.filedAt, reportDate: periodic(f.form) ? f.reportDate : null, url: f.url }));
}

export async function issuerHistory(db: D1Database, cik: string, ticker: string): Promise<RevenueHistoryQuarter[]> {
  const row = await db.prepare('SELECT payload FROM sec_cache WHERE cache_key = ?').bind(historyKey(cik)).first<{ payload: string }>();
  try { return row ? historyForIssuer(JSON.parse(row.payload), cik, ticker)?.quarters ?? [] : []; } catch { return []; }
}

/**
 * Reads one new filing with its read note and keeps the note, so an unresolved result cannot spend model budget again, with
 * the problems of every note turned down on the way. A note the model could not make reconcile is kept as unresolved; a spent daily budget keeps
 * nothing, so the filing is read when budget is back. The previous note of the same kind of filing (an earnings release
 * or a periodic report) is offered for reuse.
 */
export async function readNewFiling(db: D1Database, reader: SecReader, model: NoteModel, filing: NewFiling,
  issuer: { cik: string; ticker: string; published: BusinessFlowQuarter[]; history: RevenueHistoryQuarter[] }, reserve: () => Promise<boolean>): Promise<NoteOutcome> {
  if (!reader.material) throw new Error('FILING_MATERIAL_READER_REQUIRED');
  const material = await reader.material({ ...filing, cik: issuer.cik });
  const text = material.blocks.flatMap(block => block.kind !== 'code' && block.range ? [block.readingText ?? block.text ?? ''] : []).join('\n\n');
  // The note reader searches for a quarter after its baseline. For a formal filing use the preceding quarter,
  // so the announcement cannot hide the report date or serve as its own historical comparison.
  const newest = issuer.published[0];
  const replacing = newest && replacesRelease(filing, newest);
  const context = { tables: materialTables(material), text,
    published: replacing ? issuer.published.slice(1) : issuer.published,
    history: replacing ? issuer.history.filter(q => q.periodEnd < newest.periodEnd) : issuer.history,
    source: { accession: filing.accession, url: filing.url, filedAt: filing.filedAt, form: filing.form, material: material.ref } };
  const priorFailure = await db.prepare(`SELECT rejected_json, issues_json FROM filing_read_notes
    WHERE cik=? AND accession=? AND version=? AND status='unresolved'`)
    .bind(issuer.cik, filing.accession, READ_NOTE_VERSION).first<{ rejected_json: string; issues_json: string }>();
  // This path is reached only on normal collection. A failed filing never spends
  // another model call just because our deterministic checks have improved.
  let outcome = await readFormalQuarter(reader, material, filing, issuer, !!replacing);
  if (priorFailure) {
    const rejected = savedArray(priorFailure.rejected_json).filter((r): r is RejectedNote =>
      !!r && typeof r === "object" && "problems" in r && Array.isArray(r.problems) && "note" in r);
    if (!outcome) outcome = recheckPositions(context, rejected);
    if (!outcome) {
      await db.prepare("UPDATE filing_read_notes SET route='rechecked' WHERE cik=? AND accession=? AND version=? AND status='unresolved'")
        .bind(issuer.cik, filing.accession, READ_NOTE_VERSION).run();
      const issues = savedArray(priorFailure.issues_json).filter((s): s is string => typeof s === "string");
      return { quarter: null, note: null, route: 'rechecked', attempts: 0,
        issues: issues.length ? issues : ["No saved placement reconciles with the verified figures"], replaces: false, rejected };
    }
    outcome.rejected = rejected;
  }
  if (!outcome) {
    const kind = periodic(filing.form) ? "form NOT LIKE '8-K%' AND form NOT LIKE '6-K%'" : "(form LIKE '8-K%' OR form LIKE '6-K%')";
    const last = await db.prepare(`SELECT note_json, labels_json FROM filing_read_notes WHERE cik = ? AND version = ? AND status = 'read' AND note_json IS NOT NULL AND labels_json IS NOT NULL AND ${kind} ORDER BY updated_at DESC LIMIT 1`)
      .bind(issuer.cik, READ_NOTE_VERSION).first<{ note_json: string; labels_json: string }>();
    let previous: { note: ReadNote; labels: Record<string, string> } | null = null;
    try { previous = last ? { note: JSON.parse(last.note_json), labels: JSON.parse(last.labels_json) } : null; } catch { previous = null; }
    outcome = await readWithNote(context, model, { ticker: issuer.ticker, previous, reportDate: filing.reportDate, reserve });
  }
  if (outcome.budget) return outcome;
  if (replacing && outcome.quarter) {
    if (outcome.quarter.periodEnd !== filing.reportDate) {
      outcome.issues.push(`Expected the announced quarter ending ${filing.reportDate}, read ${outcome.quarter.periodEnd}`);
      outcome.quarter = null;
    } else outcome.replaces = true;
  }
  // A filing that prints no published amount anywhere (a 6-K notice) or whose note dates no newer quarter reports none.
  const status = outcome.quarter ? 'read' : outcome.nothing || (outcome.note && !outcome.note.period) ? 'no-quarter' : 'unresolved';
  const issues = outcome.nothing ? ['no table of the filing prints an already published amount'] : outcome.issues;
  await db.prepare(`INSERT INTO filing_read_notes (accession,cik,ticker,form,version,status,period_end,route,attempts,note_json,labels_json,quarter_json,issues_json,rejected_json,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(accession) DO UPDATE SET version=excluded.version,status=excluded.status,period_end=excluded.period_end,route=excluded.route,
    attempts=excluded.attempts,note_json=excluded.note_json,labels_json=excluded.labels_json,quarter_json=excluded.quarter_json,issues_json=excluded.issues_json,rejected_json=excluded.rejected_json,updated_at=excluded.updated_at`)
    .bind(filing.accession, issuer.cik, issuer.ticker, filing.form, READ_NOTE_VERSION, status, outcome.quarter?.periodEnd ?? null, outcome.route, outcome.attempts,
      outcome.note ? JSON.stringify(outcome.note) : null, outcome.note && outcome.quarter ? JSON.stringify(noteLabels(outcome.note, context.tables)) : null,
      outcome.quarter ? JSON.stringify(outcome.quarter) : null, JSON.stringify(issues.slice(0, 20)),
      JSON.stringify(outcome.rejected.map(r => ({ route: r.route, problems: r.problems.slice(0, 20), note: r.note }))), new Date().toISOString()).run();
  return outcome;
}

function savedArray(json: string): unknown[] {
  try {
    const entries = JSON.parse(json);
    return Array.isArray(entries) ? entries : [];
  } catch { return []; }
}

/** A verified quarterly instance takes precedence over an inferred table layout.
 * The adjacent period and the existing publication checks remain mandatory. */
async function readFormalQuarter(reader: SecReader, material: MaterialSnapshot, filing: NewFiling,
  issuer: { cik: string; ticker: string; published: BusinessFlowQuarter[] }, replacing: boolean): Promise<NoteOutcome | null> {
  if (filing.form !== '10-Q' || !filing.reportDate || !reader.archived) return null;
  const previous = issuer.published[replacing ? 1 : 0];
  const main = material.documents.find(d => d.url === filing.url && d.type === filing.form);
  if (!main || main.bytes > SEC_DOCUMENT_MAX_BYTES || !previous || material.filing.reportDate !== filing.reportDate
    || material.ref.accession !== filing.accession || material.ref.ticker !== issuer.ticker
    || edgarArchiveCik(filing.url) !== Number(issuer.cik) || !filing.url.includes('/' + filing.accession.replaceAll('-', '') + '/')) return null;
  const html = await reader.archived(filing.url);
  if (!html || !/<ix:nonFraction\b/i.test(html)) return null;
  const source: DocumentSource = {
    url: filing.url, cik: issuer.cik, accession: filing.accession, filedAt: filing.filedAt,
    industry: previous.incomeModel === 'financial' || previous.incomeModel === 'insurance' ? previous.incomeModel : 'standard',
  };
  const result = extractDisclosedQuarters(html, source);
  const matches = result.quarters.filter(q => q.periodEnd === filing.reportDate && q.sources.some(s => s.id === filing.accession));
  if (result.issues.length || matches.length !== 1) return null;
  const quarter = matches[0]!;
  if (!checkCompleteFlow({ ticker: issuer.ticker, schemaVersion: 'business-flow.v1', fetchedAt: null, quarters: [quarter, previous] }).complete) return null;
  await reader.archive?.(source, html, { form: filing.form, reportDate: filing.reportDate });
  return { quarter, note: null, route: 'xbrl', attempts: 0, issues: [], replaces: replacing, rejected: [] };
}
