import type {RevenueStructure} from "./calculation.ts";
import type {RevenueHistory, RevenueHistoryQuarter} from '../revenue-history-contract.ts';
import {edgarArchiveCik, secArchiveDocumentUrl, secArchiveRoot} from '../../sec-archive/sec-sources.ts';
import {historyQuarterFrom, mergeHistory, readHistory, revenueHistorySchema, validHistoryQuarter} from '../runtime/history.ts';
import { D1CacheStore } from '../../storage/sec-cache.ts';
import {extractVerifiedCurrentQuarters, readReportedFacts, SEC_FLOW_PARSER_VERSION, type DocumentSource, type Fact} from './parser.ts';
import {readFilingDocuments, reportsFinancials, type SecReader} from './provider.ts';
import {extractRevenueHistory, REVENUE_PARSER_VERSION} from './revenue-parser.ts';
import { TICKER_PATTERN } from "../runtime/policy.ts";
import { daysBetween } from "../../../lib/dates.ts";

export const HISTORY_VERSION = `revenue-history.v6:${REVENUE_PARSER_VERSION}:${SEC_FLOW_PARSER_VERSION}`;
export const historyKey = (cik: string) => `sec:revenue-history:v1:${cik}`;
const cursorKey = (cik: string) => `sec:revenue-history-cursor:v1:${cik}`;
const readingKey = (cik: string) => `sec:revenue-history-reading:v1:${cik}`;
const REFRESH_MS = 86400000, LOOKBACK_DAYS = 1185, MAX_DOCUMENTS = 32, MAX_LISTED = 400, NOTICES_PER_STEP = 12, MAX_DOCUMENT_ATTEMPTS = 3;
const FACT_RETENTION_DAYS = 450;

type HistoryDocument = {url: string; accession: string; filedAt: string; periodEnd: string; form: string};
type HistoryCursor = {version: string; ticker: string; industry: DocumentSource['industry']; documents: HistoryDocument[]; index: number; reports?: number; facts: Fact[]; structures?: Record<string, RevenueStructure>; issues: string[]; attempts?: Record<string, number>; partial?: boolean; startedAt: string; finishedAt?: string; read?: string[]};
export type HistoryStepResult = {ticker: string; documents: number; finished: boolean; quarters: number; issues: string[]; partial?: boolean; pendingMaterial?: string; retry?: {accession: string; attempts: number; remaining: number}; resolvedIssues?: string[]};

const REVENUE_TAGS = new Set(['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet', 'RevenuesNetOfInterestExpense', 'Revenue', 'RevenueFromContractsWithCustomers', 'RevenueNotFromContractWithCustomer']);
const local = (tag: string) => tag.split(':').at(-1)!;
const span = (f: {start: string; end: string}) => daysBetween(f.start, f.end);
const dimensionKey = (dimensions: Record<string, string>) => JSON.stringify(Object.entries(dimensions).sort());
const factKey = (f: Fact) => [f.tag, f.currency, dimensionKey(f.dimensions)].join('|');
const uniqueFacts = (facts: Fact[]) => [...new Map([...facts].sort((a, b) => a.precision - b.precision).map(f => [[f.source.accession, f.start, f.end, factKey(f), f.value].join('|'), f])).values()];
const withStructures = (facts: Fact[], structures: Record<string, RevenueStructure> = {}) => facts.map(f => structures[f.source.accession] ? {...f, source: {...f.source, revenueStructure: structures[f.source.accession]}} : f);
const near = (a: number, b: number, tolerance = 1) => Math.abs(a - b) <= tolerance;
const nextDay = (date: string) => new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10);
const validCik = (cik: string) => /^\d{10}$/.test(cik) && Number(cik) > 0;

export function historyForIssuer(raw: unknown, cik: string, ticker: string): RevenueHistory | null {
  if (!validCik(cik) || !TICKER_PATTERN.test(ticker)) return null;
  const parsed = revenueHistorySchema.safeParse(raw);
  if (!parsed.success) return null;
  const sameIssuer = (value: string) => edgarArchiveCik(value) === Number(cik);
  if (!parsed.data.quarters.every(q => sameIssuer(q.source.url) && (!q.dilutedEps || sameIssuer(q.dilutedEps.source.url)) && [...(q.dilutedEps?.lineage ?? []), ...(q.lineage ?? []), ...(q.revenueAdjustments??[]).flatMap(a=>a.lineage??[]), ...q.segments.flatMap(s => [...(s.lineage ?? []), ...(s.children ?? []).flatMap(c => c.lineage ?? [])])].every(lineage => sameIssuer(lineage.url)))) return null;
  return {...parsed.data, ticker};
}

type SubmissionColumns = {form: string[]; accessionNumber: string[]; primaryDocument: string[]; filingDate: string[]; reportDate: string[]; items?: string[]};
const MAX_SUBMISSION_PAGES = 48;

async function listDocuments(cik: string, reader: SecReader, now: Date): Promise<{documents: HistoryDocument[]; industry: DocumentSource['industry']}> {
  const data = await reader.submissions(cik) as {cik: string | number; sic?: string; filings?: {recent?: SubmissionColumns; files?: Array<{name?: string; filingFrom?: string; filingTo?: string}>}};
  if (String(data.cik).padStart(10, '0') !== cik) throw new Error('Issuer identity mismatch');
  const recent = data.filings?.recent;
  if (!recent) throw new Error('Missing submissions');
  const sic = Number(data.sic), industry = sic >= 6300 && sic < 6500 ? 'insurance' : sic >= 6000 && sic < 6300 ? 'financial' : 'standard';
  const cutoff = now.getTime() - LOOKBACK_DAYS * 86400000, documents: HistoryDocument[] = [];
  let prospectus: HistoryDocument | undefined;
  let counted = 0, reachedCutoff = false;
  const full = () => counted >= MAX_DOCUMENTS || documents.length >= MAX_LISTED;
  const scan = (block: SubmissionColumns) => {
    for (let i = 0; i < block.form.length && !full(); i++) {
      if (Date.parse(block.filingDate[i]) < cutoff) { reachedCutoff = true; return; }
      const form = block.form[i];
      if (!/^(?:10-[QK]|20-F|6-K)(?:\/A)?$/.test(form) && form !== '424B4' && !(form === '8-K' && block.items?.[i]?.includes('2.02'))) continue;
      const accession = block.accessionNumber[i], primary = block.primaryDocument[i];
      if (!/^\d{10}-\d{2}-\d{6}$/.test(accession) || !/^[A-Za-z0-9_.-]+\.html?$/.test(primary)) continue;
      const document = {url: secArchiveDocumentUrl(secArchiveRoot(Number(cik), accession), primary), accession, filedAt: block.filingDate[i], periodEnd: block.reportDate[i], form};
      if (form === '424B4') {
        prospectus ??= document;
        continue;
      }
      documents.push(document);
      if (!/^6-K/.test(form)) counted++;
    }
  };
  scan(recent);
  const pages = (data.filings?.files ?? []).filter(page => new RegExp(`^CIK${cik}-submissions-\\d{3}\\.json$`).test(page.name ?? '') && Date.parse(page.filingTo ?? '') >= cutoff)
    .sort((a, b) => (b.filingTo ?? '').localeCompare(a.filingTo ?? '')).slice(0, MAX_SUBMISSION_PAGES);
  for (const page of pages) {
    if (reachedCutoff || full()) break;
    const block = await reader.submissions(cik, page.name) as SubmissionColumns;
    if (!Array.isArray(block.form)) throw new Error('Missing submissions');
    scan(block);
  }
  // A new issuer may have filed interim statements but no annual report yet.
  if (prospectus && !documents.some(d => /^(?:10-K|20-F)/.test(d.form))
    && documents.some(d => d.form === '10-Q' && d.filedAt > prospectus!.filedAt)) documents.push(prospectus);
  documents.sort((a, b) => Number(a.form === '8-K') - Number(b.form === '8-K'));
  return {documents, industry};
}

function historyAmount(quarter: RevenueHistoryQuarter, tag: string, dimensions: Fact['dimensions']): number | undefined {
  const key = dimensionKey(dimensions);
  const nodes = [{value: quarter.revenue, lineage: quarter.lineage}, ...(quarter.revenueAdjustments ?? []), ...quarter.segments.flatMap(s => [s, ...(s.children ?? [])])];
  const match = nodes.find(node => node.lineage?.length && node.lineage.every(l => l.concept === tag && dimensionKey(l.dimensions) === key));
  return match ? Number(match.value) * quarter.scale : undefined;
}

function firstThreeQuarters(history: RevenueHistoryQuarter[], start: string, end: string): RevenueHistoryQuarter[] | undefined {
  const chain: RevenueHistoryQuarter[] = [];
  for (let from = start; chain.length < 3;) {
    const next = history.find(q => q.periodStart === from && span({start: q.periodStart, end: q.periodEnd}) >= 80 && span({start: q.periodStart, end: q.periodEnd}) <= 100);
    if (!next) return undefined;
    chain.push(next); from = nextDay(next.periodEnd);
  }
  return chain[2].periodEnd === end ? chain : undefined;
}

function deriveFourthQuarters(facts: Fact[], cik: string, history: RevenueHistoryQuarter[] = []): RevenueHistoryQuarter[] {
  const quarters: RevenueHistoryQuarter[] = [];
  facts = uniqueFacts(facts);
  const annuals = facts.filter(f => span(f) >= 330 && span(f) <= 380);
  const nineMonths = (f: Fact, annual: Fact) => f.start === annual.start && factKey(f) === factKey(annual) && span(f) >= 230 && span(f) <= 310 && span({start: f.end, end: annual.end}) >= 70 && span({start: f.end, end: annual.end}) <= 110;
  const single = (candidates: Fact[]) => new Set(candidates.map(f => f.value)).size === 1 ? candidates[0] : undefined;
  const byConcept = new Map<string, Fact[]>();
  for (const f of facts) { const key = factKey(f); byConcept.set(key, [...(byConcept.get(key) ?? []), f]); }
  const consistent = (line: Fact) => { const group = byConcept.get(factKey(line))!; return group.filter(f => f.source.accession === line.source.accession).every(f => group.every(g => g.source.accession === f.source.accession || g.start !== f.start || g.end !== f.end || near(g.value, f.value))); };
  for (const end of new Set(annuals.map(f => f.end))) {
    const derived: Fact[] = [];
    for (const annual of annuals.filter(f => f.end === end)) {
      let prior = single(facts.filter(f => f.source.accession === annual.source.accession && nineMonths(f, annual)));
      let bridge = 'same fiscal year, currency, concept and dimensions';
      if (!prior) {
        const candidate = single(facts.filter(f => f.source.accession !== annual.source.accession && f.source.filedAt <= annual.source.filedAt && nineMonths(f, annual)));
        const chain = candidate && firstThreeQuarters(history, candidate.start, candidate.end);
        const amounts = chain?.map(q => q.currency !== candidate!.currency ? undefined : historyAmount(q, candidate!.tag, candidate!.dimensions) ?? single(facts.filter(f => f.start === q.periodStart && f.end === q.periodEnd && factKey(f) === factKey(candidate!)))?.value
          ?? (!Object.keys(candidate!.dimensions).length && REVENUE_TAGS.has(local(candidate!.tag)) && local(candidate!.tag) !== 'RevenueNotFromContractWithCustomer' ? Number(q.revenue) * q.scale : undefined));
        if (candidate && amounts?.every(a => a !== undefined) && near(amounts.reduce((sum, a) => sum + a!, 0), candidate.value, Math.max(1, 10 ** -candidate.precision)) && consistent(annual) && consistent(candidate)) {
          prior = candidate;
          bridge = `same fiscal year, currency, concept and dimensions across the annual report and the third-quarter report (${candidate.source.accession}), whose nine months equal the three quarters already reported`;
        }
      }
      if (prior) derived.push({...annual, start: nextDay(prior.end), context: `derived:${annual.context}-${prior.context}`, value: annual.value - prior.value, precision: Math.min(annual.precision, prior.precision), operands: [annual, prior], formula: `Fourth quarter ${annual.value - prior.value} = full fiscal year ${annual.value} − first nine months ${prior.value}, ${bridge}`});
    }
    for (const annual of annuals.filter(f => f.end === end && !Object.keys(f.dimensions).length && (local(f.tag) === 'RevenueNotFromContractWithCustomer' || (!REVENUE_TAGS.has(local(f.tag)) && f.source.revenueStructure?.arcs.some(a => a.child === f.tag))))) {
      if (derived.some(d => factKey(d) === factKey(annual))) continue;
      const prior = single(facts.filter(f => f.source.filedAt <= annual.source.filedAt && nineMonths(f, annual)));
      const total = derived.find(f => !Object.keys(f.dimensions).length && REVENUE_TAGS.has(local(f.tag)) && local(f.tag) !== 'RevenueNotFromContractWithCustomer');
      if (prior && total && total.start === nextDay(prior.end) && consistent(annual) && consistent(prior)) derived.push({...annual, start: total.start, context: `derived:${annual.context}-${prior.context}`, value: annual.value - prior.value, operands: [annual, prior], formula: `Fourth quarter ${annual.value - prior.value} = full fiscal year ${annual.value} − first nine months ${prior.value}; same concept and dimensions, verified consolidated fiscal-year bridge`});
    }
    const missingAxes = new Set(annuals.filter(f => f.end === end && Object.keys(f.dimensions).filter(a => local(a) !== 'ConsolidationItemsAxis').length === 1 && !derived.some(d => d.operands?.[0] === f)).flatMap(f => Object.keys(f.dimensions).filter(a => local(a) === 'StatementBusinessSegmentsAxis')));
    for (let i = derived.length - 1; i >= 0; i--) if (Object.keys(derived[i].dimensions).some(a => missingAxes.has(a))) derived.splice(i, 1);
    if (!derived.length) continue;
    const source = derived[0].source;
    for (const q of extractVerifiedCurrentQuarters({...source, cik}, derived).quarters) {
      const item = historyQuarterFrom(q, {accession: source.accession, url: source.url, filedAt: source.filedAt, form: '10-K'});
      if (item) quarters.push({...item, fiscalQuarter: 4});
    }
  }
  return quarters;
}

async function readHistoryContents(contents: Awaited<ReturnType<typeof readFilingDocuments>>, document: HistoryDocument, reader: SecReader, cik: string, industry: DocumentSource['industry'], verified: RevenueHistoryQuarter[] = []) {
  const quarters: RevenueHistoryQuarter[] = [], facts: Fact[] = [], issues: string[] = [], structures: Record<string, RevenueStructure> = {};
  for (const content of contents) {
    const revenueStructure = /<ix:nonFraction/i.test(content.html) ? await reader.revenueStructure?.(content.url, document.accession) ?? null : null;
    if (revenueStructure) structures[document.accession] = revenueStructure;
    const source: DocumentSource = {url: content.url, accession: document.accession, filedAt: document.filedAt, cik, industry, ...(content.memberLabels ? {memberLabels: content.memberLabels} : {}), ...(revenueStructure ? {revenueStructure} : {})};
    await reader.archive?.(source, content.html, {form: document.form, reportDate: document.periodEnd});
    if (document.form === '424B4') continue;
    const reported = readReportedFacts(content.html, source);
    const parsed = extractRevenueHistory(content.html, source, document.form, verified, reported);
    quarters.push(...parsed.quarters);
    if (document.form !== '8-K' && !parsed.issues.includes('RESTATEMENT_REVIEW_REQUIRED')) {
      facts.push(...reported.facts.filter(f => (REVENUE_TAGS.has(local(f.tag)) || revenueStructure?.arcs.some(a => a.child === f.tag || a.parent === f.tag)) && span(f) >= 70 && Object.keys(f.dimensions).every(axis => ['StatementBusinessSegmentsAxis', 'ProductOrServiceAxis', 'ConsolidationItemsAxis'].includes(local(axis)))).map(f => ({...f, source: {...f.source, url: content.url}})));
    }
    if (!parsed.quarters.length) issues.push(...parsed.issues.map(issue => `${document.accession}:${issue}`));
  }
  return {quarters, facts: uniqueFacts(facts), issues, structures};
}

export async function runHistoryStep(db: D1Database, reader: SecReader, target: {ticker: string; cik: string}, now = new Date(), maxDocuments = 3, options: {restartFinished?: boolean} = {}): Promise<HistoryStepResult> {
  if (!validCik(target.cik) || !TICKER_PATTERN.test(target.ticker)) throw new Error('Invalid issuer identity');
  const repository = new D1CacheStore(db);
  const stored = (await repository.getCache<HistoryCursor>(cursorKey(target.cik)))?.payload;
  const current = stored && stored.version === HISTORY_VERSION && stored.ticker === target.ticker ? stored : undefined;
  let cursor: HistoryCursor;
  if (!current || (current.finishedAt && (options.restartFinished || now.getTime() - Date.parse(current.finishedAt) >= REFRESH_MS))) {
    const listing = await listDocuments(target.cik, reader, now);
    const previous = current?.finishedAt && current.read ? current : null;
    const listed = new Set(listing.documents.map(d => d.accession));
    const read = new Set((previous?.read ?? []).filter(accession => listed.has(accession)));
    const retained = (previous?.facts ?? []).filter(f => Date.parse(f.source.filedAt) >= now.getTime() - FACT_RETENTION_DAYS * 86400000);
    cursor = {version: HISTORY_VERSION, ticker: target.ticker, industry: listing.industry, documents: listing.documents.filter(d => !read.has(d.accession)), index: 0, facts: retained, structures: previous?.structures ?? {}, issues: [], startedAt: now.toISOString(), read: [...read]};
  } else cursor = current;
  if(!cursor.documents.length&&!cursor.read?.length&&!cursor.issues.includes('NO_SUPPORTED_FILINGS'))cursor.issues.push('NO_SUPPORTED_FILINGS');
  cursor.read ??= [];
  const existing = historyForIssuer((await repository.getCache<unknown>(historyKey(target.cik)))?.payload, target.cik, target.ticker);
  const incoming: RevenueHistoryQuarter[] = [];
  const resolvedIssues: string[] = [];
  let attempted = 0, notices = 0, retry: HistoryStepResult['retry'];
  let pendingMaterial: string | undefined;
  cursor.attempts ??= {};
  const killed = (await repository.getCache<{accession: string; count: number}>(readingKey(target.cik)))?.payload;
  const next = cursor.documents[cursor.index];
  if (killed && next && killed.accession === next.accession) {
    if (killed.count >= MAX_DOCUMENT_ATTEMPTS) {
      cursor.issues = [...new Set([...cursor.issues, `${next.accession}:SOURCE_RETRY_EXHAUSTED`])].slice(-40);
      cursor.partial = true;
      cursor.index++;
    } else maxDocuments = 1;
  }
  while (cursor.index < cursor.documents.length && (cursor.reports ?? 0) < MAX_DOCUMENTS && attempted < maxDocuments && notices < NOTICES_PER_STEP) {
    const document = cursor.documents[cursor.index];
    const temporaryIssue = `${document.accession}:SOURCE_TEMPORARILY_UNAVAILABLE`;
    let reading = false;
    await repository.setCache(readingKey(target.cik), {accession: document.accession, count: killed?.accession === document.accession ? killed.count + 1 : 1}, now.toISOString());
    try {
      const contents = await readFilingDocuments(document.url, reader, document.accession, document.form, { filedAt: document.filedAt, reportDate: document.periodEnd, cik: target.cik });
      if (!reportsFinancials(document.form, contents[0].html)) {
        await reader.archive?.({url: contents[0].url, accession: document.accession, filedAt: document.filedAt, cik: target.cik, industry: cursor.industry}, contents[0].html, {form: document.form, reportDate: document.periodEnd});
        delete cursor.attempts[document.accession];
        cursor.read.push(document.accession);
        cursor.index++; notices++;
        continue;
      }
      attempted++; reading = true;
      const {quarters: documentQuarters, facts: documentFacts, issues: documentIssues, structures} = await readHistoryContents(contents, document, reader, target.cik, cursor.industry, [...(existing?.quarters ?? []), ...incoming]);
      incoming.push(...documentQuarters);
      cursor.facts = uniqueFacts([...cursor.facts, ...documentFacts]);
      Object.assign(cursor.structures ??= {}, structures);
      if (cursor.issues.includes(temporaryIssue)) resolvedIssues.push(temporaryIssue);
      cursor.issues = [...new Set([...cursor.issues.filter(issue => issue !== temporaryIssue), ...(documentQuarters.length ? [] : documentIssues)])].slice(-40);
      delete cursor.attempts[document.accession];
      cursor.read.push(document.accession);
      cursor.reports = (cursor.reports ?? 0) + 1;
      cursor.index++;
    } catch (error) {
      if (error instanceof Error && error.message === "FILING_MATERIAL_PENDING") {
        pendingMaterial = document.accession;
        break;
      }
      if (!reading) attempted++;
      const attempts = (cursor.attempts[document.accession] ?? 0) + 1;
      cursor.attempts[document.accession] = attempts;
      if (attempts < MAX_DOCUMENT_ATTEMPTS) {
        cursor.issues = [...new Set([...cursor.issues, temporaryIssue])].slice(-40);
        retry = {accession: document.accession, attempts, remaining: MAX_DOCUMENT_ATTEMPTS - attempts};
        break;
      }
      if (cursor.issues.includes(temporaryIssue)) resolvedIssues.push(temporaryIssue);
      cursor.issues = [...new Set([...cursor.issues.filter(issue => issue !== temporaryIssue), `${document.accession}:SOURCE_RETRY_EXHAUSTED`])].slice(-40);
      cursor.partial = true;
      cursor.index++;
    }
  }
  const finished = cursor.index >= cursor.documents.length || (cursor.reports ?? 0) >= MAX_DOCUMENTS;
  if (finished && !cursor.finishedAt) { incoming.push(...deriveFourthQuarters(withStructures(cursor.facts, cursor.structures), target.cik, mergeHistory(target.ticker, existing?.quarters ?? [], incoming, now.toISOString()).quarters)); cursor.finishedAt = now.toISOString(); cursor.facts = cursor.facts.filter(f => Date.parse(f.source.filedAt) >= now.getTime() - FACT_RETENTION_DAYS * 86400000); }
  const obtainedData = incoming.some(validHistoryQuarter);
  const history = mergeHistory(target.ticker, existing?.quarters ?? [], incoming, obtainedData ? now.toISOString() : existing?.updatedAt ?? now.toISOString());
  if (obtainedData && history.quarters.length) await repository.setCache(historyKey(target.cik), history, now.toISOString());
  cursor.structures = Object.fromEntries(Object.entries(cursor.structures ?? {}).filter(([accession]) => cursor.facts.some(f => f.source.accession === accession)));
  await repository.setCache(cursorKey(target.cik), cursor, now.toISOString());
  await db.prepare('DELETE FROM sec_cache WHERE cache_key = ?').bind(readingKey(target.cik)).run();
  return {ticker: target.ticker, documents: attempted, finished, quarters: history.quarters.length, issues: cursor.issues.slice(-5), partial: cursor.partial ?? false, ...(pendingMaterial ? {pendingMaterial} : {}), ...(retry ? {retry} : {}), ...(resolvedIssues.length ? {resolvedIssues} : {})};
}

export async function readRevenueHistory(db: D1Database, cik: string, ticker: string): Promise<RevenueHistory | null> {
  if (!validCik(cik)) return null;
  const record = await new D1CacheStore(db).getCache<unknown>(historyKey(cik));
  const history = record && historyForIssuer(record.payload, cik, ticker);
  return history ? readHistory(history, ticker) : null;
}

export type FilingRereadResult = {accession: string; form: string; filedAt: string; replaced: string[]; quarters: string[]; issues: string[]; pending?: boolean; historyUpdated?: boolean};

export type RereadOptions = {
  checkpointKey?: string;
  maxDocuments?: number;
  guard?: {taskId: string; leaseToken: string};
  heartbeat?: () => Promise<void>;
};
type RereadCheckpoint = {
  version: string; accession: string; document: HistoryDocument; industry: DocumentSource['industry'];
  remaining: HistoryDocument[]; read: Awaited<ReturnType<typeof readHistoryContents>>;
  result?: FilingRereadResult;
};
async function writeRereadCache(db: D1Database, key: string, payload: unknown, options: RereadOptions) {
  await options.heartbeat?.();
  const at = new Date().toISOString();
  if (!options.guard) return new D1CacheStore(db).setCache(key, payload, at);
  const result = await db.prepare(`INSERT INTO sec_cache(cache_key,payload,fetched_at) SELECT ?,?,?
    WHERE EXISTS(SELECT 1 FROM financial_maintenance_tasks WHERE task_id=? AND lease_token=? AND status='running' AND lease_until>?)
    ON CONFLICT(cache_key) DO UPDATE SET payload=excluded.payload,fetched_at=excluded.fetched_at`)
    .bind(key,JSON.stringify(payload),at,options.guard.taskId,options.guard.leaseToken,at).run();
  if (!result.meta.changes) throw new Error('MAINTENANCE_LEASE_LOST');
}
export async function rereadHistoryFiling(db: D1Database, reader: SecReader, target: {ticker: string; cik: string}, accession: string, now = new Date(), options: RereadOptions = {}): Promise<FilingRereadResult> {
  if (!validCik(target.cik) || !TICKER_PATTERN.test(target.ticker) || !/^\d{10}-\d{2}-\d{6}$/.test(accession)) throw new Error('Invalid issuer identity');
  const repository = new D1CacheStore(db);
  let checkpoint = options.checkpointKey ? (await repository.getCache<RereadCheckpoint>(options.checkpointKey))?.payload : undefined;
  if (checkpoint?.version !== HISTORY_VERSION || checkpoint.accession !== accession) checkpoint = undefined;
  if (checkpoint?.result) return checkpoint.result;
  let consumed = 0;
  if (!checkpoint) {
    await options.heartbeat?.();
    const listing = await listDocuments(target.cik, reader, now);
    const document = listing.documents.find(d => d.accession === accession);
    if (!document) throw new Error('FILING_NOT_IN_HISTORY_WINDOW');
    const contents = await readFilingDocuments(document.url, reader, document.accession, document.form, { filedAt: document.filedAt, reportDate: document.periodEnd, cik: target.cik });
    if (!reportsFinancials(document.form, contents[0].html)) return {accession, form: document.form, filedAt: document.filedAt, replaced: [], quarters: [], issues: [`${accession}:NOT_A_FINANCIAL_REPORT`]};
    const verified = await readRevenueHistory(db, target.cik, target.ticker);
    await options.heartbeat?.();
    const read = await readHistoryContents(contents, document, reader, target.cik, listing.industry, verified?.quarters);
    const from = Date.parse(document.filedAt) - 400 * 86400000;
    const remaining = /^(?:10-K|20-F)(?:\/A)?$/.test(document.form) ? listing.documents.filter(d => /^10-Q(?:\/A)?$/.test(d.form) && Date.parse(d.filedAt) >= from && d.filedAt <= document.filedAt) : [];
    checkpoint = {version: HISTORY_VERSION, accession, document, industry: listing.industry, remaining, read};
    consumed++;
  }
  const {document, read} = checkpoint;
  while (checkpoint.remaining.length && consumed < (options.maxDocuments ?? Infinity)) {
    const quarterly = checkpoint.remaining[0];
    await options.heartbeat?.();
    const contents = await readFilingDocuments(quarterly.url, reader, quarterly.accession, quarterly.form, { filedAt: quarterly.filedAt, reportDate: quarterly.periodEnd, cik: target.cik });
    await options.heartbeat?.();
    const quarterlyRead = await readHistoryContents(contents, quarterly, reader, target.cik, checkpoint.industry);
    read.facts = uniqueFacts([...read.facts, ...quarterlyRead.facts]);
    Object.assign(read.structures, quarterlyRead.structures);
    checkpoint.remaining.shift(); consumed++;
  }
  const result = {accession, form: document.form, filedAt: document.filedAt};
  if (checkpoint.remaining.length) {
    if (!options.checkpointKey) throw new Error('REREAD_CHECKPOINT_REQUIRED');
    await writeRereadCache(db, options.checkpointKey, checkpoint, options);
    return {...result, replaced: [], quarters: [], issues: [], pending: true};
  }
  const existing = historyForIssuer((await repository.getCache<unknown>(historyKey(target.cik)))?.payload, target.cik, target.ticker)?.quarters ?? [];
  const annual = /^(?:10-K|20-F)(?:\/A)?$/.test(document.form);
  const derived = annual ? deriveFourthQuarters(withStructures(read.facts, read.structures), target.cik, mergeHistory(target.ticker, existing, read.quarters, now.toISOString()).quarters).filter(q => q.source.accession === accession) : [];
  const incoming = [...read.quarters, ...derived].filter(validHistoryQuarter).map(q => ({...q, dilutedEps: q.dilutedEps ?? existing.find(p=>p.periodEnd===q.periodEnd && p.periodStart===q.periodStart && p.currency===q.currency)?.dilutedEps}));
  if (!incoming.length) return {...result, replaced: [], quarters: [], issues: read.issues.length ? read.issues : [`${accession}:NO_DIRECT_COMPARABLE_QUARTER`]};
  const replacing = new Set(incoming.map(q=>q.periodEnd));
  const kept = existing.filter(q => q.source.accession !== accession || !replacing.has(q.periodEnd));
  const history = mergeHistory(target.ticker, kept, incoming, now.toISOString());
  await writeRereadCache(db, historyKey(target.cik), history, options);
  const held = new Set(history.quarters.filter(q => replacing.has(q.periodEnd) && (q.source.accession === accession || q.dilutedEps?.source.accession === accession)).map(q => q.periodEnd));
  const completed = {...result, historyUpdated: true, replaced: existing.filter(q => q.source.accession === accession && replacing.has(q.periodEnd)).map(q => q.periodEnd).sort(), quarters: [...held].sort(), issues: read.issues};
  if (options.checkpointKey) await writeRereadCache(db, options.checkpointKey, {...checkpoint, result: completed}, options);
  return completed;
}
