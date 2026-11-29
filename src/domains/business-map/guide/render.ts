import { z } from "zod";
import { sha256 } from "../../../lib/sha256.ts";
import type { BusinessMapCandidate, BusinessMapDirectory, BusinessMapDocument } from "../publication/contract.ts";

const text = z.string().trim().min(1);
const statement = z.object({ text, sourceIds: z.array(text).min(1) });
const section = z.object({
  anchor: z.string().regex(/^[a-z][a-z0-9-]*$/), title: text,
  kind: z.enum(["explanation", "payment", "steps", "comparison", "revenue"]),
  lead: statement, items: z.array(statement.extend({ label: text })),
});
export const guideDraft = z.object({ summary: statement, sections: z.array(section).min(1) });
export type GuideDraft = z.infer<typeof guideDraft>;
export type GuideSource = BusinessMapDocument["sources"][number];
export type RevenuePoint = { periodEnd: string; amount: number; sourceIds?: string[] };
export type GuideBusiness = { businessId: string; title: string; revenue: number | null; history: RevenuePoint[] };
export type DrawnBusiness = { entry: BusinessMapDirectory["businesses"][number]; document: BusinessMapDocument };

const escape = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export const guideCSS = `
.business-guide{font:inherit;color:inherit;line-height:1.6;overflow-wrap:anywhere}
.business-guide>h1{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden;white-space:nowrap}.business-guide>p:first-of-type{padding-top:8px}.business-guide h1{font-size:1.45em;line-height:1.25;margin:.65em 0}.business-guide h2{font-size:1.12em;margin:0 0 .45em;line-height:1.35}
.business-guide p{margin:.4em 0}.business-guide section,.business-guide footer{border-top:1px solid color-mix(in srgb,currentColor 17%,transparent);margin:1.3em 0 0;padding:1em 0 0;scroll-margin-top:.6em}
.business-guide a{color:inherit;text-decoration:underline;text-underline-offset:.14em}.business-guide sup{font-size:.72em;margin-inline-start:.25em}.business-guide .route{font-weight:650}.business-guide .item{margin-top:.8em}
.business-guide details{margin:.4em 0;padding:.55em .7em;border-radius:.5em;background:color-mix(in srgb,currentColor 6%,transparent)}.business-guide summary{cursor:pointer;font-weight:600}
.business-guide .options{display:flex;flex-wrap:wrap;align-items:flex-start;gap:.4em;margin-top:.8em}
.business-guide .options input{position:absolute;width:1px;height:1px;opacity:0}.business-guide .options label{border:1px solid color-mix(in srgb,currentColor 25%,transparent);border-radius:1em;padding:.3em .8em;cursor:pointer}
.business-guide .options input:checked+label{background:#346b59;color:white}.business-guide .options input:focus-visible+label{outline:2px solid currentColor}
.business-guide .options article{display:none;order:2;width:100%;padding:.45em 0}.business-guide .options input:checked+label+article{display:block}
.business-guide .series{margin-top:.8em}.business-guide .series div{display:flex;justify-content:space-between;font-variant-numeric:tabular-nums}.business-guide meter{width:100%;height:.7em;display:block;margin:.12em 0 .7em;accent-color:#346b59}
.business-guide footer{font-size:.82em}.business-guide footer li{margin-bottom:.7em}.business-guide footer small{display:block;color:inherit;opacity:.8}`.trim();

export async function renderBusiness(ticker: string, currency: string, facts: GuideBusiness, draft: GuideDraft, evidence: GuideSource[]): Promise<DrawnBusiness> {
  const used = new Map<string, GuideSource>();
  const cited = (claim: z.infer<typeof statement>) => escape(claim.text) + claim.sourceIds.map(id => {
    const source = evidence.find(s => s.id === id);
    if (!source) throw new Error("Unknown evidence: " + id);
    const {title,url,date,locator}=source;
    used.set(id, {id,title,url,date,locator});
    return `<sup><a aria-label="${escape(source.title)}" href="${escape(source.url)}">[${[...used.keys()].indexOf(id)+1}]</a></sup>`;
  }).join("");
  const intro = cited(draft.summary);
  const anchors = new Set<string>();
  const sections = draft.sections.map(s => {
    if (anchors.has(s.anchor)) throw new Error("Duplicate guide anchor: " + s.anchor);
    anchors.add(s.anchor);
    if (s.kind === "comparison" && s.items.length < 2) throw new Error("Comparison needs two alternatives");
    if (["steps", "payment"].includes(s.kind) && !s.items.length) throw new Error("Missing guide items");
    if (s.kind === "revenue" && (!facts.history.length || facts.history.some(p=>p.amount<0))) throw new Error("No comparable revenue series");
    const lead = cited(s.lead);
    const items = s.items.map((item,i) => {
      const label = escape(item.label), content = cited(item);
      if(s.kind === "comparison"){
        const id = `option-${s.anchor}-${i}`;
        return `<input id="${id}" name="compare-${s.anchor}" type="radio"${i===0?" checked":""}/><label for="${id}">${label}</label><article>${content}</article>`;
      }
      if(s.kind === "steps") return `<div class="item"><strong>${i+1}. ${label}</strong><p>${content}</p></div>`;
      return `<div class="item"><strong class="route">${label}</strong><p>${content}</p></div>`;
    }).join("");
    const max = Math.max(1,...facts.history.map(p=>p.amount));
    const bars = s.kind === "revenue" ? `<div class="series">${facts.history.map(p=>`<div><span>${escape(p.periodEnd)}${p.sourceIds ? cited({text:"",sourceIds:p.sourceIds}):""}</span><span>${new Intl.NumberFormat("zh-CN",{maximumFractionDigits:2}).format(p.amount/1e8)} 亿 ${escape(currency)}</span></div><meter min="0" max="${max}" value="${p.amount}" aria-label="${escape(p.periodEnd)}"></meter>`).join("")}</div>` : "";
    return `<section id="${s.anchor}"><h2>${escape(s.title)}</h2><p>${lead}</p><div class="${s.kind==="comparison"?"options":"items"}">${items}</div>${bars}</section>`;
  }).join("");
  const sources = [...used.values()];
  const footer = sources.map(s=>`<li><a href="${escape(s.url)}">${escape(s.title)}</a><small>${escape(s.date)} · ${escape(s.locator)}</small></li>`).join("");
  const html = `<article lang="zh-CN" class="business-guide"><h1>${escape(facts.title)}</h1><p>${intro}</p>${sections}<footer><h2>来源</h2><ol>${footer}</ol></footer></article>`;
  const documentId = await sha256(JSON.stringify([ticker,html,guideCSS,sources]));
  return {
    entry:{businessId:facts.businessId,title:facts.title,summary:draft.summary.text,revenue:facts.revenue,documentId,bookmarks:draft.sections.length>1?draft.sections.map(s=>({anchor:s.anchor,title:s.title})):[]},
    document:{schemaVersion:"business-map-document.v1",ticker,documentId,html,css:guideCSS,sources},
  };
}

export async function assembleGuide(ticker:string, periodEnd:string, currency:string,totalRevenue:number|null, overview:string, drawn:DrawnBusiness[]):Promise<BusinessMapCandidate>{
  const businesses=drawn.map(d=>d.entry).sort((a,b)=>(b.revenue??-Infinity)-(a.revenue??-Infinity));
  const body={ticker,periodEnd,overview,currency,totalRevenue,defaultBusinessId:businesses[0]!.businessId,businesses};
  return {directory:{schemaVersion:"business-map-directory.v1",publicationVersion:await sha256(JSON.stringify(body)),...body},documents:drawn.map(d=>d.document)};
}
