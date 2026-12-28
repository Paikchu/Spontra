import type { PublicCapitalStructure, CashFlowStatement, CashFlowSection, CapitalSource, CapitalQuarter, CapitalLine } from "../capital-structure-contract.ts";
import { capitalLineLabel, type BusinessFlowQuarter, type PublicBusinessFlow } from "../business-flow-contract.ts";
import type { DisclosureArchiveEnv, StoredAudit } from "./disclosure-audit.ts";
import { getFinancialStatements, readStoredAudits } from "./disclosure-audit.ts";
import { extractBalanceSheet, extractCashFlow, quarterCashFlow } from "../runtime/capital-structure.ts";
import type { FinancialStatements } from "../runtime/financial-statements.ts";
import { edgarArchiveCik } from "../../sec-archive/sec-sources.ts";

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

function alignExtension<G extends string>(current: CashFlowSection<G>, prior: CashFlowSection<G>): CashFlowSection<G> {
  const a = current.lines, b = prior.lines;
  if (!a || !b || a.length !== b.length || a.length < 2) return current;
  const label = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
  if (a.some((line, i) => line.group !== b[i]!.group || label(line.label) !== label(b[i]!.label))) return current;
  const changed = a.filter((line,i) => line.id !== b[i]!.id);
  if (changed.length !== 1) return current;
  const next = changed[0]!, previous = b[a.indexOf(next)]!;
  if (!label(next.label) || a.filter(line => label(line.label) === label(next.label)).length !== 1 ||
      a.some(line => line.id === previous.id) || b.some(line => line.id === next.id)) return current;
  if (!/^us-gaap:/.test(previous.concept) || !/^[\w.-]+:/.test(next.concept) || /^us-gaap:/.test(next.concept)) return current;
  return { ...current, lines: a.map(line => line === next ? { ...line, id: previous.id } : line) };
}

export function currentQuarterCash(current: CashFlowStatement, prior: CashFlowStatement | null) {
  const result = quarterCashFlow(current, prior);
  if (!prior || !result || result.basis !== "derived") return result;
  function recover<G extends string>(derived: CashFlowSection<G>, a: CashFlowSection<G>, b: CashFlowSection<G>) {
    if (derived.lines) return derived;
    const aligned = alignExtension(a, b);
    if (aligned === a || !aligned.lines || !b.lines) return derived;
    const sums = (s: CashFlowSection<G>) => s.lines!.reduce((sum, line) => sum + Number(line.value), 0);
    if (sums(a) !== Number(a.total) || sums(b) !== Number(b.total)) return derived;
    const lines = aligned.lines.map((line,i) => ({ ...line, value: String(Number(line.value) - Number(b.lines![i]!.value)) }));
    const section = { ...derived, lines };
    return sums(section) === Number(derived.total) ? section : derived;
  }
  return { ...result,
    operating: recover(result.operating, current.operating, prior.operating),
    investing: recover(result.investing, current.investing, prior.investing),
    financing: recover(result.financing, current.financing, prior.financing),
  };
}

// If classifications changed, subtract only like-for-like lines. The
// difference from the verified subtotal remains one explicitly derived amount.
export function comparableCashLines<G extends string>(result: CashFlowSection<G>, current: CashFlowSection<G>, prior: CashFlowSection<G>) {
  const a = current.lines, b = prior.lines;
  if (result.lines || !a || !b) return result;
  const sum = (lines: CapitalLine<G>[]) => lines.reduce((n, l) => n + Number(l.value), 0);
  if (sum(a) !== Number(current.total) || sum(b) !== Number(prior.total) ||
    Number(current.total) - Number(prior.total) !== Number(result.total)) return result;
  const label = (line: CapitalLine<G>) => capitalLineLabel(line).replace(/\s+\(related party of .+\)$/i, "").trim().toLowerCase();
  const match = (x: CapitalLine<G>, y: CapitalLine<G>) => x.group === y.group &&
    (x.concept && y.concept ? x.concept === y.concept : !!label(x) && label(x) === label(y));
  const lines: CapitalLine<G>[] = [], added: CapitalLine<G>[] = [];
  let paired = 0;
  for (const line of a) {
    const matches = b.filter(p => match(line, p));
    if (!matches.length) added.push(line);
    if (matches.length !== 1 || a.filter(n => match(n, matches[0]!)).length !== 1) continue;
    paired++;
    const value = Number(line.value) - Number(matches[0]!.value);
    if (value) lines.push({ ...line, value: String(value) });
  }
  // As in quarterCashFlow, a new line belongs to this quarter only when
  // both subtotals reconcile and every earlier line maps one-to-one.
  if (paired && paired === b.length && paired + added.length === a.length) lines.push(...added);
  if (!lines.length) return result;
  const residual = Number(result.total) - sum(lines);
  if (residual) lines.push({ id: "unmatched-net", group: "other" as G, concept: "",
    label: "其余未能逐项对照的净额（按合计推导）", value: String(residual) });
  return sum(lines) === Number(result.total) ? { ...result, lines } : result;
}

export function withCashDetails(capital: PublicCapitalStructure | null) {
  if (!capital) return null;
  const quarters = capital.quarters.map(q => {
    const flow = q.cashFlow, current = q.yearToDate;
    if (flow?.basis !== "derived" || !current || current.periodEnd !== flow.periodEnd || current.currency !== flow.currency) return q;
    const prior = capital.quarters.find(p => Date.parse(p.periodEnd) + 86_400_000 === Date.parse(flow.periodStart))?.yearToDate;
    if (!prior || prior.currency !== current.currency || prior.periodStart !== current.periodStart ||
      Date.parse(prior.periodEnd) + 86_400_000 !== Date.parse(flow.periodStart)) return q;
    return { ...q, cashFlow: { ...flow,
      operating: comparableCashLines(flow.operating, current.operating, prior.operating),
      investing: comparableCashLines(flow.investing, current.investing, prior.investing),
      financing: comparableCashLines(flow.financing, current.financing, prior.financing),
    } };
  });
  return { ...capital, quarters };
}

function matchesIncome(cash: CashFlowStatement, reports: BusinessFlowQuarter[]) {
  const quarters = reports.filter(q => q.periodStart && q.periodStart >= cash.periodStart && q.periodEnd <= cash.periodEnd)
    .sort((a,b) => a.periodEnd.localeCompare(b.periodEnd));
  if (quarters[0]?.periodStart !== cash.periodStart || quarters.at(-1)?.periodEnd !== cash.periodEnd) return false;
  let total = 0;
  for (const [i, q] of quarters.entries()) {
    if (q.currency !== cash.currency || !q.figures.net?.value ||
        (i && Date.parse(q.periodStart!) !== Date.parse(quarters[i - 1]!.periodEnd) + 86_400_000)) return false;
    total += Number(q.figures.net.value) * q.scale;
  }
  const profits = cash.operating.lines?.filter(l => l.group === "netIncome");
  return profits?.length === 1 && Math.abs(Number(profits[0]!.value) - total) <= 1;
}

// Before the first annual filing, a final prospectus and comparative columns
// can supply earlier cash-flow periods and actual (never inferred) balance sheets.
export async function initialCapital(env: DisclosureArchiveEnv, reports: PublicBusinessFlow, audits: StoredAudit[],
  capital: PublicCapitalStructure | null): Promise<PublicCapitalStructure | null> {
  const { ticker, quarters } = reports;
  const issuer = quarters[0]?.sources.map(s => edgarArchiveCik(s.url)).find(Boolean);
  const sources = new Set(quarters.flatMap(q => q.sources.map(s => s.url)));
  const records = audits.filter(r => r.ticker === ticker && r.source.ticker === ticker && sources.has(r.source.documentUrl)
    && edgarArchiveCik(r.source.documentUrl) === issuer && r.statementsKey && /^(?:424B4|10-Q(?:\/A)?)$/.test(r.source.form));
  if (!issuer || !records.some(r => r.source.form === "424B4")) return capital;
  const periods = new Map<string, CapitalQuarter>(capital?.quarters.map(q => [q.periodEnd, { ...q }]));
  for (const record of records) {
    const doc = await getFinancialStatements(env, ticker, record.documentId);
    const { accessionNumber: accession, documentUrl: url, form, filedAt } = record.source;
    if (!doc || doc.status !== "extracted" || doc.source.accessionNumber !== accession ||
      doc.source.ticker !== ticker || doc.source.documentUrl !== url || doc.source.filedAt !== filedAt) continue;
    const source = { accession, url, form, filedAt };
    for (const { periodEnd, currency } of quarters) {
      if (periodEnd > filedAt) continue;
      const column = { end: periodEnd, currency };
      const period = periods.get(periodEnd) ?? { periodEnd, cashFlow: null, yearToDate: null, balanceSheet: null };
      period.balanceSheet ??= extractBalanceSheet(doc, source, [], column);
      if (!period.yearToDate) {
        const cash = extractCashFlow(doc, source, [], undefined, column);
        if (cash && matchesIncome(cash, quarters)) period.yearToDate = cash;
      }
      if (period.balanceSheet || period.yearToDate) periods.set(periodEnd, period);
    }
  }
  for (const q of quarters) {
    const period = periods.get(q.periodEnd);
    if (!period?.yearToDate || period.cashFlow || !q.periodStart) continue;
    const priorEnd = new Date(Date.parse(q.periodStart) - 86_400_000).toISOString().slice(0, 10);
    const cash = currentQuarterCash(period.yearToDate, periods.get(priorEnd)?.yearToDate ?? null);
    if (cash?.periodStart === q.periodStart && cash.periodEnd === q.periodEnd && cash.currency === q.currency) period.cashFlow = cash;
  }
  return { ticker, schemaVersion: "capital-structure.v1",
    quarters: [...periods.values()].filter(p => p.balanceSheet || p.cashFlow || p.yearToDate)
      .sort((a,b) => b.periodEnd.localeCompare(a.periodEnd)).slice(0, 8) };
}

export async function quarterlyCapital(
  env: DisclosureArchiveEnv,
  ticker: string,
  capital: PublicCapitalStructure | null | undefined,
  availableAudits?: StoredAudit[],
): Promise<PublicCapitalStructure | null> {
  if (!capital || capital.ticker !== ticker) return null;
  if (!capital.quarters.some(q => !q.cashFlow)) return capital;
  const quarters = [...capital.quarters].sort((a,b) => a.periodEnd.localeCompare(b.periodEnd));

  const first = quarters[0]!.periodEnd;
  const since = new Date(Date.parse(first) - 180 * 86400000).toISOString().slice(0,10);
  const audits = availableAudits ?? await readStoredAudits(env.DB, ticker, since);
  const issuer = quarters.flatMap(q => [q.balanceSheet?.source.url, q.yearToDate?.sources[0]?.url])
    .map(url => url && edgarArchiveCik(url)).find(Boolean);
  if (!issuer) return capital;
  const missing = new Set(quarters.filter(q=>!q.cashFlow).map(q=>q.periodEnd));
  const columns = new Map<string, {direct: CashFlowStatement | null; ytd: CashFlowStatement | null}>();
  for (const audit of audits) {
    const { form, reportDate: end, documentUrl: url, accessionNumber: accession, filedAt } = audit.source;
    if (audit.ticker !== ticker || audit.source.ticker !== ticker || !/^(?:10-[QK]|20-F|40-F)(?:\/A)?$/i.test(form) || edgarArchiveCik(url) !== issuer ||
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
    const cashFlow = fresh?.direct ?? (current && currentQuarterCash(current, prior ?? null));
    if (!cashFlow || cashFlow.periodEnd !== q.periodEnd || (q.balanceSheet && cashFlow.currency !== q.balanceSheet.currency)) return q;
    return { ...q, cashFlow, yearToDate: current ?? q.yearToDate };
  }) };
}
