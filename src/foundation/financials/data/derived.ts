import { SEC_DOCUMENT_MAX_BYTES } from "../runtime/limits.ts";
import { edgarArchiveCik } from "../../sec-archive/sec-sources.ts";
import type { BusinessFlowQuarter, PublicBusinessFlow } from '../business-flow-contract.ts';
import type { PublicCapitalStructure } from '../capital-structure-contract.ts';
import { checkCompleteQuarter } from '../runtime/completeness.ts';
import { readReportHistory } from '../runtime/report-history.ts';
import { historyFromSnapshot, mergeHistory } from '../runtime/history.ts';
import { cacheKeyPrefixRange, D1CacheStore } from '../../storage/sec-cache.ts';
import { isReleaseQuarter, readReleaseSnapshot, type ReleaseSnapshot } from '../fundamentals/release.ts';
import { assembleCapital } from './capital-history.ts';
import { initialCapital, quarterlyCapital, withCashDetails } from './quarterly-statements.ts';
import { readStoredAudits, type DisclosureArchiveEnv, type StoredAudit } from './disclosure-audit.ts';
import { extractDisclosedQuarters, readReportedFacts, SEC_FLOW_PARSER_VERSION, type DocumentSource } from './parser.ts';
import { fiscalFourthQuarters, priorPresentationOnly, priorYearsUnchanged, reviewedCurrentPair } from './period-review.ts';
import { readStatementTableFacts } from './statement-table.ts';
import { readCompletePublicationForTicker } from './publication.ts';
import { publicationOutboxStatements } from '../../publishing/publication/publish.ts';
import { namesMembers, storedMemberLabels } from './member-labels.ts';
import { storedCalculation } from './calculation.ts';
import { daysBetween } from "../../../lib/dates.ts";

export const REPORT_QUARTERS_VERSION = `report-quarters.v3:${SEC_FLOW_PARSER_VERSION}`;
export const REPORT_SELECTION_VERSION = 'report-selection.v5';
const quartersPrefix = (ticker: string) => `sec:report-quarters:v1:${ticker}:`;
const snapshotKey = (ticker: string) => `sec:map-derived:v1:${ticker}`;

const REPORT_QUARTERS = 8, REPORT_FILINGS = 24;
export const PARSE_BUDGET_BYTES = 32_000_000;

type Industry = DocumentSource['industry'];
type Labels = 'named' | 'missing' | 'unneeded';
type StoredQuarters = { documentId: string; contentSha256: string; version: string; industry: Industry; labels?: Labels; quarters: BusinessFlowQuarter[] };
type ReadFiling = { html: string; source: DocumentSource; labels: Labels };
export type MapDerived = {
  ticker: string;
  flowKey: string;
  inputs: string;
  builtAt: string;
  reports: PublicBusinessFlow | null;
  capital: PublicCapitalStructure | null;
  release?: ReleaseSnapshot;
  pendingFilings: number;
};

const flowKey = (flow: PublicBusinessFlow) => JSON.stringify([flow.ticker, flow.fetchedAt, flow.quarters.map(q => q.periodEnd)]);
const latestOf = (flow: PublicBusinessFlow) => flow.quarters.slice().sort((a, b) => b.periodEnd.localeCompare(a.periodEnd))[0];
const industryOf = (flow: PublicBusinessFlow): Industry => {
  const model = latestOf(flow)?.incomeModel;
  return model === 'financial' || model === 'insurance' ? model : 'standard';
};

function auditWindowStart(latestPeriodEnd: string): string {
  const start = new Date(latestPeriodEnd);
  start.setUTCFullYear(start.getUTCFullYear() - 3);
  return start.toISOString().slice(0, 10);
}

function unarchivedSources(flow: PublicBusinessFlow, audits: StoredAudit[]): string[] {
  const read = new Set(audits.map(r => r.source.accessionNumber));
  return [...new Set(flow.quarters.flatMap(q => q.sources.map(s => s.id)).filter(id => /^\d{10}-\d{2}-\d{6}$/.test(id) && !read.has(id)))];
}

const issuerOf = (r: StoredAudit) => r.source.documentUrl.match(/\/Archives\/edgar\/data\/(\d+)\//)?.[1];

function reportCandidates(audits: StoredAudit[], flow: PublicBusinessFlow): StoredAudit[] {
  const latest = latestOf(flow);
  const issuer = latest?.sources.map(s => s.url.match(/\/Archives\/edgar\/data\/(\d+)\//)?.[1]).find(Boolean);
  if (!latest || !issuer) return [];
  const cutoff = new Date(latest.periodEnd);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 2);
  const candidates = audits.filter(r => {
    try {
      const cik = edgarArchiveCik(r.source.documentUrl);
      return r.rawKey?.startsWith('financial-disclosures/') && r.sourceBytes > 0 && r.sourceBytes <= SEC_DOCUMENT_MAX_BYTES
        && /^10-[QK](?:\/A)?$|^[86]-K$/.test(r.source.form) && /^\d{10}-\d{2}-\d{6}$/.test(r.source.accessionNumber)
        && Date.parse(r.source.filedAt) > cutoff.getTime() && cik !== null && cik === Number(issuer);
    } catch { return false; }
  });
  const priority = (r: StoredAudit) => /ex[-_]?99/i.test(r.source.documentUrl) ? 0 : /^10-Q/.test(r.source.form) ? 1 : /^10-K/.test(r.source.form) ? 2 : 3;
  return candidates.sort((a, b) => b.source.filedAt.localeCompare(a.source.filedAt) || priority(a) - priority(b));
}

const wholeCompany = (q: BusinessFlowQuarter) => q.segments.length === 1 && q.segments[0]!.id === 'reported-company-total' && q.segmentDisclosure !== 'single_reportable_segment';

function supersedes(incoming: BusinessFlowQuarter, existing: BusinessFlowQuarter): boolean {
  const amounts = Object.values(existing.figures).map(f => Math.abs(Number(f?.value))).filter(v => Number.isFinite(v) && v > 0);
  let unit = 1;
  while (unit < 1e9 && amounts.length && amounts.every(v => v % (unit * 10) === 0)) unit *= 10;
  const same = (key: 'revenue' | 'operating') => {
    const was = existing.figures[key], now = Number(incoming.figures[key]?.value);
    return was?.value != null && Number.isFinite(now) && Math.abs(Number(was.value) - now) <= (was.basis === 'derived' ? unit : 0);
  };
  return wholeCompany(existing) && !wholeCompany(incoming) && same('revenue') && same('operating');
}

function thirdQuarterReport(audits: StoredAudit[], annual: StoredAudit): StoredAudit | null {
  if (!/^10-K/.test(annual.source.form)) return null;
  return audits.filter(r => /^10-Q/.test(r.source.form) && issuerOf(r) === issuerOf(annual) && r.rawKey?.startsWith('financial-disclosures/')
    && r.sourceBytes > 0 && r.sourceBytes <= SEC_DOCUMENT_MAX_BYTES && !/ex[-_]?99/i.test(r.source.documentUrl)
    && daysBetween(r.source.reportDate, annual.source.reportDate) >= 70 && daysBetween(r.source.reportDate, annual.source.reportDate) <= 110)
    .sort((a, b) => b.source.filedAt.localeCompare(a.source.filedAt))[0] ?? null;
}

function priorAnnualReport(audits: StoredAudit[], annual: StoredAudit): StoredAudit | null {
  if (!/^10-K/.test(annual.source.form)) return null;
  return audits.filter(r => /^10-K/.test(r.source.form) && issuerOf(r) === issuerOf(annual) && r.rawKey?.startsWith('financial-disclosures/')
    && r.sourceBytes > 0 && r.sourceBytes <= SEC_DOCUMENT_MAX_BYTES && !/ex[-_]?99/i.test(r.source.documentUrl)
    && daysBetween(r.source.reportDate, annual.source.reportDate) >= 330 && daysBetween(r.source.reportDate, annual.source.reportDate) <= 400)
    .sort((a, b) => b.source.filedAt.localeCompare(a.source.filedAt))[0] ?? null;
}

function initialProspectus(audits: StoredAudit[], report: StoredAudit): StoredAudit | null {
  if (report.source.form !== '10-Q' || audits.some(a => /^10-K/.test(a.source.form))) return null;
  return audits.find(a => a.source.form === '424B4' && issuerOf(a) === issuerOf(report)
    && a.source.filedAt < report.source.filedAt && a.rawKey?.startsWith('financial-disclosures/')
    && a.sourceBytes > 0 && a.sourceBytes <= SEC_DOCUMENT_MAX_BYTES) ?? null;
}

// The first 10-Q can supply a missing Q1, and a later 10-Q can supply the
// comparative nine months needed to isolate Q4 from the final prospectus.
export function initialQuarters(interim: Pick<ReadFiling, 'source' | 'html'>,
  prospectus: Pick<ReadFiling, 'source' | 'html'>, periodEnd: string): BusinessFlowQuarter[] {
  if (interim.source.cik !== prospectus.source.cik || interim.source.filedAt <= prospectus.source.filedAt
    || !priorPresentationOnly(interim.html) || !priorPresentationOnly(prospectus.html)) return [];
  const { facts, issues } = readReportedFacts(interim.html, interim.source);
  if (issues.length) return [];
  const review = (end: string) => reviewedCurrentPair(facts, end, [{ source: interim.source, eligible: true }],
    {}, null, {}, true);
  const pair = review(periodEnd);
  if (pair.reviewed) {
    // The same interim statement can report comparable half-years side by
    // side. Reconcile each half against its own Q2, including 52/53-week years.
    const priorEnds = new Set(facts.filter(f => !Object.keys(f.dimensions).length
      && daysBetween(f.end, periodEnd) >= 350 && daysBetween(f.end, periodEnd) <= 378
      && daysBetween(f.start, f.end) >= 155 && daysBetween(f.start, f.end) <= 210).map(f => f.end));
    const prior = priorEnds.size === 1 ? review([...priorEnds][0]!) : null;
    return [...pair.quarters, ...(prior?.reviewed ? prior.quarters : [])]
      .filter(q => q.periodEnd < periodEnd && q.figures.revenue?.basis === 'derived');
  }

  const comparison = readStatementTableFacts(interim.html, interim.source);
  const nine = comparison.filter(f => f.tag === 'table:Revenues' && daysBetween(f.start, f.end) >= 230
    && daysBetween(f.start, f.end) <= 310 && f.end < periodEnd && !Object.keys(f.dimensions).length);
  if (nine.length !== 1) return [];
  const prior = nine[0]!;
  const samePeriod = (f: typeof prior) => f.start === prior.start && f.end === prior.end && f.currency === prior.currency
    && !Object.keys(f.dimensions).length;
  const amounts = comparison.filter(samePeriod);
  const tagged = facts.filter(samePeriod);
  for (const concept of ['Revenues', 'OperatingIncomeLoss', 'NetIncomeLoss']) {
    const line = amounts.find(f => f.tag === 'table:' + concept);
    const matches = tagged.filter(f => f.tag === 'us-gaap:' + concept || (concept === 'Revenues'
      && /^us-gaap:(?:RevenueFromContractWithCustomerExcludingAssessedTax|SalesRevenueNet)$/.test(f.tag)));
    if (!line || !matches.length || matches.some(f => f.value !== line.value)) return [];
  }
  const annual = readStatementTableFacts(prospectus.html, prospectus.source);
  return fiscalFourthQuarters(annual, amounts)
    .filter(q => q.periodEnd <= prospectus.source.filedAt && checkCompleteQuarter(q).complete)
    .map(q => ({ ...q, reportedAt: interim.source.filedAt }));
}

async function readFiling(env: DisclosureArchiveEnv, record: StoredAudit, industry: Industry): Promise<ReadFiling> {
  const raw = await env.SEC_FILINGS.get(record.rawKey);
  if (!raw) throw new Error(`Archived filing ${record.documentId} missing from R2`);
  const html = await raw.text();
  if (new TextEncoder().encode(html).byteLength !== record.sourceBytes) throw new Error(`Archived filing ${record.documentId} size does not match its inventory`);
  const cik = issuerOf(record)!.padStart(10, '0');
  const needed = namesMembers(html), memberLabels = needed ? await storedMemberLabels(env.DB, record.source.accessionNumber) : null;
  const structure = needed ? await storedCalculation(env.DB, record.source.accessionNumber) : null;
  return { html, labels: !needed ? 'unneeded' : memberLabels && structure ? 'named' : 'missing',
    source: { url: record.source.documentUrl, cik, accession: record.source.accessionNumber, filedAt: record.source.filedAt, industry, ...(memberLabels ? { memberLabels } : {}), ...(structure?.revenue ? { revenueStructure: structure.revenue } : {}) } };
}

export function filingQuarters(filing: { html: string; source: DocumentSource }, thirdQuarter: { html: string; source: DocumentSource } | null, priorAnnual: { html: string; source: DocumentSource } | null = null): BusinessFlowQuarter[] {
  if (filing.html.length > SEC_DOCUMENT_MAX_BYTES) return [];
  const reviewed = priorPresentationOnly(filing.html);
  const annual = readReportedFacts(filing.html, filing.source);
  let quarters = extractDisclosedQuarters(filing.html, filing.source, [], annual).quarters;
  const worded = !!thirdQuarter && reviewed && priorPresentationOnly(thirdQuarter.html);
  if (thirdQuarter && (worded || priorAnnual)) {
    const nineMonths = readReportedFacts(thirdQuarter.html, thirdQuarter.source);
    if (!annual.issues.length && !nineMonths.issues.length) {
      const fourth = fiscalFourthQuarters(annual.facts, nineMonths.facts, filing.source.revenueStructure);
      const prior = worded ? null : readReportedFacts(priorAnnual!.html, priorAnnual!.source);
      if (worded || (!prior!.issues.length && priorYearsUnchanged(fourth, annual.facts, prior!.facts))) quarters = [...quarters, ...fourth];
    }
  }
  return quarters.filter(q => checkCompleteQuarter(q).complete);
}

const quarterVersion = (partner: StoredAudit | null) => partner?.source.form === '424B4'
  ? REPORT_QUARTERS_VERSION + ':' + REPORT_SELECTION_VERSION : REPORT_QUARTERS_VERSION;

async function parseFiling(env: DisclosureArchiveEnv, record: StoredAudit, partner: StoredAudit | null, earlier: StoredAudit | null, contentSha256: string, industry: Industry): Promise<StoredQuarters> {
  const filing = await readFiling(env, record, industry);
  const companion = partner ? await readFiling(env, partner, industry) : null;
  const priorAnnual = companion && earlier && !(priorPresentationOnly(filing.html) && priorPresentationOnly(companion.html)) ? await readFiling(env, earlier, industry) : null;
  const quarters = partner?.source.form === '424B4' && companion
    ? [...filingQuarters(filing, null), ...initialQuarters(filing, companion, record.source.reportDate)]
    : filingQuarters(filing, companion, priorAnnual);
  const read = [filing.labels, companion?.labels], labels: Labels = read.includes('missing') ? 'missing' : read.includes('named') ? 'named' : 'unneeded';
  return { documentId: record.documentId, contentSha256, version: quarterVersion(partner), industry, labels, quarters };
}

export async function deriveCompany(env: DisclosureArchiveEnv, ticker: string, budget = PARSE_BUDGET_BYTES, causeId: string | null = null): Promise<{ spent: number; built: boolean; pending: number; unarchived?: string[]; oversized?: string[] }> {
  const repository = new D1CacheStore(env.DB);
  const publication = await readCompletePublicationForTicker(env.DB, ticker);
  const flow = publication.status === 'ready' ? publication.flow : null;
  if (!flow) return { spent: 0, built: false, pending: 0 };
  const industry = industryOf(flow), latest = latestOf(flow)!;
  const audits = await readStoredAudits(env.DB, ticker, auditWindowStart(latest.periodEnd));
  const unarchived = unarchivedSources(flow, audits);
  const cutoff = new Date(latest.periodEnd);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 2);

  const [prefixStart, prefixEnd] = cacheKeyPrefixRange(quartersPrefix(ticker));
  const storedRows = await env.DB.prepare('SELECT payload FROM sec_cache WHERE cache_key >= ? AND cache_key < ?').bind(prefixStart, prefixEnd).all<{ payload: string }>();
  const stored = new Map<string, StoredQuarters>();
  for (const row of storedRows.results) {
    try {
      const quarters = JSON.parse(row.payload) as StoredQuarters;
      stored.set(quarters.documentId, quarters);
    } catch {
      continue;
    }
  }

  const byPeriod = new Map(flow.quarters.map(q => [q.periodEnd, q])), published = new Set(byPeriod.keys());
  let spent = 0, pending = 0, reportCount = 0;
  const used: string[] = [], oversized: string[] = [];
  for (const record of reportCandidates(audits, flow)) {
    if (reportCount >= REPORT_FILINGS || (byPeriod.size >= REPORT_QUARTERS && ![...byPeriod.values()].some(q => !published.has(q.periodEnd) && wholeCompany(q)))) break;
    let entry = stored.get(record.documentId);
    const partner = thirdQuarterReport(audits, record) ?? initialProspectus(audits, record);
    const earlier = partner ? priorAnnualReport(audits, record) : null;
    const contentSha256 = [record, partner, earlier].filter(r => !!r).map(r => r!.contentSha256).join('+');
    const named = async (accession: string) => !!await storedMemberLabels(env.DB, accession) && !!await storedCalculation(env.DB, accession);
    const relabel = entry?.labels === 'missing' && (await named(record.source.accessionNumber) || (!!partner && await named(partner.source.accessionNumber)));
    if (!entry || relabel || entry.contentSha256 !== contentSha256 || entry.version !== quarterVersion(partner) || entry.industry !== industry) {
      const bytes = record.sourceBytes + (partner?.sourceBytes ?? 0) + (earlier?.sourceBytes ?? 0);
      if (bytes > budget) { oversized.push(record.documentId); continue; }
      if (spent + bytes > budget) { pending++; continue; }
      spent += bytes;
      const parsed = await parseFiling(env, record, partner, earlier, contentSha256, industry);
      await repository.setCache(quartersPrefix(ticker) + record.documentId, parsed, new Date().toISOString());
      entry = parsed;
    }
    used.push(`${record.documentId}:${contentSha256}:${entry.labels ?? ''}`);
    if (entry.quarters.length) reportCount++;
    for (const q of entry.quarters) {
      if (q.periodEnd > latest.periodEnd || Date.parse(q.periodEnd) <= cutoff.getTime() || published.has(q.periodEnd)) continue;
      const taken = byPeriod.get(q.periodEnd);
      if (taken && !supersedes(q, taken)) continue;
      byPeriod.set(q.periodEnd, q);
    }
  }

  const capitalInputs = audits.filter(r => r.capital).map(r => `${r.documentId}:${r.contentSha256}:${r.capital!.version}`);
  const capital = assembleCapital(audits, flow);
  const previous = await repository.getCache<MapDerived>(snapshotKey(ticker));
  const release = isReleaseQuarter(latest) ? await readReleaseSnapshot(env, ticker, latest, capital).catch(() => {
    console.warn("Earnings exhibit unavailable", { ticker, periodEnd: latest.periodEnd, accession: latest.sources[0]?.id });
    const cached = previous?.payload.release;
    return previous?.payload.flowKey === flowKey(flow) && cached?.accession === latest.sources[0]?.id ? cached : undefined;
  }) : undefined;
  const inputs = JSON.stringify([REPORT_QUARTERS_VERSION, REPORT_SELECTION_VERSION, flowKey(flow), used, pending, capitalInputs,
    ...(release ? [release] : [])]);
  const gap = { ...(unarchived.length ? { unarchived } : {}), ...(oversized.length ? { oversized } : {}) };
  if (previous?.payload.inputs === inputs) return { spent, built: false, pending, ...gap };
  const reports = readReportHistory({ ...flow, quarters: [...byPeriod.values()] }, ticker) ?? flow;
  // Resolve quarterly vs trailing-year columns before sealing the shared
  // research snapshot. The Admin screen and the agents use the same cash flows.
  const initial = await initialCapital(env, reports, audits, capital);
  const quarterly = await quarterlyCapital(env, ticker, initial, audits);
  const snapshot: MapDerived = {
    ticker, flowKey: flowKey(flow), inputs, builtAt: new Date().toISOString(),
    reports, capital: withCashDetails(quarterly), ...(release ? { release } : {}),
    pendingFilings: pending,
  };
  await env.DB.batch([
    env.DB.prepare('INSERT INTO sec_cache (cache_key, payload, fetched_at) VALUES (?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at')
      .bind(snapshotKey(ticker), JSON.stringify(snapshot), snapshot.builtAt),
    ...publicationOutboxStatements(env.DB, { type: 'map.derived', ticker, causeId }, snapshot.builtAt),
  ]);
  return { spent, built: true, pending, ...gap };
}

export async function readMapDerived(db: D1Database, flow: PublicBusinessFlow): Promise<MapDerived | null> {
  const record = await new D1CacheStore(db).getCache<MapDerived>(snapshotKey(flow.ticker));
  return record?.payload.flowKey === flowKey(flow) ? record.payload : null;
}

export async function readCompanyStatements(db: D1Database, ticker: string) {
  const publication = await readCompletePublicationForTicker(db, ticker);
  const { flow, history } = publication;
  if (!flow) return publication;
  const derived = await readMapDerived(db, flow);
  if (!derived?.reports) return { ...publication, reports: flow };
  const reports = readReportHistory(derived.reports, flow.ticker) ?? flow;
  const known = new Set(history?.quarters.map(q => q.periodEnd));
  const missing = reports.quarters.filter(q => !known.has(q.periodEnd)).map(historyFromSnapshot).filter(q => q !== null);
  return {
    ...publication, reports,
    history: missing.length ? mergeHistory(flow.ticker, history?.quarters ?? [], missing, derived.builtAt) : history,
  };
}
