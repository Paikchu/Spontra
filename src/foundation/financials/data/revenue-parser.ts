import {enrichReleaseHistory} from "../runtime/earnings-release.ts";
import {SEC_DOCUMENT_MAX_BYTES} from '../runtime/limits.ts';
import type {RevenueHistoryQuarter} from '../revenue-history-contract.ts';
import {historyQuarterFrom, mergeHistory} from '../runtime/history.ts';
import {extractDisclosedQuarters, extractVerifiedCurrentQuarters, readReportedFacts, type DocumentSource} from './parser.ts';

export const REVENUE_PARSER_VERSION = 'sec-revenue-history.v9';
type HistorySource = RevenueHistoryQuarter['source'];
const clean = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&#(?:x([\da-f]+)|(\d+));/gi, (_, hex, dec) => String.fromCodePoint(parseInt(hex ?? dec, hex ? 16 : 10))).replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();

export function extractRevenueHistory(html: string, source: DocumentSource, form: string, verified: RevenueHistoryQuarter[] = [], reported = readReportedFacts(html, source)): {quarters: RevenueHistoryQuarter[]; issues: string[]} {
  if (html.length > SEC_DOCUMENT_MAX_BYTES) return {quarters: [], issues: ['DOCUMENT_TOO_LARGE']};
  const historySource: HistorySource = {accession: source.accession, url: source.url, filedAt: source.filedAt, form};
  const generic = extractDisclosedQuarters(html, source, [], reported);
  const revenueConcepts = new Set(['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet', 'RevenuesNetOfInterestExpense', 'Revenue', 'RevenueFromContractsWithCustomers']);
  const revenueFacts = reported.facts.filter(fact => revenueConcepts.has(fact.tag.split(':').at(-1)!));
  const direct = extractVerifiedCurrentQuarters(source, revenueFacts);
  const quarters = [...generic.quarters, ...direct.quarters].map(quarter => historyQuarterFrom(quarter, historySource)).filter((quarter): quarter is RevenueHistoryQuarter => !!quarter);
  const printsQuarter = /(?:three|3)\s+months\s+ended/i.test(clean(html));
  const issues = (quarters.length ? generic.issues.filter(issue => issue === 'RESTATEMENT_REVIEW_REQUIRED') : generic.issues)
    .map(issue => issue === 'NO_DIRECT_COMPARABLE_QUARTER' && !printsQuarter ? 'NO_QUARTERLY_PERIOD' : issue);
  const enriched = form === '8-K' ? quarters.map(q => enrichReleaseHistory([{url: source.url, html}], q, verified)) : quarters;
  return {quarters: mergeHistory('X', [], enriched, source.filedAt).quarters, issues};
}
