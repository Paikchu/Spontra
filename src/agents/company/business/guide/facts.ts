import { hostOf } from "../../../../ai/web-search/read-page.ts";
import type { AnalysisEnv } from "../../../../operations.ts";
import type { PublicBusinessFlow, FlowAmount, BusinessFlowQuarter } from "../../../../foundation/financials/business-flow-contract.ts";
import { readCompletePublicationForTicker } from "../../../../foundation/financials/data/publication.ts";
import { readMapDerived, type MapDerived } from "../../../../foundation/financials/data/derived.ts";
import { getSecFundamentals } from "../../../../foundation/financials/fundamentals/sec-fundamentals.ts";
import type { PublicCapitalStructure } from "../../../../foundation/financials/capital-structure-contract.ts";
import { listFilingMaterials, readMaterialSnapshot } from "../../../../foundation/filing-material/index.ts";
import { findFilingTables, readFilingMarkdown, readFilingTable, searchFilingMarkdown } from "../../../../foundation/filing-material/read.ts";
import type { MaterialSnapshot, MaterialState } from "../../../../foundation/filing-material/contract.ts";
import { D1SecRepository } from "../../earnings/index.ts";
import { getMergedEarningsContext } from "../../earnings/index.ts";
import { readyTranscripts } from "../../earnings/index.ts";
import { freezeCompanyResearch } from "../../../market/shared/index.ts";
import type { PublicResearchEnv } from "../../../market/shared/store.ts";
import { readValuationResponse } from "../../valuation/index.ts";
import { isGeographicSegmentPartition, readBusinessTreeResponse } from "../tree/workflow.ts";
import { readBusinessExplainerResponse } from "../explainer/workflow.ts";
import type { BusinessTree, TreeBranch } from "../tree-contract.ts";
import type { BusinessExplainer, BusinessExplanation } from "../explainer-contract.ts";
import { excerpt } from "../explainer/agent.ts";
import { readPeersResponse } from "../peers/read.ts";
import type { GuideSourceCategory } from "../publication/contract.ts";
import type { GuideBusiness, GuidePeerBenchmark, GuideSource, RevenuePoint } from "./render.ts";

export type ReadyTranscriptRecord = Awaited<ReturnType<typeof readyTranscripts>>[number];

export type GuideFilingArchive = {
  ticker: string;
  snapshots: readonly MaterialSnapshot[];
  transcripts: readonly ReadyTranscriptRecord[];
  fallbackFilingUrlByAccession: ReadonlyMap<string, string>;
};

export type ValuationSnapshot = {
  dilutedEps: number | null;
  ordinaryShares: number | null;
  depreciationAndAmortization: number | null;
  stockBasedCompensation: number | null;
};

export type CompanyFinancialSummary = {
  periodEnd: string;
  currency: string;
  totalRevenue: number | null;
  totalOperatingIncome: number | null;
  revenueYoyPct: number | null;
  grossMarginPct: number | null;
  grossMarginYoyPts: number | null;
  operatingMarginPct: number | null;
  operatingMarginYoyPts: number | null;
  cfo: number | null;
  capex: number | null;
  fcf: number | null;
  rpoTotal: number | null;
  ttmRevenue: number | null;
  ttmOperatingIncome: number | null;
  ttmCfo: number | null;
  ttmCapex: number | null;
  ttmFcf: number | null;
  daToCapexPct: number | null;
  capexToCfoPct: number | null;
  cfoToOperatingIncomePct: number | null;
  sbcToRevenuePct: number | null;
  capexToDaRatio: number | null;
  netCash: number | null;
  rpoSeries: Array<{ periodEnd: string; total: number; within24mSharePct: number | null }>;
  netPpeSeries: Array<{ periodEnd: string; amount: number }>;
  buybacksSeries: Array<{ periodEnd: string; amount: number }>;
  valuation: ValuationSnapshot | null;
};

export type BusinessFacts = GuideBusiness & {
  flowNodeId: string;
  tree: TreeBranch | null;
  explainer: BusinessExplanation | null;
  evidence: Array<GuideSource & { passage: string }>;
  peers: Array<{ ticker: string; unitName: string; tier: string; sector: string; revenue: number | null }>;
  contextNotes: string[];
};

export type GuideFacts = {
  ticker: string;
  company: string;
  periodEnd: string;
  currency: string;
  totalRevenue: number | null;
  totalOperatingIncome: number | null;
  companyFinancials: CompanyFinancialSummary;
  companyTranscriptExcerpt: string | null;
  memoryItems: Array<{ topicKey: string; memoryType: string; statement: string; horizon: string | null; nextTest: string | null; falsifier: string | null }>;
  macroIndustryContext: Array<{ title: string; summary: string; claims: string[] }>;
  businesses: BusinessFacts[];
};

export type SegmentSupplemental = {
  evidence: Array<GuideSource & { passage: string }>;
  peers: BusinessFacts["peers"];
  peerBenchmarks?: GuidePeerBenchmark[];
  segmentOpHistory?: Map<string, { periodEnd: string; operatingIncome: number }>;
  contextNotes: string[];
};

export type GuideSupplemental = {
  derivedFlow?: PublicBusinessFlow | null;
  capital?: PublicCapitalStructure | null;
  fundamentals?: Record<string, number>;
  companyTranscriptExcerpt?: string | null;
  memoryItems?: GuideFacts["memoryItems"];
  macroIndustryContext?: GuideFacts["macroIndustryContext"];
  companyContextNotes?: string[];
  bySegment?: Record<string, SegmentSupplemental>;
};

const DAY_MS = 86_400_000;
const STOP_WORDS = new Set(["and", "the", "for", "with", "other", "all", "segment", "segments", "business", "group", "services", "products", "solutions", "inc", "corp"]);

/** Classifies non-SEC sources accurately instead of labeling transcripts or blogs as official filings. */
export function classifySourceCategory(url: string, title: string, declaredKind?: string): GuideSourceCategory {
  if (declaredKind === "sec") return "sec";
  if (/transcript|earnings[- ]call|quartr\.com/i.test(`${title} ${url}`)) return "transcript";
  if (/^(?:investor|ir|newsroom|press|about)\./i.test(hostOf(url))) return "product";
  return "research";
}

/** Keeps multi-year comparative segment history intact when the XBRL parser only varies the fiscal year prefix. */
export function sameSegmentBasis(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return true;
  const normalize = (key: string) => key.replace(/^(deterministic-sec-segment:)\d{4}:/, "$1");
  return normalize(a) === normalize(b);
}

function amount(value: FlowAmount | undefined | null, quarter: BusinessFlowQuarter): number | null {
  if (value?.value == null) return null;
  const n = Number(value.value);
  return Number.isFinite(n) ? n * quarter.scale : null;
}

function numStr(value: string | null | undefined): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function pctGrowth(current: number | null, prior: number | null): number | null {
  if (current === null || prior === null || prior <= 0) return null;
  return round1(((current - prior) / prior) * 100);
}

function isHttpsUrl(url: string | null | undefined): url is string {
  return typeof url === "string" && /^https:\/\/\S+/i.test(url.trim());
}

function findNeighborQuarter<T extends { periodEnd: string }>(list: readonly T[], targetPeriodEnd: string, minDays: number, maxDays: number): T | null {
  const targetMs = Date.parse(targetPeriodEnd);
  if (!Number.isFinite(targetMs)) return null;
  let best: { item: T; diff: number } | null = null;
  const ideal = (minDays + maxDays) / 2;
  for (const item of list) {
    const ms = Date.parse(item.periodEnd);
    if (!Number.isFinite(ms) || ms >= targetMs) continue;
    const days = (targetMs - ms) / DAY_MS;
    if (days < minDays || days > maxDays) continue;
    const diff = Math.abs(days - ideal);
    if (!best || diff < best.diff) best = { item, diff };
  }
  return best?.item ?? null;
}

function mergeQuarters(primary: readonly BusinessFlowQuarter[], derived: readonly BusinessFlowQuarter[]): BusinessFlowQuarter[] {
  const byPeriod = new Map<string, BusinessFlowQuarter>();
  for (const q of derived) byPeriod.set(q.periodEnd, q);
  for (const q of primary) byPeriod.set(q.periodEnd, q);
  return [...byPeriod.values()].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd)).slice(-8);
}

function sumValues(values: Array<number | null>): number | null {
  if (!values.length || values.some(v => v === null)) return null;
  return values.reduce<number>((sum, v) => sum + (v ?? 0), 0);
}

function buildValuationSnapshot(fundamentals?: Record<string, number>): ValuationSnapshot | null {
  if (!fundamentals || !Object.keys(fundamentals).length) return null;
  const pick = (k: string) => Number.isFinite(fundamentals[k]) ? fundamentals[k]! : null;
  return {
    dilutedEps: pick("diluted_eps"),
    ordinaryShares: pick("ordinary_shares"),
    depreciationAndAmortization: pick("depreciation_and_amortization"),
    stockBasedCompensation: pick("stock_based_compensation"),
  };
}

function buildCompanyFinancials(
  quarters: readonly BusinessFlowQuarter[],
  capital: PublicCapitalStructure | null | undefined,
  fundamentals?: Record<string, number>,
): CompanyFinancialSummary {
  const latest = quarters.at(-1)!;
  const totalRevenue = amount(latest.figures.revenue, latest);
  const totalOperatingIncome = amount(latest.figures.operating, latest);
  const gross = amount(latest.figures.gross, latest);
  const yoyQuarter = findNeighborQuarter(quarters, latest.periodEnd, 335, 395);
  const yoyRevenue = yoyQuarter && yoyQuarter.currency === latest.currency ? amount(yoyQuarter.figures.revenue, yoyQuarter) : null;
  const yoyGross = yoyQuarter && yoyQuarter.currency === latest.currency ? amount(yoyQuarter.figures.gross, yoyQuarter) : null;
  const yoyOperating = yoyQuarter && yoyQuarter.currency === latest.currency ? amount(yoyQuarter.figures.operating, yoyQuarter) : null;

  const grossMarginPct = totalRevenue && gross !== null ? round1((gross / totalRevenue) * 100) : null;
  const priorGrossMargin = yoyRevenue && yoyGross !== null ? round1((yoyGross / yoyRevenue) * 100) : null;
  const operatingMarginPct = totalRevenue && totalOperatingIncome !== null ? round1((totalOperatingIncome / totalRevenue) * 100) : null;
  const priorOpMargin = yoyRevenue && yoyOperating !== null ? round1((yoyOperating / yoyRevenue) * 100) : null;

  const capQuarters = (capital?.quarters ?? [])
    .filter(q => q.periodEnd <= latest.periodEnd)
    .slice()
    .sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
  const capQuarter = capQuarters.at(-1) ?? null;

  const capexOf = (q: NonNullable<typeof capQuarter>) => {
    const lines = q.cashFlow?.investing?.lines?.filter(l => l.group === "capex") ?? [];
    const vals = lines.map(l => numStr(l.value)).filter((v): v is number => v !== null);
    return vals.length ? vals.reduce((sum, v) => sum + Math.abs(v), 0) : null;
  };
  const cfo = numStr(capQuarter?.cashFlow?.operating?.total);
  const capex = capQuarter ? capexOf(capQuarter) : null;
  const fcf = cfo !== null && capex !== null ? cfo - capex : null;
  const rpoTotal = numStr(capQuarter?.rpo?.total);

  const last4Flow = quarters.slice(-4);
  const ttmRevenue = last4Flow.length === 4 ? sumValues(last4Flow.map(q => q.currency === latest.currency ? amount(q.figures.revenue, q) : null)) : null;
  const ttmOperatingIncome = last4Flow.length === 4 ? sumValues(last4Flow.map(q => q.currency === latest.currency ? amount(q.figures.operating, q) : null)) : null;
  const last4Cap = capQuarters.slice(-4);
  const ttmCfo = last4Cap.length === 4 ? sumValues(last4Cap.map(q => numStr(q.cashFlow?.operating?.total))) : null;
  const ttmCapex = last4Cap.length === 4 ? sumValues(last4Cap.map(capexOf)) : null;
  const ttmFcf = ttmCfo !== null && ttmCapex !== null ? ttmCfo - ttmCapex : null;

  const valuation = buildValuationSnapshot(fundamentals);
  const da = valuation?.depreciationAndAmortization ?? null;
  const daToCapexPct = da !== null && capex !== null && capex > 0 ? round1((da / capex) * 100) : null;
  const capexToCfoPct = capex !== null && cfo !== null && cfo > 0 ? round1((capex / cfo) * 100) : null;
  const cfoToOperatingIncomePct = ttmCfo !== null && ttmOperatingIncome !== null && ttmOperatingIncome > 0
    ? round1((ttmCfo / ttmOperatingIncome) * 100)
    : cfo !== null && totalOperatingIncome !== null && totalOperatingIncome > 0
      ? round1((cfo / totalOperatingIncome) * 100)
      : null;
  const fundTotalRev = fundamentals?.total_revenue;
  const sbcToRevenuePct = valuation?.stockBasedCompensation != null && Number.isFinite(fundTotalRev) && fundTotalRev! > 0
    ? round1((valuation.stockBasedCompensation / fundTotalRev!) * 100)
    : valuation?.stockBasedCompensation != null && ttmRevenue !== null && ttmRevenue > 0
      ? round1((valuation.stockBasedCompensation / ttmRevenue) * 100)
      : null;
  const capexToDaRatio = capex !== null && da !== null && da > 0 ? Math.round((capex / da) * 100) / 100 : null;

  let netCash: number | null = null;
  if (capQuarter?.balanceSheet) {
    const cashSum = capQuarter.balanceSheet.assets
      .filter(a => a.group === "cash")
      .map(a => numStr(a.value) ?? 0)
      .reduce((sum, v) => sum + v, 0);
    const debtSum = capQuarter.balanceSheet.liabilities
      .filter(l => l.group === "debt")
      .map(l => Math.abs(numStr(l.value) ?? 0))
      .reduce((sum, v) => sum + v, 0);
    netCash = cashSum - debtSum;
  }

  const rpoSeries = capQuarters
    .filter(q => q.rpo?.total)
    .slice(-4)
    .map(q => {
      const total = numStr(q.rpo?.total) ?? 0;
      const shareStr = q.rpo?.buckets?.[0]?.share;
      const shareNum = shareStr != null && Number.isFinite(Number(shareStr)) ? round1(Number(shareStr) * 100) : null;
      return { periodEnd: q.periodEnd, total, within24mSharePct: shareNum };
    });

  const netPpeSeries = capQuarters
    .map(q => {
      const prod = q.balanceSheet?.assets.filter(a => a.group === "productive").map(a => numStr(a.value)).filter((v): v is number => v !== null) ?? [];
      return prod.length ? { periodEnd: q.periodEnd, amount: prod.reduce((s, v) => s + v, 0) } : null;
    })
    .filter((x): x is { periodEnd: string; amount: number } => !!x)
    .slice(-4);

  const buybacksSeries = capQuarters
    .map(q => {
      const bb = q.cashFlow?.financing?.lines?.filter(l => l.group === "buybacks").map(l => numStr(l.value)).filter((v): v is number => v !== null) ?? [];
      return bb.length ? { periodEnd: q.periodEnd, amount: bb.reduce((s, v) => s + Math.abs(v), 0) } : null;
    })
    .filter((x): x is { periodEnd: string; amount: number } => !!x)
    .slice(-4);

  return {
    periodEnd: latest.periodEnd,
    currency: latest.currency,
    totalRevenue,
    totalOperatingIncome,
    revenueYoyPct: pctGrowth(totalRevenue, yoyRevenue),
    grossMarginPct,
    grossMarginYoyPts: grossMarginPct !== null && priorGrossMargin !== null ? round1(grossMarginPct - priorGrossMargin) : null,
    operatingMarginPct,
    operatingMarginYoyPts: operatingMarginPct !== null && priorOpMargin !== null ? round1(operatingMarginPct - priorOpMargin) : null,
    cfo,
    capex,
    fcf,
    rpoTotal,
    ttmRevenue,
    ttmOperatingIncome,
    ttmCfo,
    ttmCapex,
    ttmFcf,
    daToCapexPct,
    capexToCfoPct,
    cfoToOperatingIncomePct,
    sbcToRevenuePct,
    capexToDaRatio,
    netCash,
    rpoSeries,
    netPpeSeries,
    buybacksSeries,
    valuation,
  };
}

function segmentTerms(name: string, branch: TreeBranch | null): string[] {
  const words = `${name} ${branch?.children.slice(0, 4).map(c => c.name).join(" ") ?? ""}`
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/)
    .filter(w => w.length >= 3 && !STOP_WORDS.has(w));
  return [...new Set([name.toLowerCase(), ...words])].slice(0, 8);
}

function parseFactDimensions(raw: string): Array<[string, string]> {
  return raw
    .split(";")
    .map(part => part.trim())
    .filter(Boolean)
    .map(part => {
      const idx = part.indexOf("=");
      return idx > 0 ? [part.slice(0, idx).trim(), part.slice(idx + 1).trim()] as [string, string] : null;
    })
    .filter((pair): pair is [string, string] => !!pair);
}

/** Extracts 3-month segment operating income (EBIT) directly from archived XBRL facts in MaterialSnapshots. */
export function extractSegmentOperatingFacts(
  snapshots: readonly MaterialSnapshot[],
  segmentId: string,
  currency: string,
): { byPeriod: Map<string, { periodEnd: string; operatingIncome: number }>; passageIds: Set<string> } {
  const byPeriod = new Map<string, { periodEnd: string; operatingIncome: number }>();
  const passageIds = new Set<string>();

  for (const snapshot of snapshots) {
    for (const f of snapshot.facts) {
      if (!f.tagged || f.periodMonths !== 3 || !f.periodEnd) continue;
      const localConcept = f.concept?.split(":").at(-1) ?? "";
      if (localConcept !== "OperatingIncomeLoss" && localConcept !== "ProfitLossFromOperatingActivities") continue;
      const factUnit = f.unit.split("/")[0]?.trim() ?? "";
      if (factUnit && factUnit !== currency) continue;
      const dims = parseFactDimensions(f.dimensions);
      const segDim = dims.find(([axis]) => (axis.split(":").at(-1) ?? axis) === "StatementBusinessSegmentsAxis");
      if (!segDim || segDim[1] !== segmentId) continue;
      const allowedExtra = dims.every(([axis, member]) => {
        const localAxis = axis.split(":").at(-1) ?? axis;
        if (localAxis === "StatementBusinessSegmentsAxis") return member === segmentId;
        if (localAxis === "ConsolidationItemsAxis") return (member.split(":").at(-1) ?? member) === "OperatingSegmentsMember";
        return false;
      });
      if (!allowedExtra || !Number.isFinite(f.value)) continue;
      if (!byPeriod.has(f.periodEnd)) {
        byPeriod.set(f.periodEnd, { periodEnd: f.periodEnd, operatingIncome: f.value });
        passageIds.add(f.passageId);
      }
    }
  }
  return { byPeriod, passageIds };
}

/** Selects the operating-segment quarter matching `tree.periodEnd`, tolerating newer geographic-only quarters. */
export function selectGuideQuarter(
  quarters: readonly BusinessFlowQuarter[],
  tree: BusinessTree,
  explainer: BusinessExplainer,
): BusinessFlowQuarter | null {
  if (!quarters.length) return null;
  const matched = [...quarters].reverse().find(q => q.periodEnd === tree.periodEnd && q.segments.length > 0);
  if (!matched) return null;
  const hasNewerOperatingQuarter = quarters.some(
    q => q.periodEnd > matched.periodEnd && q.segments.length > 0 && !isGeographicSegmentPartition(q.segments),
  );
  if (hasNewerOperatingQuarter) return null;
  const branchIds = new Set(tree.branches.map(b => b.flowNodeId));
  const explainerIds = new Set(explainer.businesses.map(b => b.nodeId));
  const alignsTree = branchIds.size === 0 || matched.segments.some(s => branchIds.has(s.id));
  const alignsExplainer = explainerIds.size === 0 || matched.segments.some(s => explainerIds.has(s.id));
  return alignsTree && alignsExplainer ? matched : null;
}

export function collectGuideFacts(
  flow: PublicBusinessFlow,
  tree: BusinessTree,
  explainer: BusinessExplainer,
  supplemental?: GuideSupplemental,
): GuideFacts | null {
  const quarters = mergeQuarters(flow.quarters, supplemental?.derivedFlow?.quarters ?? []);
  const quarter = selectGuideQuarter(quarters, tree, explainer);
  if (!quarter) return null;

  const totalRevenue = amount(quarter.figures.revenue, quarter);
  const totalOperatingIncome = amount(quarter.figures.operating, quarter);
  const priorYearQuarter = findNeighborQuarter(quarters, quarter.periodEnd, 335, 395);
  const priorConsolidatedOp = priorYearQuarter && priorYearQuarter.currency === quarter.currency
    ? amount(priorYearQuarter.figures.operating, priorYearQuarter)
    : null;

  const businesses: BusinessFacts[] = quarter.segments.map(segment => {
    const branch = tree.branches.find(b => b.flowNodeId === segment.id) ?? null;
    const explanation = explainer.businesses.find(b => b.nodeId === segment.id) ?? null;
    const evidence: BusinessFacts["evidence"] = [];

    for (const [prefix, item, sources] of [["tree", branch, tree.sources], ["explainer", explanation, explainer.sources]] as const) {
      // Resolve claim ids within the publication that issued them (both use "s1", "s2", ...).
      const passages = new Map<string, Set<string>>();
      const visit = (node: unknown) => {
        if (Array.isArray(node)) { node.forEach(visit); return; }
        if (!node || typeof node !== "object") return;
        const fields = node as Record<string, unknown>;
        if (typeof fields.text === "string" && Array.isArray(fields.sourceIds)) {
          for (const id of fields.sourceIds) {
            if (typeof id !== "string") continue;
            const lines = passages.get(id) ?? new Set<string>();
            lines.add(fields.text);
            passages.set(id, lines);
          }
        }
        Object.values(fields).forEach(visit);
      };
      visit(item);
      for (const s of sources) {
        const text = passages.get(s.id);
        if (text && isHttpsUrl(s.url)) {
          evidence.push({
            id: `${prefix}-${s.id}`,
            title: s.title,
            url: s.url,
            date: s.publishedAt?.slice(0, 10) ?? "原文未标注日期",
            locator: `${segment.name} · ${prefix} · ${s.id}`,
            category: classifySourceCategory(s.url, s.title, s.kind),
            passage: [...text].join("\n"),
          });
        }
      }
    }

    const extra = supplemental?.bySegment?.[segment.id];
    const segOpMap = extra?.segmentOpHistory;

    const rawHistory: Array<{ periodEnd: string; amount: number; sourceIds: string[] }> = [];
    for (const q of quarters) {
      const s = q.segments.find(row => row.id === segment.id);
      const value = amount(s?.revenue, q);
      if (!s || value === null || q.currency !== quarter.currency || !sameSegmentBasis(s.revenue?.comparabilityKey, segment.revenue?.comparabilityKey)) continue;
      const sourceIds: string[] = [];
      for (const source of q.sources.filter(source => s.revenue?.sourceIds.includes(source.id))) {
        if (!isHttpsUrl(source.url)) continue;
        const locator = s.revenue?.lineage?.[0]?.contextId ?? s.disclosure;
        const id = `figure-${source.id}-${q.periodEnd}`;
        sourceIds.push(id);
        if (!evidence.some(e => e.id === id)) {
          evidence.push({
            id,
            title: source.title,
            url: source.url,
            date: source.publishedAt?.slice(0, 10) ?? q.periodEnd,
            locator: `${q.periodEnd} · ${s.name} · ${locator}`,
            category: "sec",
            passage: `${q.periodEnd} · ${s.name}: ${value} ${q.currency}`,
          });
        }
      }
      if (sourceIds.length) rawHistory.push({ periodEnd: q.periodEnd, amount: value, sourceIds });
    }

    const history: RevenuePoint[] = rawHistory.map(point => {
      const priorYear = findNeighborQuarter(rawHistory, point.periodEnd, 335, 395);
      const opEntry = segOpMap?.get(point.periodEnd);
      const operatingIncome = opEntry ? opEntry.operatingIncome : null;
      const opMarginPct = operatingIncome !== null && point.amount > 0 ? round1((operatingIncome / point.amount) * 100) : null;
      return {
        ...point,
        yoyPct: pctGrowth(point.amount, priorYear?.amount ?? null),
        ...(operatingIncome !== null ? { operatingIncome, opMarginPct } : {}),
      };
    });

    const segRev = amount(segment.revenue, quarter);
    const revenueSharePct = totalRevenue && totalRevenue > 0 && segRev !== null && segRev >= 0
      ? round1((segRev / totalRevenue) * 100)
      : null;
    const latestPoint = rawHistory.at(-1) ?? null;
    const priorQuarter = latestPoint ? findNeighborQuarter(rawHistory, latestPoint.periodEnd, 70, 115) : null;
    const priorYearPoint = latestPoint ? findNeighborQuarter(history, latestPoint.periodEnd, 335, 395) : null;
    const yoyGrowthPct = history.at(-1)?.yoyPct ?? null;
    const prevYoyGrowthPct = history.length >= 2 ? history.at(-2)?.yoyPct ?? null : null;
    const yoyAccelPts = yoyGrowthPct !== null && prevYoyGrowthPct !== null ? round1(yoyGrowthPct - prevYoyGrowthPct) : null;
    const qoqGrowthPct = pctGrowth(latestPoint?.amount ?? null, priorQuarter?.amount ?? null);

    const segOpCurrent = segOpMap?.get(quarter.periodEnd)?.operatingIncome ?? null;
    const segOpList = segOpMap ? [...segOpMap.values()] : [];
    const priorYearSegOp = findNeighborQuarter(segOpList, quarter.periodEnd, 335, 395)?.operatingIncome ?? null;
    const operatingIncomeYoyPct = pctGrowth(segOpCurrent, priorYearSegOp);
    const operatingMarginPct = segRev && segRev > 0 && segOpCurrent !== null ? round1((segOpCurrent / segRev) * 100) : null;
    const priorYearSegRev = priorYearPoint?.amount ?? null;
    const priorYearOpMargin = priorYearSegRev && priorYearSegRev > 0 && priorYearSegOp !== null
      ? round1((priorYearSegOp / priorYearSegRev) * 100)
      : null;
    const operatingMarginYoyPts = operatingMarginPct !== null && priorYearOpMargin !== null
      ? round1(operatingMarginPct - priorYearOpMargin)
      : null;
    const operatingIncomeSharePct = totalOperatingIncome && totalOperatingIncome > 0 && segOpCurrent !== null
      ? round1((segOpCurrent / totalOperatingIncome) * 100)
      : null;
    const incrementalEbitContributionPct = totalOperatingIncome !== null && priorConsolidatedOp !== null && (totalOperatingIncome - priorConsolidatedOp) !== 0 && segOpCurrent !== null && priorYearSegOp !== null
      ? round1(((segOpCurrent - priorYearSegOp) / (totalOperatingIncome - priorConsolidatedOp)) * 100)
      : null;
    const margin100bpsAnnualEbitImpact = segRev !== null && segRev > 0 ? Math.round(segRev * 0.01 * 4) : null;

    if (extra) {
      for (const item of extra.evidence) {
        if (!evidence.some(e => e.id === item.id) && isHttpsUrl(item.url)) {
          evidence.push(item);
        }
      }
    }

    return {
      businessId: segment.id.replace(/[^A-Za-z0-9_-]/g, "-").toLowerCase(),
      flowNodeId: segment.id,
      title: segment.name,
      revenue: segRev,
      revenueSharePct,
      yoyGrowthPct,
      qoqGrowthPct,
      yoyAccelPts,
      operatingIncome: segOpCurrent,
      operatingIncomeYoyPct,
      operatingMarginPct,
      operatingMarginYoyPts,
      operatingIncomeSharePct,
      incrementalEbitContributionPct,
      margin100bpsAnnualEbitImpact,
      history,
      tree: branch,
      explainer: explanation,
      evidence,
      peers: extra?.peers ?? [],
      peerBenchmarks: extra?.peerBenchmarks ?? [],
      contextNotes: [...(extra?.contextNotes ?? []), ...(supplemental?.companyContextNotes ?? [])],
    };
  });

  if (businesses.some(b => !b.tree && !b.explainer)) return null;

  return {
    ticker: flow.ticker,
    company: tree.companyName,
    periodEnd: quarter.periodEnd,
    currency: quarter.currency,
    totalRevenue,
    totalOperatingIncome,
    companyFinancials: buildCompanyFinancials(quarters, supplemental?.capital, supplemental?.fundamentals),
    companyTranscriptExcerpt: supplemental?.companyTranscriptExcerpt ?? null,
    memoryItems: supplemental?.memoryItems ?? [],
    macroIndustryContext: supplemental?.macroIndustryContext ?? [],
    businesses,
  };
}

async function readSegmentMaterialEvidence(
  env: AnalysisEnv,
  snapshots: readonly MaterialSnapshot[],
  segmentName: string,
  branch: TreeBranch | null,
  priorityTableIds: ReadonlySet<string>,
): Promise<Array<GuideSource & { passage: string }>> {
  const terms = segmentTerms(segmentName, branch);
  const out: Array<GuideSource & { passage: string }> = [];
  const seen = new Set<string>();

  for (let sIdx = 0; sIdx < Math.min(2, snapshots.length); sIdx++) {
    const snapshot = snapshots[sIdx]!;
    const filingDate = snapshot.filing.filedAt.slice(0, 10);
    const filingLabel = `${snapshot.filing.form} (${snapshot.filing.reportDate || filingDate})`;

    const priorityTables = snapshot.tables.filter(t => priorityTableIds.has(t.tableId));
    const companyFinTables = sIdx === 0
      ? [
          ...findFilingTables(snapshot, { name: "cash flows", limit: 1 }).tables,
          ...findFilingTables(snapshot, { name: "commitments", limit: 1 }).tables,
          ...findFilingTables(snapshot, { description: "remaining performance", limit: 1 }).tables,
        ]
      : [];

    const tables = [
      ...priorityTables,
      ...findFilingTables(snapshot, { name: segmentName, limit: 2 }).tables,
      ...findFilingTables(snapshot, { description: `${segmentName} operating`, limit: 2 }).tables,
      ...findFilingTables(snapshot, { name: "segment", limit: 2 }).tables,
      ...companyFinTables,
    ];
    let segTableAdded = 0;
    for (const table of tables) {
      const isPriority = priorityTableIds.has(table.tableId) || companyFinTables.some(c => c.tableId === table.tableId);
      if (!isPriority && segTableAdded >= 2) continue;
      if (!isHttpsUrl(table.sourceUrl)) continue;
      const id = `secmat-tbl-${snapshot.ref.accession}-${table.tableId}`.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 120);
      if (seen.has(id)) continue;
      seen.add(id);
      const read = readFilingTable(snapshot, table.tableId, { rows: 60 });
      const passage = `${table.title}\nUnit: ${table.table.unit ?? "reported"}\n${read.csv}`.slice(0, 3_500);
      out.push({
        id,
        title: `${filingLabel} · ${table.title}`.slice(0, 160),
        url: table.sourceUrl,
        date: filingDate,
        locator: `${segmentName} · ${table.title}`.slice(0, 120),
        category: "sec",
        passage,
      });
      if (!isPriority) segTableAdded++;
    }

    const queries = [segmentName, `${terms[0] ?? segmentName} operating`, `${terms[0] ?? segmentName} outlook`];
    let mdAdded = 0;
    for (const q of queries) {
      if (mdAdded >= 2) break;
      const found = await searchFilingMarkdown(env, snapshot, { query: q, limit: 3 }).catch(() => ({ matches: [] }));
      for (const match of found.matches) {
        if (mdAdded >= 2) break;
        const page = await readFilingMarkdown(env, snapshot, { anchor: match.anchor, maxChars: 4_000 }).catch(() => null);
        if (!page?.text.trim()) continue;
        const block = snapshot.blocks.find(b => b.id === match.anchor);
        const url = isHttpsUrl(block?.sourceUrl) ? block!.sourceUrl : isHttpsUrl(snapshot.filing.documentUrl) ? snapshot.filing.documentUrl : null;
        if (!url) continue;
        const id = `secmat-md-${snapshot.ref.accession}-${match.anchor}`.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 120);
        if (seen.has(id)) continue;
        seen.add(id);
        out.push({
          id,
          title: `${filingLabel} · ${match.title}`.slice(0, 160),
          url,
          date: filingDate,
          locator: `${segmentName} · ${match.title}`.slice(0, 120),
          category: "sec",
          passage: page.text.slice(0, 4_000),
        });
        mdAdded++;
      }
    }
  }
  return out;
}

async function readFundamentalsMap(db: D1Database, ticker: string, periodEndLimit: string, release?: MapDerived["release"]): Promise<Record<string, number>> {
  const response = await getSecFundamentals(db, { ticker, periodCount: 12, release }).catch(() => null);
  const out: Record<string, number> = {};
  if (!response?.series?.length) return out;
  for (const series of response.series) {
    const eligible = series.points
      .filter(p => p.periodEnd <= periodEndLimit && (!release || p.periodEnd === periodEndLimit) && p.valueDecimal != null && !p.missing)
      .sort((a, b) => b.periodEnd.localeCompare(a.periodEnd));
    for (const point of eligible) {
      const value = Number(point.valueDecimal);
      if (!Number.isFinite(value)) continue;
      out[series.metricKey] = value;
      break;
    }
  }
  return out;
}

/** Builds verified in-house peer segment benchmarks directly from D1 derived flows and observations. */
async function loadPeerBenchmarks(
  db: D1Database,
  ticker: string,
  periodEndLimit: string,
  curatedPeers: readonly string[],
  directPairs: Array<{ peerTicker: string; flowNodeId: string; peerFlowNodeId: string; tier: "direct" | "partial"; sector: string }>,
): Promise<{ benchmarksBySegment: Map<string, GuidePeerBenchmark[]>; evidence: Array<GuideSource & { passage: string }> }> {
  const repo = new D1SecRepository(db);
  const allPeerTickers = [
    ...new Set([
      ...directPairs.map(p => p.peerTicker),
      ...curatedPeers,
    ]),
  ].filter(t => t && t !== ticker).slice(0, 6);

  const evidence: Array<GuideSource & { passage: string }> = [];
  const peerData = new Map<string, {
    derived: MapDerived | null;
    funds: Record<string, number>;
  }>();

  await Promise.all(allPeerTickers.map(async peerTicker => {
    const [cached, funds] = await Promise.all([
      repo.getCache<MapDerived>(`sec:map-derived:v1:${peerTicker}`).catch(() => null),
      readFundamentalsMap(db, peerTicker, periodEndLimit),
    ]);
    peerData.set(peerTicker, { derived: cached?.payload ?? null, funds });
  }));

  const seenEv = new Set<string>();
  const makePeerEntry = (
    peerTicker: string,
    segId: string | null,
    tier: "direct" | "partial" | "peer",
    sector: string,
  ): GuidePeerBenchmark[] => {
    const data = peerData.get(peerTicker);
    const quarters = data?.derived?.reports?.quarters
      ?.filter(q => q.periodEnd <= periodEndLimit)
      .slice()
      .sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
    if (!quarters?.length) return [];
    const latest = quarters.at(-1)!;
    const totalRev = amount(latest.figures.revenue, latest);
    const totalOp = amount(latest.figures.operating, latest);
    const companyOpMarginPct = totalRev && totalRev > 0 && totalOp !== null ? round1((totalOp / totalRev) * 100) : null;
    const capTotalRev = data?.funds.total_revenue ?? totalRev;
    const capex = data?.funds.capital_expenditure != null ? Math.abs(data.funds.capital_expenditure) : null;
    const companyCapexToRevPct = capTotalRev && capTotalRev > 0 && capex !== null ? round1((capex / capTotalRev) * 100) : null;
    const src = latest.sources.find(s => isHttpsUrl(s.url));
    if (!src) return [];

    const matchedSegs = segId
      ? latest.segments.filter(s => s.id === segId)
      : latest.segments.filter(s => {
          const rev = amount(s.revenue, latest);
          return rev !== null && rev > 0;
        });

    const out: GuidePeerBenchmark[] = [];
    for (const seg of matchedSegs) {
      const rev = amount(seg.revenue, latest);
      if (rev === null || rev <= 0) continue;
      const comparableHistory = quarters
        .map(q => {
          const hit = q.segments.find(row => row.id === seg.id);
          const v = amount(hit?.revenue, q);
          return hit && v !== null && q.currency === latest.currency && sameSegmentBasis(hit.revenue?.comparabilityKey, seg.revenue?.comparabilityKey)
            ? { periodEnd: q.periodEnd, amount: v }
            : null;
        })
        .filter((x): x is { periodEnd: string; amount: number } => !!x);
      const priorYear = findNeighborQuarter(comparableHistory, latest.periodEnd, 335, 395);
      const yoyGrowthPct = pctGrowth(rev, priorYear?.amount ?? null);
      const id = `peer-${peerTicker}-${seg.id}`.replace(/[^A-Za-z0-9_-]/g, "-").toLowerCase();
      const sourceId = `peer-sec-${peerTicker}-${latest.periodEnd}`.replace(/[^A-Za-z0-9_-]/g, "-");
      if (!seenEv.has(sourceId)) {
        seenEv.add(sourceId);
        evidence.push({
          id: sourceId,
          title: `${peerTicker} ${src.title}`.slice(0, 160),
          url: src.url,
          date: src.publishedAt?.slice(0, 10) ?? latest.periodEnd,
          locator: `${peerTicker} · ${latest.periodEnd} · 归档分部与合并口径`,
          category: "sec",
          passage: `${peerTicker} (${latest.periodEnd}, ${latest.currency}): 合并营收 ${totalRev ?? "未披露"}, 合并营业利润率 ${companyOpMarginPct ?? "未披露"}%; ${seg.name} 营收 ${rev}${yoyGrowthPct !== null ? ` (YoY ${yoyGrowthPct > 0 ? "+" : ""}${yoyGrowthPct}%)` : ""}`,
        });
      }
      out.push({
        id,
        ticker: peerTicker,
        segmentName: seg.name,
        periodEnd: latest.periodEnd,
        currency: latest.currency,
        revenue: rev,
        yoyGrowthPct,
        companyOpMarginPct,
        companyCapexToRevPct,
        tier,
        sector,
        sourceId,
      });
    }
    return out;
  };

  const benchmarksBySegment = new Map<string, GuidePeerBenchmark[]>();
  const flowNodeIds = new Set(directPairs.map(p => p.flowNodeId));
  for (const flowNodeId of flowNodeIds) {
    const items: GuidePeerBenchmark[] = [];
    const seenIds = new Set<string>();
    for (const pair of directPairs.filter(p => p.flowNodeId === flowNodeId)) {
      for (const b of makePeerEntry(pair.peerTicker, pair.peerFlowNodeId, pair.tier, pair.sector)) {
        if (!seenIds.has(b.id)) { seenIds.add(b.id); items.push(b); }
      }
    }
    benchmarksBySegment.set(flowNodeId, items);
  }

  const companyWidePeers: GuidePeerBenchmark[] = [];
  for (const peerTicker of curatedPeers) {
    if (peerTicker === ticker) continue;
    companyWidePeers.push(...makePeerEntry(peerTicker, null, "peer", "valuation_peer"));
  }
  benchmarksBySegment.set("*", companyWidePeers);

  return { benchmarksBySegment, evidence };
}

/** On-demand SEC filing table/markdown and transcript lookup driven by the agent's dynamic blueprint. */
export async function extractDynamicLensEvidence(
  env: AnalysisEnv,
  archive: GuideFilingArchive,
  segmentName: string,
  segmentId: string,
  existingIds: ReadonlySet<string>,
  querySpec: { filingQueries: readonly string[]; transcriptTerms: readonly string[] },
): Promise<{
  evidence: Array<GuideSource & { passage: string }>;
  notes: string[];
  stats: { tablesAdded: number; passagesAdded: number; transcriptsAdded: number };
}> {
  const out: Array<GuideSource & { passage: string }> = [];
  const notes: string[] = [];
  const seen = new Set(existingIds);
  let tablesAdded = 0;
  let passagesAdded = 0;
  let transcriptsAdded = 0;

  const queries = querySpec.filingQueries
    .map(q => q.trim())
    .filter(q => q.length >= 2)
    .slice(0, 8);

  for (const snapshot of archive.snapshots.slice(0, 2)) {
    const filingDate = snapshot.filing.filedAt.slice(0, 10);
    const filingLabel = `${snapshot.filing.form} (${snapshot.filing.reportDate || filingDate})`;

    for (const q of queries) {
      if (tablesAdded >= 3) break;
      const candidateTables = [
        ...findFilingTables(snapshot, { name: q, limit: 1 }).tables,
        ...findFilingTables(snapshot, { description: q, limit: 1 }).tables,
      ];
      for (const table of candidateTables) {
        if (tablesAdded >= 3) break;
        if (!isHttpsUrl(table.sourceUrl)) continue;
        const staticId = `secmat-tbl-${snapshot.ref.accession}-${table.tableId}`.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 120);
        const id = `secmat-dyn-tbl-${snapshot.ref.accession}-${table.tableId}`.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 120);
        if (seen.has(id) || seen.has(staticId) || out.some(e => e.id === id || e.id === staticId)) continue;
        seen.add(id);
        seen.add(staticId);
        const read = readFilingTable(snapshot, table.tableId, { rows: 60 });
        if (!read?.csv?.trim()) continue;
        const passage = `${table.title}\nUnit: ${table.table.unit ?? "reported"}\n${read.csv}`.slice(0, 3_500);
        out.push({
          id,
          title: `${filingLabel} · ${table.title}`.slice(0, 160),
          url: table.sourceUrl,
          date: filingDate,
          locator: `${segmentName} · 动态检索 (${q}) · ${table.title}`.slice(0, 120),
          category: "sec",
          passage,
        });
        tablesAdded++;
      }
    }

    for (const q of queries) {
      if (passagesAdded >= 3) break;
      const found = await searchFilingMarkdown(env, snapshot, { query: q, limit: 2 }).catch(() => ({ matches: [] }));
      for (const match of found.matches) {
        if (passagesAdded >= 3) break;
        const page = await readFilingMarkdown(env, snapshot, { anchor: match.anchor, maxChars: 3_800 }).catch(() => null);
        if (!page?.text.trim()) continue;
        const block = snapshot.blocks.find(b => b.id === match.anchor);
        const url = isHttpsUrl(block?.sourceUrl) ? block!.sourceUrl : isHttpsUrl(snapshot.filing.documentUrl) ? snapshot.filing.documentUrl : null;
        if (!url) continue;
        const staticId = `secmat-md-${snapshot.ref.accession}-${match.anchor}`.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 120);
        const id = `secmat-dyn-md-${snapshot.ref.accession}-${match.anchor}`.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 120);
        if (seen.has(id) || seen.has(staticId) || out.some(e => e.id === id || e.id === staticId)) continue;
        seen.add(id);
        seen.add(staticId);
        out.push({
          id,
          title: `${filingLabel} · ${match.title}`.slice(0, 160),
          url,
          date: filingDate,
          locator: `${segmentName} · 动态检索 (${q}) · ${match.title}`.slice(0, 120),
          category: "sec",
          passage: page.text.slice(0, 3_500),
        });
        passagesAdded++;
      }
    }
  }

  const terms = [...new Set(querySpec.transcriptTerms.map(t => t.trim().toLowerCase()).filter(t => t.length >= 2))].slice(0, 12);
  if (terms.length > 0) {
    for (const tr of archive.transcripts.slice(0, 2)) {
      if (transcriptsAdded >= 2) break;
      const snippet = excerpt(tr.content, terms, 3_500);
      if (!snippet.trim()) continue;
      const url = isHttpsUrl(tr.sourceUrl)
        ? tr.sourceUrl
        : archive.fallbackFilingUrlByAccession.get(tr.accession) ?? null;
      const trTitle = `${tr.title} (FY${tr.fiscalYear}Q${tr.fiscalQuarter})`;
      if (url) {
        const id = `tr-dyn-${tr.id}-${segmentId}`.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 120);
        if (seen.has(id) || out.some(e => e.id === id)) continue;
        seen.add(id);
        out.push({
          id,
          title: trTitle.slice(0, 160),
          url,
          date: tr.filedAt.slice(0, 10) || tr.periodEnd,
          locator: `${segmentName} · FY${tr.fiscalYear}Q${tr.fiscalQuarter} 电话会专题摘录`,
          category: "transcript",
          passage: snippet,
        });
        transcriptsAdded++;
      } else {
        notes.push(`电话会专题摘录 (${trTitle}): ${snippet.slice(0, 1_500)}`);
      }
    }
  }

  return {
    evidence: out,
    notes,
    stats: { tablesAdded, passagesAdded, transcriptsAdded },
  };
}

export type GuideFactsLoadResult =
  | { status: "ready"; facts: GuideFacts; archive: GuideFilingArchive }
  | { status: "later"; reason: string }
  | { status: "skip" };

/** Loads guide facts and explicitly distinguishes lagged quarters (retry later) from missing upstream publications. */
export async function loadGuideFactsStatus(
  env: AnalysisEnv,
  ticker: string,
  now: Date,
): Promise<GuideFactsLoadResult> {
  const loaded = await loadGuideFactsWithArchiveInternal(env, ticker, now);
  return loaded;
}

/** Loads all internal D1/R2 company facts and evidence plus reusable filing archive handles without touching EDGAR. */
export async function loadGuideFactsWithArchive(
  env: AnalysisEnv,
  ticker: string,
  now: Date,
): Promise<{ facts: GuideFacts; archive: GuideFilingArchive } | null> {
  const res = await loadGuideFactsWithArchiveInternal(env, ticker, now);
  return res.status === "ready" ? { facts: res.facts, archive: res.archive } : null;
}

async function loadGuideFactsWithArchiveInternal(
  env: AnalysisEnv,
  ticker: string,
  now: Date,
): Promise<GuideFactsLoadResult> {
  const db = env.DB;
  if (!db) return { status: "skip" };

  const [published, { tree }, { explainer }] = await Promise.all([
    readCompletePublicationForTicker(db, ticker),
    readBusinessTreeResponse(db, ticker),
    readBusinessExplainerResponse(db, ticker),
  ]);
  if (!published.flow || !tree || !explainer) return { status: "skip" };

  const flow = published.flow;
  const sinceYear = new Date(now.getTime() - 370 * DAY_MS).toISOString().slice(0, 10);

  const [derived, materials, transcripts, memoryRows, earningsContext, peersResp, valuationResp, frozenResearch, valInputRow] = await Promise.all([
    readMapDerived(db, flow).catch(() => null),
    listFilingMaterials(env, ticker).catch(() => []),
    readyTranscripts(db, ticker, sinceYear).catch(() => []),
    db.prepare(`SELECT topic_key AS topicKey, memory_type AS memoryType, statement, horizon, next_test AS nextTest, falsifier
      FROM sec_memory_items WHERE ticker = ? AND status IN ('active', 'provisional')
      ORDER BY materiality_score DESC LIMIT 12`).bind(ticker).all<{
        topicKey: string; memoryType: string; statement: string; horizon: string | null; nextTest: string | null; falsifier: string | null;
      }>().then(r => r.results).catch(() => []),
    getMergedEarningsContext(new D1SecRepository(db), ticker).catch(() => null),
    readPeersResponse(db).catch(() => null),
    readValuationResponse(db, ticker).catch(() => null),
    freezeCompanyResearch(env as unknown as PublicResearchEnv, ticker, now.toISOString()).catch(() => null),
    db.prepare("SELECT peers_json AS peersJson FROM valuation_company_inputs WHERE ticker = ?").bind(ticker).first<{ peersJson: string | null }>().catch(() => null),
  ]);

  type ReadyMaterial = Extract<MaterialState, { status: "ready" }>;
  const readyMaterials = materials
    .filter((m): m is ReadyMaterial => m.status === "ready")
    .sort((a, b) => b.filing.filedAt.localeCompare(a.filing.filedAt));
  const periodicMaterials = readyMaterials.filter(m => /^(?:10-[QK]|20-F)(?:\/A)?$/.test(m.filing.form)).slice(0, 4);
  const recentCurrent = readyMaterials.find(m => /^(?:8-K|6-K)(?:\/A)?$/.test(m.filing.form) && (now.getTime() - Date.parse(m.filing.filedAt)) <= 150 * DAY_MS);
  const pickedMaterials = [
    ...periodicMaterials,
    ...(recentCurrent ? [recentCurrent] : []),
  ].filter((item, idx, arr): item is ReadyMaterial => arr.findIndex(x => x.filing.accession === item.filing.accession) === idx);

  const snapshots = (await Promise.all(
    pickedMaterials.map(m => readMaterialSnapshot(env, m.ref).catch(() => null)),
  )).filter((s): s is MaterialSnapshot => !!s);

  const mergedQuarters = mergeQuarters(flow.quarters, derived?.reports?.quarters ?? []);
  const latestQuarter = selectGuideQuarter(mergedQuarters, tree, explainer);
  if (!latestQuarter) {
    const newestQ = mergedQuarters.at(-1)?.periodEnd;
    if (newestQ && newestQ < tree.periodEnd) {
      return { status: "later", reason: `waiting for financial quarters through ${tree.periodEnd} (latest=${newestQ})` };
    }
    return { status: "skip" };
  }

  const newestPeriodEnd = mergedQuarters.at(-1)?.periodEnd ?? latestQuarter.periodEnd;
  const fundamentals = await readFundamentalsMap(db, ticker, newestPeriodEnd, derived?.release);

  const fallbackFilingUrlByAccession = new Map<string, string>();
  for (const m of readyMaterials) {
    if (isHttpsUrl(m.filing.documentUrl)) fallbackFilingUrlByAccession.set(m.filing.accession, m.filing.documentUrl);
  }
  for (const q of mergedQuarters) {
    for (const s of q.sources) {
      if (isHttpsUrl(s.url)) fallbackFilingUrlByAccession.set(s.id, s.url);
    }
  }

  const companyContextNotes: string[] = [];
  if (earningsContext?.filings?.length) {
    for (const entry of earningsContext.filings.filter(f => f.isEarningsReport).slice(0, 2)) {
      const headline = entry.reportBundle?.headline ?? entry.filing.summary?.headline;
      const highlights = entry.reportBundle?.highlights?.slice(0, 3).map(h => h.text).join("；");
      if (headline || highlights) {
        companyContextNotes.push(`已发布财报研读 (${entry.reportBundle?.periodEnd || entry.filing.reportDate || entry.filing.filingDate}): ${[headline, highlights].filter(Boolean).join(" — ")}`);
      }
    }
  }
  if (valuationResp?.report?.reportStatus === "ready") {
    const valReport = valuationResp.report;
    const dimNotes = valReport.dimensions
      .filter(d => ["businessQuality", "growthExecution", "mispricingCatalysts"].includes(d.key) && d.rationale)
      .map(d => `${d.key}(${d.score ?? "-"}/10): ${d.rationale.slice(0, 280)}`);
    if (valReport.sections.thesis) companyContextNotes.push(`估值研究核心论点: ${valReport.sections.thesis.slice(0, 350)}`);
    if (valReport.sections.expectationsGap) companyContextNotes.push(`市场预期差: ${valReport.sections.expectationsGap.slice(0, 300)}`);
    companyContextNotes.push(...dimNotes);
  }

  const macroIndustryContext: GuideFacts["macroIndustryContext"] = (frozenResearch?.reports ?? []).slice(0, 4).map(item => ({
    title: `${item.report.type === "macro" ? "宏观" : "行业"}: ${item.report.title}`,
    summary: item.report.summary,
    claims: item.report.claims
      .filter(c => item.report.claimStates[c.id] === "valid")
      .slice(0, 4)
      .map(c => c.statement),
  }));

  const companyTranscriptExcerpt = transcripts[0]
    ? `[FY${transcripts[0].fiscalYear}Q${transcripts[0].fiscalQuarter} 业绩电话会 · ${transcripts[0].periodEnd}]\n` +
      excerpt(transcripts[0].content, ["outlook", "guidance", "expect", "margin", "growth", "demand", "pricing", "competition", "customer", "capital"], 4_500)
    : null;

  const curatedPeers: string[] = (() => {
    try {
      const parsed = valInputRow?.peersJson ? JSON.parse(valInputRow.peersJson) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch { return []; }
  })();

  const peerUnits = peersResp?.peers?.units ?? [];
  const peerPairs = peersResp?.peers?.pairs ?? [];
  const directPairs: Array<{ peerTicker: string; flowNodeId: string; peerFlowNodeId: string; tier: "direct" | "partial"; sector: string }> = [];
  for (const segment of latestQuarter.segments) {
    const ownUnit = peerUnits.find(u => u.ticker === ticker && u.flowNodeId === segment.id);
    if (!ownUnit) continue;
    for (const pair of peerPairs) {
      if (pair.tier !== "direct" && pair.tier !== "partial") continue;
      const otherKey = pair.left === ownUnit.unitKey ? pair.right : pair.right === ownUnit.unitKey ? pair.left : null;
      if (!otherKey) continue;
      const other = peerUnits.find(u => u.unitKey === otherKey);
      if (!other || other.ticker === ticker) continue;
      directPairs.push({ peerTicker: other.ticker, flowNodeId: segment.id, peerFlowNodeId: other.flowNodeId, tier: pair.tier, sector: pair.sector });
    }
  }

  const { benchmarksBySegment, evidence: peerEvidence } = await loadPeerBenchmarks(
    db,
    ticker,
    newestPeriodEnd,
    curatedPeers,
    directPairs,
  );

  const bySegment: Record<string, SegmentSupplemental> = {};

  for (const segment of latestQuarter.segments) {
    const branch = tree.branches.find(b => b.flowNodeId === segment.id) ?? null;
    const { byPeriod: segOpHistory, passageIds: opPassageIds } = extractSegmentOperatingFacts(snapshots, segment.id, latestQuarter.currency);
    const matEvidence = await readSegmentMaterialEvidence(env, snapshots, segment.name, branch, opPassageIds);
    const segTerms = segmentTerms(segment.name, branch);
    const trEvidence: Array<GuideSource & { passage: string }> = [];
    const segNotes: string[] = [];

    for (const tr of transcripts.slice(0, 2)) {
      const snippet = excerpt(tr.content, [...segTerms, "outlook", "guidance", "growth", "margin", "demand", "pricing", "competition"], 4_000);
      if (!snippet.trim()) continue;
      const url = isHttpsUrl(tr.sourceUrl)
        ? tr.sourceUrl
        : fallbackFilingUrlByAccession.get(tr.accession) ?? null;
      const trTitle = `${tr.title} (FY${tr.fiscalYear}Q${tr.fiscalQuarter})`;
      if (url) {
        trEvidence.push({
          id: `tr-${tr.id}-${segment.id}`.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 120),
          title: trTitle.slice(0, 160),
          url,
          date: tr.filedAt.slice(0, 10) || tr.periodEnd,
          locator: `${segment.name} · FY${tr.fiscalYear}Q${tr.fiscalQuarter} 电话会`,
          category: "transcript",
          passage: snippet,
        });
      } else {
        segNotes.push(`电话会原文摘录 (${trTitle}): ${snippet.slice(0, 1_500)}`);
      }
    }

    const ownUnit = peerUnits.find(u => u.ticker === ticker && u.flowNodeId === segment.id);
    const segPeers: BusinessFacts["peers"] = [];
    if (ownUnit) {
      for (const pair of peerPairs) {
        if (pair.tier !== "direct" && pair.tier !== "partial") continue;
        const otherKey = pair.left === ownUnit.unitKey ? pair.right : pair.right === ownUnit.unitKey ? pair.left : null;
        if (!otherKey) continue;
        const other = peerUnits.find(u => u.unitKey === otherKey);
        if (!other || other.ticker === ticker) continue;
        segPeers.push({
          ticker: other.ticker,
          unitName: other.name,
          tier: pair.tier,
          sector: pair.sector,
          revenue: numStr(other.revenue),
        });
      }
    }

    const directBench = benchmarksBySegment.get(segment.id) ?? [];
    const wideBench = benchmarksBySegment.get("*") ?? [];
    const combinedBench = [...directBench];
    for (const item of wideBench) {
      if (!combinedBench.some(x => x.id === item.id)) combinedBench.push(item);
    }
    const benchSlice = combinedBench.slice(0, 16);
    const benchSourceIds = new Set(benchSlice.map(b => b.sourceId));
    const relevantPeerEvidence = peerEvidence.filter(e => benchSourceIds.has(e.id));

    bySegment[segment.id] = {
      evidence: [...matEvidence, ...trEvidence, ...relevantPeerEvidence],
      peers: segPeers.slice(0, 6),
      peerBenchmarks: benchSlice,
      segmentOpHistory: segOpHistory,
      contextNotes: segNotes,
    };
  }

  const facts = collectGuideFacts(flow, tree, explainer, {
    derivedFlow: derived?.reports ?? null,
    capital: derived?.capital ?? null,
    fundamentals,
    companyTranscriptExcerpt,
    memoryItems: memoryRows,
    macroIndustryContext,
    companyContextNotes,
    bySegment,
  });
  if (!facts) return { status: "skip" };
  return {
    status: "ready",
    facts,
    archive: {
      ticker,
      snapshots,
      transcripts,
      fallbackFilingUrlByAccession,
    },
  };
}

/** Loads all internal D1/R2 company facts and evidence for business-guide generation without touching EDGAR. */
export async function loadGuideFacts(env: AnalysisEnv, ticker: string, now: Date): Promise<GuideFacts | null> {
  return (await loadGuideFactsWithArchive(env, ticker, now))?.facts ?? null;
}
