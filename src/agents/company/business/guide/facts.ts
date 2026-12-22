import type { StudyPlan, ExpertBrief } from "./study.ts";
import type { AnalysisEnv } from "../../../../operations.ts";
import type { BusinessFlowQuarter, FlowAmount } from "../../../../foundation/financials/business-flow-contract.ts";
import type { PublicCapitalStructure } from "../../../../foundation/financials/capital-structure-contract.ts";
import { readCompletePublicationForTicker } from "../../../../foundation/financials/data/publication.ts";
import { readMapDerived } from "../../../../foundation/financials/data/derived.ts";
import { quarterlyCapital } from "../../../../foundation/financials/data/quarterly-statements.ts";
import { listFilingMaterials } from "../../../../foundation/filing-material/index.ts";
import { companyName } from "../../../../lib/catalog/issuer-directory.ts";
import { issuerNames } from "../disclosures.ts";
import { guideFilings, filingEvidence } from "./filings.ts";
import type { BusinessMapDocument } from "../publication/contract.ts";

/** A software mention alone can describe an input used by any industry. */
export function sellsSoftware(text: string) {
  return /\b(?:SaaS|software as a service|per[ -]seat|cloud applications|subscription software|software (?:subscriptions?|licen[cs](?:e|es|ing)|products?|solutions?|revenue))\b/i.test(text);
}

export type Source = BusinessMapDocument["sources"][number];
export type Evidence = Source & { text: string };
export type Check = { id: string; label: string; value: string; sources: Source[] };
export type GuideFacts = {
  ticker: string; company: string; periodEnd: string; asOf: string; currency: string;
  checks: Check[]; evidence: Evidence[];
  studyPlan?: StudyPlan; expertBriefs?: ExpertBrief[]; expertGaps?: string[];
  expertAudit?: { planned: number; attempted: number; accepted: number };
};

function amount(value: FlowAmount | undefined, quarter: BusinessFlowQuarter): number | null {
  if (!value?.value?.trim() || !(quarter.scale > 0)) return null;
  const n = Number(value.value) * quarter.scale;
  return Number.isFinite(n) ? n : null;
}

function money(n: number, currency: string) {
  const [divisor, unit] = Math.abs(n) >= 1e8 ? [1e8, "亿"] : Math.abs(n) >= 1e4 ? [1e4, "万"] : [1, ""];
  return (n / divisor).toLocaleString("zh-CN", { maximumFractionDigits: 2 }) + unit + (currency === "USD" ? "美元" : currency);
}

/** Only publish a measure with its own quarter, currency and complete lineage.
 * The model selects a diagnostic and explains it. It never fills in a number. */
export function financialChecks(q: BusinessFlowQuarter, capital: PublicCapitalStructure | null): Check[] {
  const checks: Check[] = [];
  const revenue = amount(q.figures.revenue, q);
  const operating = amount(q.figures.operating, q);
  const { currency, periodEnd } = q;
  function incomeSources(...items: Array<FlowAmount | undefined>): Source[] {
    const ids = [...new Set(items.flatMap(item => item?.sourceIds ?? []))];
    if (!ids.length || items.some(item => !item?.sourceIds.length)) return [];
    const sources = q.sources.filter(s => ids.includes(s.id) && s.url.startsWith("https://"));
    return sources.length === ids.length ? sources.map((s, i) => ({
      id: "income" + i, title: s.title, url: s.url, date: s.publishedAt || periodEnd, locator: periodEnd + " · 利润表", category: "sec",
    })) : [];
  }
  if (revenue !== null) checks.push({ id: "sales", label: "营业收入", value: money(revenue, currency), sources: incomeSources(q.figures.revenue) });
  if (operating !== null && revenue !== null && revenue > 0 && q.incomeModel !== "financial") {
    checks.push({ id: "margin", label: "营业利润率", value: (operating / revenue * 100).toFixed(1) + "%", sources: incomeSources(q.figures.revenue, q.figures.operating) });
  }
  const cash = capital?.quarters.find(x => x.periodEnd === periodEnd)?.cashFlow;
  const duration = cash ? (Date.parse(cash.periodEnd) - Date.parse(cash.periodStart)) / 86400000 : 0;
  if (cash && duration >= 70 && duration <= 110 && cash.periodEnd === periodEnd && cash.currency === currency && (!q.periodStart || cash.periodStart === q.periodStart)
      && cash.sources.length && cash.sources.every(s => s.url.startsWith("https://"))) {
    const sources: Source[] = cash.sources.map((s, i) => ({
      id: "cash" + i, title: s.form + " · " + s.accession, date: s.filedAt, url: s.url, category: "sec",
      locator: periodEnd + " · 现金流量表" + (cash.basis === "derived" ? "（累计数相减）" : ""),
    }));
    const operatingCash = Number(cash.operating.total);
    if (cash.operating.total.trim() && Number.isFinite(operatingCash)) {
      checks.push({ id: "cash", label: "经营现金流", value: money(operatingCash, currency), sources });
      const spending = cash.investing.lines?.filter(line => line.group === "capex") ?? [];
      if (spending.length && spending.every(line => line.value.trim() && Number.isFinite(Number(line.value)) && Number(line.value) <= 0)) {
        const capex = -spending.reduce((sum, line) => sum + Number(line.value), 0);
        checks.push({ id: "investment", label: "经营现金流与购建资产支出",
          value: "经营现金流 " + money(operatingCash, currency) + "，购建资产支出 " + money(capex, currency), sources });
      }
    }
  }
  return checks.filter(check => check.sources.length);
}

export async function loadGuideFacts(env: AnalysisEnv, ticker: string, now: Date): Promise<GuideFacts> {
  const db = env.DB!;
  const [publication, name] = await Promise.all([readCompletePublicationForTicker(db, ticker), companyName(db, ticker)]);
  if (!publication.flow || publication.flow.ticker !== ticker) throw Error("Missing company financial statements for " + ticker);
  const company = issuerNames(name ?? ticker)[0] ?? ticker;
  const [derived, materials] = await Promise.all([readMapDerived(db, publication.flow), listFilingMaterials(env, ticker)]);
  const asOf = now.toISOString().slice(0, 10);
  const latest = [...publication.flow.quarters, ...(derived?.reports?.quarters ?? [])]
    .filter(q => q.periodType === "3M" && q.periodEnd <= asOf && q.sources.length &&
      q.sources.every(s => !s.publishedAt || s.publishedAt.slice(0, 10) <= asOf))
    .sort((a,b) => b.periodEnd.localeCompare(a.periodEnd))[0];
  if (!latest) throw Error("No completed fiscal quarter for " + ticker);
  const [snapshots, capital] = await Promise.all([
    guideFilings(env, ticker, company, latest, materials, now),
    quarterlyCapital({DB:db, SEC_FILINGS:env.SEC_FILINGS}, ticker, derived?.capital),
  ]);
  const evidence = filingEvidence(snapshots);
  const checks = financialChecks(latest, capital).filter(c => c.sources.every(s => s.date.slice(0,10) <= asOf));
  if (!evidence.length || !checks.length) throw Error("Missing original SEC text or traceable company data for " + ticker);
  return { ticker, company, asOf, periodEnd: latest.periodEnd, currency: latest.currency, checks, evidence };
}
