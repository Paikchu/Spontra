import type { AnalysisEnv } from "../../../operations.ts";
import type { PublicBusinessFlow, FlowAmount, BusinessFlowQuarter } from "../../financials/business-flow-contract.ts";
import { readCompletePublicationForTicker } from "../../financials/data/publication.ts";
import { readMapDerived } from "../../financials/data/derived.ts";
import type { PublicCapitalStructure } from "../../financials/capital-structure-contract.ts";
import { listFilingMaterials, readMaterialSnapshot } from "../../filing-material";
import { findFilingTables, readFilingMarkdown, readFilingTable, searchFilingMarkdown } from "../../filing-material/read.ts";
import type { MaterialSnapshot, MaterialState } from "../../filing-material/contract.ts";
import { D1SecRepository } from "../../filing-analysis/sec/d1.ts";
import { getMergedEarningsContext } from "../../filing-analysis/sec/public-api.ts";
import { readyTranscripts } from "../../filing-analysis/transcripts/library.ts";
import { freezeCompanyResearch } from "../../public-research/context.ts";
import type { PublicResearchEnv } from "../../public-research/store.ts";
import { readValuationResponse } from "../../valuation/store.ts";
import { readBusinessTreeResponse } from "../tree/workflow.ts";
import { readBusinessExplainerResponse } from "../explainer/workflow.ts";
import type { BusinessTree, TreeBranch } from "../tree-contract.ts";
import type { BusinessExplainer, BusinessExplanation } from "../explainer-contract.ts";
import { excerpt } from "../explainer/agent.ts";
import { readPeersResponse } from "../peers/read.ts";
import type { GuideBusiness, GuideSource, RevenuePoint } from "./render.ts";

export type CompanyFinancialSummary = {
  periodEnd: string;
  currency: string;
  totalRevenue: number | null;
  revenueYoyPct: number | null;
  grossMarginPct: number | null;
  grossMarginYoyPts: number | null;
  operatingMarginPct: number | null;
  operatingMarginYoyPts: number | null;
  cfo: number | null;
  capex: number | null;
  fcf: number | null;
  rpoTotal: number | null;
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
  companyFinancials: CompanyFinancialSummary;
  companyTranscriptExcerpt: string | null;
  memoryItems: Array<{ topicKey: string; memoryType: string; statement: string; horizon: string | null; nextTest: string | null; falsifier: string | null }>;
  macroIndustryContext: Array<{ title: string; summary: string; claims: string[] }>;
  businesses: BusinessFacts[];
};

export type SegmentSupplemental = {
  evidence: Array<GuideSource & { passage: string }>;
  peers: BusinessFacts["peers"];
  contextNotes: string[];
};

export type GuideSupplemental = {
  derivedFlow?: PublicBusinessFlow | null;
  capital?: PublicCapitalStructure | null;
  companyTranscriptExcerpt?: string | null;
  memoryItems?: GuideFacts["memoryItems"];
  macroIndustryContext?: GuideFacts["macroIndustryContext"];
  companyContextNotes?: string[];
  bySegment?: Record<string, SegmentSupplemental>;
};

const DAY_MS = 86_400_000;
const STOP_WORDS = new Set(["and", "the", "for", "with", "other", "all", "segment", "segments", "business", "group", "services", "products", "solutions", "inc", "corp"]);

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

function buildCompanyFinancials(quarters: readonly BusinessFlowQuarter[], capital: PublicCapitalStructure | null | undefined): CompanyFinancialSummary {
  const latest = quarters.at(-1)!;
  const totalRevenue = amount(latest.figures.revenue, latest);
  const gross = amount(latest.figures.gross, latest);
  const operating = amount(latest.figures.operating, latest);
  const yoyQuarter = findNeighborQuarter(quarters, latest.periodEnd, 335, 395);
  const yoyRevenue = yoyQuarter && yoyQuarter.currency === latest.currency ? amount(yoyQuarter.figures.revenue, yoyQuarter) : null;
  const yoyGross = yoyQuarter && yoyQuarter.currency === latest.currency ? amount(yoyQuarter.figures.gross, yoyQuarter) : null;
  const yoyOperating = yoyQuarter && yoyQuarter.currency === latest.currency ? amount(yoyQuarter.figures.operating, yoyQuarter) : null;

  const grossMarginPct = totalRevenue && gross !== null ? round1((gross / totalRevenue) * 100) : null;
  const priorGrossMargin = yoyRevenue && yoyGross !== null ? round1((yoyGross / yoyRevenue) * 100) : null;
  const operatingMarginPct = totalRevenue && operating !== null ? round1((operating / totalRevenue) * 100) : null;
  const priorOpMargin = yoyRevenue && yoyOperating !== null ? round1((yoyOperating / yoyRevenue) * 100) : null;

  const capQuarter = capital?.quarters
    ?.slice()
    .sort((a, b) => b.periodEnd.localeCompare(a.periodEnd))
    .find(q => q.periodEnd <= latest.periodEnd) ?? null;
  const cfo = numStr(capQuarter?.cashFlow?.operating?.total);
  const capexLines = capQuarter?.cashFlow?.investing?.lines?.filter(l => l.group === "capex") ?? [];
  const capexValues = capexLines.map(l => numStr(l.value)).filter((v): v is number => v !== null);
  const capex = capexValues.length ? capexValues.reduce((sum, v) => sum + Math.abs(v), 0) : null;
  const fcf = cfo !== null && capex !== null ? cfo - capex : null;
  const rpoTotal = numStr(capQuarter?.rpo?.total);

  return {
    periodEnd: latest.periodEnd,
    currency: latest.currency,
    totalRevenue,
    revenueYoyPct: pctGrowth(totalRevenue, yoyRevenue),
    grossMarginPct,
    grossMarginYoyPts: grossMarginPct !== null && priorGrossMargin !== null ? round1(grossMarginPct - priorGrossMargin) : null,
    operatingMarginPct,
    operatingMarginYoyPts: operatingMarginPct !== null && priorOpMargin !== null ? round1(operatingMarginPct - priorOpMargin) : null,
    cfo,
    capex,
    fcf,
    rpoTotal,
  };
}

function segmentTerms(name: string, branch: TreeBranch | null): string[] {
  const words = `${name} ${branch?.children.slice(0, 4).map(c => c.name).join(" ") ?? ""}`
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/)
    .filter(w => w.length >= 3 && !STOP_WORDS.has(w));
  return [...new Set([name.toLowerCase(), ...words])].slice(0, 8);
}

export function collectGuideFacts(
  flow: PublicBusinessFlow,
  tree: BusinessTree,
  explainer: BusinessExplainer,
  supplemental?: GuideSupplemental,
): GuideFacts | null {
  const quarters = mergeQuarters(flow.quarters, supplemental?.derivedFlow?.quarters ?? []);
  const quarter = quarters.at(-1);
  if (!quarter || tree.periodEnd !== quarter.periodEnd || !quarter.segments.length) return null;

  const totalRevenue = amount(quarter.figures.revenue, quarter);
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
            category: s.kind === "sec" ? "sec" : "product",
            passage: [...text].join("\n"),
          });
        }
      }
    }

    const rawHistory: Array<{ periodEnd: string; amount: number; sourceIds: string[] }> = [];
    for (const q of quarters) {
      const s = q.segments.find(row => row.id === segment.id);
      const value = amount(s?.revenue, q);
      if (!s || value === null || q.currency !== quarter.currency || s.revenue?.comparabilityKey !== segment.revenue?.comparabilityKey) continue;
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
      return { ...point, yoyPct: pctGrowth(point.amount, priorYear?.amount ?? null) };
    });

    const segRev = amount(segment.revenue, quarter);
    const revenueSharePct = totalRevenue && totalRevenue > 0 && segRev !== null && segRev >= 0
      ? round1((segRev / totalRevenue) * 100)
      : null;
    const latestPoint = rawHistory.at(-1) ?? null;
    const priorQuarter = latestPoint ? findNeighborQuarter(rawHistory, latestPoint.periodEnd, 70, 115) : null;
    const yoyGrowthPct = history.at(-1)?.yoyPct ?? null;
    const qoqGrowthPct = pctGrowth(latestPoint?.amount ?? null, priorQuarter?.amount ?? null);

    const extra = supplemental?.bySegment?.[segment.id];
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
      history,
      tree: branch,
      explainer: explanation,
      evidence,
      peers: extra?.peers ?? [],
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
    companyFinancials: buildCompanyFinancials(quarters, supplemental?.capital),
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
): Promise<Array<GuideSource & { passage: string }>> {
  const terms = segmentTerms(segmentName, branch);
  const out: Array<GuideSource & { passage: string }> = [];
  const seen = new Set<string>();

  for (const snapshot of snapshots.slice(0, 2)) {
    const filingDate = snapshot.filing.filedAt.slice(0, 10);
    const filingLabel = `${snapshot.filing.form} (${snapshot.filing.reportDate || filingDate})`;

    const tables = [
      ...findFilingTables(snapshot, { name: segmentName, limit: 2 }).tables,
      ...findFilingTables(snapshot, { description: `${segmentName} operating`, limit: 2 }).tables,
      ...findFilingTables(snapshot, { name: "segment", limit: 2 }).tables,
    ];
    let tableAdded = 0;
    for (const table of tables) {
      if (tableAdded >= 2) break;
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
      tableAdded++;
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

/** Loads all internal D1/R2 company facts and evidence for business-guide generation without touching EDGAR. */
export async function loadGuideFacts(env: AnalysisEnv, ticker: string, now: Date): Promise<GuideFacts | null> {
  const db = env.DB;
  if (!db) return null;

  const [published, { tree }, { explainer }] = await Promise.all([
    readCompletePublicationForTicker(db, ticker),
    readBusinessTreeResponse(db, ticker),
    readBusinessExplainerResponse(db, ticker),
  ]);
  if (!published.flow || !tree || !explainer) return null;

  const flow = published.flow;
  const sinceYear = new Date(now.getTime() - 370 * DAY_MS).toISOString().slice(0, 10);

  const [derived, materials, transcripts, memoryRows, earningsContext, peersResp, valuationResp, frozenResearch] = await Promise.all([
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
  ]);

  type ReadyMaterial = Extract<MaterialState, { status: "ready" }>;
  const readyMaterials = materials
    .filter((m): m is ReadyMaterial => m.status === "ready")
    .sort((a, b) => b.filing.filedAt.localeCompare(a.filing.filedAt));
  const pickedMaterials = [
    readyMaterials.find(m => /^(?:10-[QK]|20-F)(?:\/A)?$/.test(m.filing.form)),
    readyMaterials.find(m => /^(?:10-K|20-F)(?:\/A)?$/.test(m.filing.form)),
    readyMaterials.find(m => /^(?:8-K|6-K)(?:\/A)?$/.test(m.filing.form) && (now.getTime() - Date.parse(m.filing.filedAt)) <= 150 * DAY_MS),
  ].filter((item, idx, arr): item is ReadyMaterial => !!item && arr.findIndex(x => x?.filing.accession === item.filing.accession) === idx);

  const snapshots = (await Promise.all(
    pickedMaterials.map(m => readMaterialSnapshot(env, m.ref).catch(() => null)),
  )).filter((s): s is MaterialSnapshot => !!s);

  const mergedQuarters = mergeQuarters(flow.quarters, derived?.reports?.quarters ?? []);
  const latestQuarter = mergedQuarters.at(-1);
  if (!latestQuarter) return null;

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
        companyContextNotes.push(`已发布财报研读 (${entry.filing.reportDate || entry.filing.filingDate}): ${[headline, highlights].filter(Boolean).join(" — ")}`);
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
      excerpt(transcripts[0].content, ["outlook", "guidance", "expect", "capex", "margin", "growth", "demand", "ai", "backlog", "guidance"], 4_500)
    : null;

  const bySegment: Record<string, SegmentSupplemental> = {};
  const peerUnits = peersResp?.peers?.units ?? [];
  const peerPairs = peersResp?.peers?.pairs ?? [];

  for (const segment of latestQuarter.segments) {
    const branch = tree.branches.find(b => b.flowNodeId === segment.id) ?? null;
    const matEvidence = await readSegmentMaterialEvidence(env, snapshots, segment.name, branch);
    const segTerms = segmentTerms(segment.name, branch);
    const trEvidence: Array<GuideSource & { passage: string }> = [];
    const segNotes: string[] = [];

    for (const tr of transcripts.slice(0, 2)) {
      const snippet = excerpt(tr.content, [...segTerms, "outlook", "guidance", "growth", "margin", "capex", "demand"], 4_000);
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

    bySegment[segment.id] = {
      evidence: [...matEvidence, ...trEvidence],
      peers: segPeers.slice(0, 6),
      contextNotes: segNotes,
    };
  }

  return collectGuideFacts(flow, tree, explainer, {
    derivedFlow: derived?.reports ?? null,
    capital: derived?.capital ?? null,
    companyTranscriptExcerpt,
    memoryItems: memoryRows,
    macroIndustryContext,
    companyContextNotes,
    bySegment,
  });
}
