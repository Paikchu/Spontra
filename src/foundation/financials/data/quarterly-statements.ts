import type { PublicCapitalStructure, CashFlowStatement, CapitalSource } from "../capital-structure-contract.ts";
import type { DisclosureArchiveEnv } from "./disclosure-audit.ts";
import { getFinancialStatements, readStoredAudits } from "./disclosure-audit.ts";
import { extractCashFlow, quarterCashFlow } from "../runtime/capital-structure.ts";
import type { FinancialStatements } from "../runtime/financial-statements.ts";
import { edgarArchiveCik } from "../../sec-archive/sec-sources.ts";

/** A rolling year and a fiscal YTD can share an end date. Prefer the actual
 * three-month column. For Q4, subtract the issuer's nine-month filing from
 * the full year only when both statements start on exactly the same day. */
export function reportedCashColumns(statements: FinancialStatements, source: CapitalSource, end: string) {
  const column = (months: 3 | 6 | 9 | 12) => {
    const c = extractCashFlow(statements, source, [], months);
    return c?.periodEnd === end ? c : null;
  };
  const direct = column(3);
  const ytd = /^(?:10-K|20-F|40-F)(?:\/A)?$/i.test(source.form)
    ? column(12) : column(9) ?? column(6) ?? direct;
  return { direct, ytd };
}

export async function quarterlyCapital(
  env: DisclosureArchiveEnv,
  ticker: string,
  capital: PublicCapitalStructure | null | undefined,
): Promise<PublicCapitalStructure | null> {
  if (!capital || capital.ticker !== ticker) return null;
  if (!capital.quarters.some(q => !q.cashFlow)) return capital;
  const quarters = [...capital.quarters].sort((a,b) => a.periodEnd.localeCompare(b.periodEnd));

  const first = quarters[0]!.periodEnd;
  const since = new Date(Date.parse(first) - 180 * 86400000).toISOString().slice(0,10);
  const audits = await readStoredAudits(env.DB, ticker, since);
  const issuer = quarters.flatMap(q => [q.balanceSheet?.source.url, q.yearToDate?.sources[0]?.url])
    .map(url => url && edgarArchiveCik(url)).find(Boolean);
  if (!issuer) return capital;
  const missing = new Set(quarters.filter(q=>!q.cashFlow).map(q=>q.periodEnd));
  const columns = new Map<string, {direct: CashFlowStatement | null; ytd: CashFlowStatement | null}>();
  for (const audit of audits) {
    const { form, reportDate: end, documentUrl: url, accessionNumber: accession, filedAt } = audit.source;
    if (!/^(?:10-[QK]|20-F|40-F)(?:\/A)?$/i.test(form) || edgarArchiveCik(url) !== issuer ||
        columns.has(end) || !audit.statementsKey) continue;
    const quarter = quarters.find(q => q.periodEnd === end);
    const origin = quarter?.yearToDate?.sources[0] ?? quarter?.balanceSheet?.source;
    if (origin && origin.accession !== accession) continue;
    if (!missing.has(end) && ![...missing].some(date => {
      const days = (Date.parse(date) - Date.parse(end)) / 86400000;
      return days >= 70 && days <= 110;
    })) continue;
    const statements = await getFinancialStatements(env, ticker, audit.documentId);
    if (!statements || statements.status !== "extracted" || statements.source.accessionNumber !== accession ||
        statements.source.ticker !== ticker || statements.source.documentUrl !== url || statements.source.reportDate !== end) continue;
    columns.set(end, reportedCashColumns(statements, { accession, url, filedAt, form }, end));
  }
  const cumulative = [...columns.values()].map(c => c.ytd).filter((c): c is CashFlowStatement => !!c);
  return { ...capital, quarters: capital.quarters.map(q => {
    if (q.cashFlow) return q;
    const fresh = columns.get(q.periodEnd);
    const current = fresh?.ytd;
    if (!current && !fresh?.direct) return q;
    const prior = current && cumulative.find(c => c.currency === current.currency && c.periodStart === current.periodStart &&
      c.periodEnd < current.periodEnd && Date.parse(current.periodEnd)-Date.parse(c.periodEnd) <= 110 * 86400000);
    const cashFlow = fresh?.direct ?? (current && quarterCashFlow(current, prior ?? null));
    if (!cashFlow || cashFlow.periodEnd !== q.periodEnd || (q.balanceSheet && cashFlow.currency !== q.balanceSheet.currency)) return q;
    return { ...q, cashFlow, yearToDate: current ?? q.yearToDate };
  }) };
}
