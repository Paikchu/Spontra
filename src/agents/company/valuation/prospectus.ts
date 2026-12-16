import { readStoredAudits, type DisclosureArchiveEnv } from "../../../foundation/financials/data/disclosure-audit.ts";
import { readProspectusPeriods, type ProspectusPeriod } from "../../../foundation/financials/data/statement-table.ts";
import { SEC_DOCUMENT_MAX_BYTES } from "../../../foundation/financials/runtime/limits.ts";
import { edgarArchiveCik } from "../../../foundation/sec-archive/sec-sources.ts";
import { sha256 } from "../../../lib/sha256.ts";
import type { FindingData } from "../../../lib/findings-runtime.ts";
import type { ValuationFact } from "./contract.ts";
import { availableAt, type FiledFlows } from "./filing-facts.ts";

const metrics = [
  ["revenue", "revenue_ttm", "Revenue", "RevenueFromContractWithCustomerExcludingAssessedTax"],
  ["operating", "operating_income_ttm", "Operating income", "OperatingIncomeLoss"],
  ["net", "net_income_ttm", "Net income", "NetIncomeLoss"],
  ["cfo", "cfo_ttm", "Operating cash flow", "NetCashProvidedByUsedInOperatingActivities"],
  ["capex", "capex_ttm", "Capital expenditures (cash paid)", "PaymentsToAcquirePropertyPlantAndEquipment"],
] as const;
const day = (n: number) => new Date(n).toISOString().slice(0,10);

function windows(flows: FiledFlows) {
  const end = flows.source.reportDate, date = new Date(end);
  if (!Number.isFinite(date.getTime())) return null;
  const at = (months: number, first = false) =>
    day(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1 + months, first ? 1 : 0));
  if (end !== at(0)) return null;
  const matches = [6,9].filter(span => flows.rows.some(r => r.start === at(-span,true) && r.end === end && r.concept === metrics[0][3]));
  if (matches.length !== 1) return null;
  const span = matches[0]!;
  return { span, end, at, annualStart: at(-span-12,true), annualEnd: at(-span), currentStart: at(-span,true) };
}

/** The annual and both first quarters must describe the same reporting entity.
 * Prove both years' sales, operating result and net income against the filed quarters
 * and the current 10-Q's two year-to-date columns before deriving a trailing span. */
function reconcile(periods: ProspectusPeriod[], flows: FiledFlows, quarters: FindingData["quarters"],
  window: NonNullable<ReturnType<typeof windows>>, sources: string[], currency: string): ValuationFact[] {
  const { span, end, at, annualStart, annualEnd } = window;
  const annual = periods.find(p => p.start === annualStart && p.end === annualEnd);
  if (!annual) return [];
  const facts: ValuationFact[] = [];
  const refs = new Set(sources);
  const operands = new Map<string, FiledFlows["rows"]>();
  for (const offset of [0,-12]) {
    const start = at(offset - span,true);
    const first = periods.find(p => p.start === start && p.end === at(offset - span + 3));
    if (!first) return [];
    const rest = [];
    for (let month = offset - span + 6; month <= offset; month += 3) {
      const pair = quarters.filter(q => q.periodStart === at(month-3,true) && q.periodEnd === at(month)
        && q.currency === currency && q.periodType === "3M" && q.sources[0]?.id);
      if (pair.length !== 1) return [];
      const source = pair[0]!.sources[0]!;
      if (!source.publishedAt || source.publishedAt.slice(0,10) > flows.source.filedAt.slice(0,10)
        || edgarArchiveCik(source.url) !== edgarArchiveCik(flows.source.documentUrl)
        || (month === offset && (source.id !== flows.source.accessionNumber || source.url !== flows.source.documentUrl))) return [];
      rest.push(pair[0]!);
      refs.add(pair[0]!.sources[0]!.id);
    }
    for (const [key,id,,concept] of metrics) {
      const rows = flows.rows.filter(f => f.concept === concept && f.start === start && f.end === at(offset));
      const row = rows[0];
      if (!row || !Number.isSafeInteger(row.value) || rows.some(f => f.value !== row.value)) return [];
      if (key !== "capex" && key !== "cfo") {
        const total = rest.reduce((sum,q) => sum + Number(q.figures[key]?.value ?? NaN) * q.scale, first[key]);
        if (total !== row.value) return [];
      } else if (key === "capex" && (row.value < first.capex || (offset === -12 && row.value > annual.capex))) return [];
      operands.set(id,[...(operands.get(id) ?? []),row]);
    }
  }
  for (const [key,id,label,concept] of metrics) {
    const [current,prior] = operands.get(id)!;
    if (!current || !prior) return [];
    const value = annual[key] + current.value - prior.value;
    if (!Number.isSafeInteger(value) || (key === "revenue" && value <= 0)) return [];
    const table = key === "capex" || key === "cfo" ? annual.cashTable : annual.incomeTable;
    facts.push({ id, label: label + ", trailing twelve months", value, currency, unit:currency, periodType:"ttm",
      periodStart:at(-12,true), periodEnd:end, basis:"derived", formula:"prior fiscal year + current YTD - prior YTD",
      sourceRefs:[...refs, "424B4:table-" + table, concept, current.id, prior.id],
      rationale:annualEnd + " fiscal year " + annual[key] + " + " + current.value + " through " + end + " - " + prior.value + " through " + at(-12) + "." });
  }
  return facts;
}

/** Read only existing archives when a young issuer lacks four consecutive quarters.
 * An uncertain date, dollar unit, source or comparative leaves the gap visible. */
export async function prospectusTrailingFacts(env: DisclosureArchiveEnv, flows: FiledFlows,
  query: { ticker: string; cik: string; currency: string; researchAsOf: string; quarters: FindingData["quarters"] }): Promise<ValuationFact[]> {
  const { ticker, cik, currency, researchAsOf, quarters } = query;
  const src = flows.source, window = windows(flows);
  if (!window || currency !== "USD" || !Number(cik) || src.ticker !== ticker || src.form !== "10-Q"
    || edgarArchiveCik(src.documentUrl) !== Number(cik) || src.filedAt < src.reportDate || src.filedAt.slice(0,10) > researchAsOf.slice(0,10)) return [];
  const audits = await readStoredAudits(env.DB,ticker,window.currentStart);
  const available = audits.filter(a => edgarArchiveCik(a.source.documentUrl) === Number(cik)
    && Date.parse(a.archivedAt) <= Date.parse(researchAsOf) && availableAt(a.source.filedAt,researchAsOf,a.archivedAt));
  if (available.some(a => /^10-K(\/A)?$/.test(a.source.form) && a.source.reportDate === window.annualEnd)) return [];
  const eligible = available.filter(a => a.source.form === "424B4" && a.source.filedAt <= src.filedAt
    && a.sourceBytes <= SEC_DOCUMENT_MAX_BYTES && a.rawKey.startsWith("financial-disclosures/")
    && a.rawKey.endsWith("/" + ticker + "/" + a.source.accessionNumber + "/" + a.documentId + "/" + a.contentSha256 + "/source.html"));
  const prospectus = eligible[0];
  if (eligible.length !== 1 || !prospectus || !prospectus.source.documentUrl.includes("/" + prospectus.source.accessionNumber.replaceAll("-","") + "/")
    || await sha256(prospectus.source.documentUrl) !== prospectus.documentId) return [];
  const raw = await env.SEC_FILINGS.get(prospectus.rawKey);
  if (!raw) return [];
  const text = await raw.text();
  if (await sha256(text) !== prospectus.contentSha256) return [];
  return reconcile(readProspectusPeriods(text,currency), flows, quarters, window,
    [src.accessionNumber, src.documentUrl, prospectus.source.accessionNumber, prospectus.source.documentUrl], currency);
}
