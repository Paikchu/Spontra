import type { MaterialSnapshot, MaterialState } from "../../../foundation/filing-material/contract.ts";
import { readMaterialSnapshot } from "../../../foundation/filing-material/store.ts";
import { edgarArchiveCik } from "../../../foundation/sec-archive/sec-sources.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { ValuationFact } from "./contract.ts";

type Request = { ticker: string; periodEnd: string; currency: string; researchAsOf: string; cik: string };
type Ready = Extract<MaterialState, { status: "ready" }>;

/** Read only a ready original for the target period. Never enqueue a download or a parse on a valuation read. */
export async function statementFallback(env: AnalysisEnv, states: MaterialState[], request: Request): Promise<ValuationFact[]> {
  const selected = states.filter((s): s is Ready => s.status === "ready" && s.ref.ticker === request.ticker
    && s.filing.reportDate === request.periodEnd && /^10-[QK](?:\/A)?$/.test(s.filing.form)
    && Date.parse(s.preparedAt) <= Date.parse(request.researchAsOf) && s.filing.filedAt.slice(0, 10) <= request.researchAsOf.slice(0, 10))
    .sort((a, b) => b.filing.filedAt.localeCompare(a.filing.filedAt) || b.filing.accession.localeCompare(a.filing.accession))[0];
  if (!selected) return [];
  return financingFromFiling(await readMaterialSnapshot(env, selected.ref), request);
}

/** A missing complete sheet does not erase individually tagged amounts. Only
 * pair current and non-current balances from the same consolidated filing. */
export function financingFromFiling(material: MaterialSnapshot, request: Request): ValuationFact[] {
  const { filing, ref } = material;
  const { periodEnd, currency, ticker, cik, researchAsOf } = request;
  if (ref.ticker !== ticker || filing.ticker !== ticker || filing.accession !== ref.accession || !Number(cik)
    || Number(filing.cik) !== Number(cik) || edgarArchiveCik(filing.documentUrl) !== Number(cik)
    || filing.reportDate !== periodEnd || !/^10-[QK](?:\/A)?$/.test(filing.form)
    || filing.filedAt.slice(0, 10) > researchAsOf.slice(0, 10) || !(Date.parse(material.createdAt) <= Date.parse(researchAsOf))) return [];
  const tagged = material.facts.filter(f => f.tagged && !f.dimensions && f.periodEnd === periodEnd && f.periodStart === null
    && f.periodMonths === 0 && f.unit === currency && f.sourceLocator);
  const facts: ValuationFact[] = [];
  function amount(id: string, label: string, total: string | null, current: string, noncurrent: string) {
    const rows = [total, current, noncurrent].map(name => name ? tagged.filter(f => f.concept === "us-gaap:" + name) : []);
    if (rows.some(group => new Set(group.map(f => f.value)).size > 1 || group.some(f => !Number.isFinite(f.value) || f.value < 0))) return;
    const [whole, short, long] = rows.map(g => g[0]);
    if (!whole && (!short || !long)) return;
    if (whole && short && long && whole.value !== short.value + long.value) return;
    const used = whole ? [whole] : [short!, long!];
    facts.push({ id, label, value: whole?.value ?? (short!.value + long!.value), unit: currency, currency,
      periodType: "instant", periodStart: null, periodEnd, basis: whole ? "reported" : "derived",
      formula: whole ? null : current + " + " + noncurrent,
      sourceRefs: [ref.accession, filing.documentUrl, ...used.flatMap(f => [f.concept!, f.factId])],
      rationale: "Consolidated period-end balances from the same formal SEC filing." });
  }
  amount("debt", "Current debt and non-current borrowings", null, "DebtCurrent", "LongTermDebtNoncurrent");
  amount("finance_leases", "Finance lease liabilities", "FinanceLeaseLiability", "FinanceLeaseLiabilityCurrent", "FinanceLeaseLiabilityNoncurrent");
  amount("operating_leases", "Operating lease liabilities", "OperatingLeaseLiability", "OperatingLeaseLiabilityCurrent", "OperatingLeaseLiabilityNoncurrent");
  return facts;
}
