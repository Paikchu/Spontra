import type { PublicBusinessFlow, FlowAmount, BusinessFlowQuarter } from "../../financials/business-flow-contract.ts";
import type { BusinessTree, TreeBranch } from "../tree-contract.ts";
import type { BusinessExplainer, BusinessExplanation } from "../explainer-contract.ts";
import type { GuideBusiness, GuideSource } from "./render.ts";

export type BusinessFacts = GuideBusiness & {
  tree: TreeBranch | null;
  explainer: BusinessExplanation | null;
  evidence: Array<GuideSource & { passage: string }>;
};
export type GuideFacts = { ticker: string; company: string; periodEnd: string; currency: string; totalRevenue: number | null; businesses: BusinessFacts[] };

function amount(value: FlowAmount | undefined | null, quarter: BusinessFlowQuarter) {
  return value?.value == null ? null : Number(value.value) * quarter.scale;
}

export function collectGuideFacts(flow: PublicBusinessFlow, tree: BusinessTree, explainer: BusinessExplainer): GuideFacts | null {
  const quarters = [...flow.quarters].sort((a,b)=>a.periodEnd.localeCompare(b.periodEnd));
  const quarter = quarters.at(-1);
  if (!quarter || tree.periodEnd !== quarter.periodEnd || !quarter.segments.length) return null;
  const businesses = quarter.segments.map(segment => {
    const branch = tree.branches.find(b => b.flowNodeId === segment.id) ?? null;
    const explanation = explainer.businesses.find(b => b.nodeId === segment.id) ?? null;
    const evidence: BusinessFacts["evidence"] = [];
    for (const [prefix, item, sources] of [["tree",branch,tree.sources],["explainer",explanation,explainer.sources]] as const) {
      // Resolve claim ids within the publication that issued them (both use "s1", "s2", ...).
      const passages = new Map<string, Set<string>>();
      const visit = (node: unknown) => {
        if (Array.isArray(node)) { node.forEach(visit); return; }
        if (!node || typeof node !== "object") return;
        const fields = node as Record<string,unknown>;
        if (typeof fields.text === "string" && Array.isArray(fields.sourceIds)) {
          for (const id of fields.sourceIds) {
            const lines = passages.get(id) ?? new Set<string>();
            lines.add(fields.text); passages.set(id,lines);
          }
        }
        Object.values(fields).forEach(visit);
      };
      visit(item);
      for (const s of sources) {
        const text = passages.get(s.id);
        if(text) evidence.push({id:prefix+"-"+s.id,title:s.title,url:s.url,date:s.publishedAt?.slice(0,10) ?? "原文未标注日期",locator:`${segment.name} · ${prefix} · ${s.id}`,passage:[...text].join("\n")});
      }
    }
    const history: GuideBusiness["history"] = [];
    for (const q of quarters) {
      const s = q.segments.find(row => row.id === segment.id);
      const value = amount(s?.revenue,q);
      if (!s || value === null || q.currency !== quarter.currency || s.revenue?.comparabilityKey !== segment.revenue?.comparabilityKey) continue;
      const sourceIds:string[]=[];
      for(const source of q.sources.filter(source => s.revenue?.sourceIds.includes(source.id))) {
        const locator=s.revenue?.lineage?.[0]?.contextId ?? s.disclosure;
        const id="figure-"+source.id+"-"+q.periodEnd;
        sourceIds.push(id);
        evidence.push({id,title:source.title,url:source.url,date:source.publishedAt?.slice(0,10)??q.periodEnd,locator:`${q.periodEnd} · ${s.name} · ${locator}`,passage:`${q.periodEnd} · ${s.name}: ${value} ${q.currency}`});
      }
      if(sourceIds.length)history.push({periodEnd:q.periodEnd,amount:value,sourceIds});
    }
    return {businessId:segment.id.replace(/[^A-Za-z0-9_-]/g,"-").toLowerCase(),title:segment.name,revenue:amount(segment.revenue,quarter),history,tree:branch,explainer:explanation,evidence};
  });
  if(businesses.some(b=>!b.tree && !b.explainer)) return null;
  return {ticker:flow.ticker,company:tree.companyName,periodEnd:quarter.periodEnd,currency:quarter.currency,totalRevenue:amount(quarter.figures.revenue,quarter),businesses};
}
