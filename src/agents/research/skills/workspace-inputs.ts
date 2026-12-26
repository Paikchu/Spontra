import type { BusinessFlowQuarter, FlowAmount, PublicBusinessFlow } from "../../../foundation/financials/business-flow-contract.ts";
import type { CapitalLine, CapitalQuarter } from "../../../foundation/financials/capital-structure-contract.ts";
import { readMapDerived, type MapDerived } from "../../../foundation/financials/data/derived.ts";
import { readCompletePublicationForTicker } from "../../../foundation/financials/data/publication.ts";
import type { ResearchReferenceInput, ResearchSkillId } from "../contract.ts";

const MAX_EARNINGS_QUARTERS = 12;
const MAX_BUSINESS_SEGMENTS = 8;

export function formatReferencesMarkdown(references: ResearchReferenceInput[]): string {
  if (!references.length) return "# 补充参考资料\n\n（无额外指定参考资料）\n";
  const sections = references.map((reference, index) => {
    const title = reference.label || (reference.kind === "url" ? "参考链接" : "补充说明");
    return `## ${index + 1}. ${title}\n\n${reference.content}`;
  });
  return ["# 补充参考资料", "", ...sections].join("\n");
}

function csvRow(values: string[]): string {
  return values.map(value => /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value).join(",");
}

function decimalParts(raw: string) {
  const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(raw.trim());
  if (!match || !Number.isFinite(Number(raw))) return null;
  const [, sign, whole, fraction = "", exponent = "0"] = match;
  const places = fraction.length - Number(exponent);
  if (Math.abs(places) > 400) return null;
  return { digits: BigInt(sign + whole + fraction), places };
}

function formatDecimal(digits: bigint, places: number): string {
  if (!digits) return "0";
  if (places <= 0) return digits.toString() + "0".repeat(-places);
  const magnitude = digits.toString().replace(/^-/, "").padStart(places + 1, "0");
  const fraction = magnitude.slice(-places).replace(/0+$/, "");
  const integer = magnitude.slice(0, -places);
  return (digits < 0 ? "-" : "") + integer + (fraction ? "." + fraction : "");
}

export function inCurrencyUnits(amount: FlowAmount | null | undefined, scale: number): string {
  if (amount?.value == null) return "";
  const value = decimalParts(amount.value);
  const multiplier = decimalParts(String(scale));
  if (!value || !multiplier || scale <= 0) return "";
  return formatDecimal(value.digits * multiplier.digits, value.places + multiplier.places);
}

function groupTotal<Group extends string>(lines: CapitalLine<Group>[] | null, group: Group): string {
  const matching = lines?.filter(line => line.group === group);
  if (!matching?.length) return "";
  let sum = BigInt(0);
  let places = 0;
  for (const line of matching) {
    const amount = decimalParts(line.value);
    if (!amount) return "";
    const commonPlaces = Math.max(places, amount.places);
    sum = sum * BigInt(10) ** BigInt(commonPlaces - places)
      + amount.digits * BigInt(10) ** BigInt(commonPlaces - amount.places);
    places = commonPlaces;
  }
  return formatDecimal(group === "capex" ? -sum : sum, places);
}

function quarterValues(quarter: BusinessFlowQuarter, capital?: CapitalQuarter, asOf?: string) {
  const { periodStart, periodEnd, currency, scale, figures } = quarter;
  const flow = capital?.cashFlow;
  const cashFlow = flow?.periodEnd === periodEnd && flow.currency === currency
    && (!periodStart || periodStart === flow.periodStart)
    && (!asOf || !flow.sources?.some(source => source.filedAt.slice(0, 10) > asOf)) ? flow : null;
  const sheet = capital?.balanceSheet;
  const balance = sheet?.asOf === periodEnd && sheet.currency === currency
    && (!asOf || !sheet.source?.filedAt || sheet.source.filedAt.slice(0, 10) <= asOf) ? sheet : null;
  return {
    revenue: inCurrencyUnits(figures.revenue, scale),
    grossProfit: inCurrencyUnits(figures.gross, scale),
    operatingIncome: inCurrencyUnits(figures.operating, scale),
    netIncome: inCurrencyUnits(figures.net, scale),
    operatingCashFlow: cashFlow?.operating.total ?? "",
    capex: cashFlow ? groupTotal(cashFlow.investing.lines, "capex") : "",
    cash: balance ? groupTotal(balance.assets, "cash") : "",
    debt: balance ? groupTotal(balance.liabilities, "debt") : "",
  };
}

const commonColumns = ["revenue", "grossProfit", "operatingIncome", "netIncome", "operatingCashFlow", "capex"] as const;

export function buildResearchFinancials(
  skill: ResearchSkillId,
  flow: PublicBusinessFlow | null,
  derived: MapDerived | null,
  asOf?: string,
) {
  const business = skill === "business";
  const header = business
    ? ["periodEnd", "fiscal", ...commonColumns, "research", "cash", "debt", "segments", "currency"]
    : ["periodEnd", ...commonColumns, "currency"];

  const byPeriod = new Map<string, BusinessFlowQuarter>();
  for (const quarter of derived?.reports?.quarters ?? []) byPeriod.set(quarter.periodEnd, quarter);
  for (const quarter of flow?.quarters ?? []) byPeriod.set(quarter.periodEnd, quarter);
  const latestFirst = [...byPeriod.values()]
    .filter(q => !asOf || (q.periodEnd <= asOf && (!q.reportedAt || q.reportedAt.slice(0, 10) <= asOf)
      && !q.sources?.some(source => source.publishedAt && source.publishedAt.slice(0, 10) > asOf)))
    .sort((a, b) => b.periodEnd.localeCompare(a.periodEnd));
  const quarters = business ? latestFirst : latestFirst.slice(0, MAX_EARNINGS_QUARTERS);
  const productLeads = business ? [...new Set(quarters[0]?.segments.flatMap(segment =>
    segment.id === "reported-company-total" ? [] : [segment.name, ...segment.products],
  ))] : [];
  const capitalByPeriod = new Map(derived?.capital?.quarters.map(quarter => [quarter.periodEnd, quarter]));

  const rows = quarters.map(quarter => {
    const values = quarterValues(quarter, capitalByPeriod.get(quarter.periodEnd), asOf);
    const common = commonColumns.map(key => values[key]);
    if (!business) return csvRow([quarter.periodEnd, ...common, quarter.currency]);
    const fiscal = quarter.fiscalYear && quarter.fiscalQuarter ? `FY${quarter.fiscalYear}Q${quarter.fiscalQuarter}` : "";
    const segments = quarter.segments
      .slice(0, MAX_BUSINESS_SEGMENTS)
      .map(segment => `${segment.name}:${inCurrencyUnits(segment.revenue, quarter.scale)}`)
      .join(" | ");
    const research = inCurrencyUnits(quarter.figures.research, quarter.scale);
    return csvRow([quarter.periodEnd, fiscal, ...common, research, values.cash, values.debt, segments, quarter.currency]);
  });
  return {
    csv: [csvRow(header), ...rows].join("\n"),
    quarterCount: quarters.length,
    productLeads,
    latestPeriod: quarters[0]?.periodEnd,
    currency: quarters[0]?.currency,
  };
}

export async function readResearchFinancials(db: D1Database | undefined, ticker: string, skill: ResearchSkillId, asOf?: string) {
  const publication = db ? await readCompletePublicationForTicker(db, ticker).catch(() => null) : null;
  const flow = publication?.status === "ready" ? publication.flow : null;
  const derived = db && flow ? await readMapDerived(db, flow).catch(() => null) : null;
  return buildResearchFinancials(skill, flow, derived, asOf);
}
