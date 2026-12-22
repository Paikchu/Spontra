import { sha256 } from "../../../../lib/sha256.ts";
import { businessMapCandidate, type BusinessMapCandidate } from "../publication/contract.ts";
import type { GuideFacts, Source } from "./facts.ts";
import { chapters, type GuideDraft } from "./report.ts";

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const paragraphs = (text: string) => text.split(/\n+/).filter(s => s.trim()).map(p => "<p>" + escape(p) + "</p>").join("");

const css = `
.business-guide{--ink:var(--guide-ink,#17241f);--quiet:var(--guide-secondary,#54645f);--rule:var(--guide-rule,#d7dfda);--accent:var(--guide-accent,#076554);color:var(--ink);max-width:42rem;margin:0 auto;overflow-wrap:anywhere;line-height:1.78}
@media(prefers-color-scheme:dark){.business-guide{--ink:var(--guide-ink,#f2f5f3);--quiet:var(--guide-secondary,#b0bfba);--rule:var(--guide-rule,#38423d);--accent:var(--guide-accent,#83dfc5)}}
.business-guide h1,.business-guide h2{line-height:1.44;text-wrap:pretty;margin:.35em 0 .6em;letter-spacing:-.02em}
.business-guide h1{font-size:1.53em}.business-guide h2{font-size:1.16em}.business-guide p{margin:.7em 0}
.business-guide small,.business-guide footer{color:var(--quiet);font-size:.81em;line-height:1.55}
.business-guide section,.business-guide footer{border-top:1px solid var(--rule);padding-top:1.2em;margin-top:1.6em}
.business-guide .score{display:flex;flex-wrap:wrap;gap:.1em 1em;align-items:baseline;border-block:1px solid var(--rule);padding:.6em 0;margin:1.2em 0}
.business-guide .score strong{font-size:1.55em;color:var(--accent);font-variant-numeric:tabular-nums}
.business-guide .check{border-left:.16em solid var(--accent);padding-left:1em;margin:1em 0}
.business-guide .check strong{display:block;font-size:1em;margin-top:.25em}
.business-guide a{color:var(--accent);text-decoration:underline;text-underline-offset:.2em}
.business-guide .refs{font-size:.8em;margin:.2em 0;color:var(--quiet)}
.business-guide .refs a{display:inline-block;padding:.3em .48em;text-decoration:none}
.business-guide ul,.business-guide ol{padding-left:1.35em}.business-guide li{margin:.6em 0}
.business-guide h3{font-size:1em;line-height:1.5;margin:1.2em 0 .25em}.business-guide summary{cursor:pointer;font-weight:600;font-size:1.08em}
`;

export async function renderGuide(facts: GuideFacts, draft: GuideDraft): Promise<BusinessMapCandidate> {
  const { ticker, periodEnd, asOf, currency } = facts;
  const diagnostic = facts.checks.find(c => c.id === draft.diagnostic.id)!;
  const available = new Map<string, Source>();
  for (const { id, title, url, date, category, locator } of [...facts.evidence, ...diagnostic.sources]) {
    available.set(id, { id, title, url, date, category, locator });
  }
  const sources: Source[] = [];
  const link = (id: string) => {
    const source = available.get(id)!;
    let index = sources.findIndex(s => s.url === source.url);
    if (index < 0) {
      index = sources.push({ ...source }) - 1;
    } else {
      const existing = sources[index]!;
      if (!existing.locator.includes(source.locator)) existing.locator += " / " + source.locator;
    }
    return `<a href="${escape(source.url)}" aria-label="${escape(source.title)}">[${index + 1}]</a>`;
  };
  const studySections = [
    ...(draft.introduction ? [{ anchor: "introduction", label: "一分钟认识公司", part: draft.introduction }] : []),
    ...(draft.products ?? []).map((p, i) => ({ anchor: "product-" + (i + 1), label: "产品与业务", part: {
      headline: p.name, body: "", refs: p.refs,
    }, product: p })),
    ...(draft.valueChain ? [{ anchor: "value-chain", label: "客户与供应链", part: draft.valueChain }] : []),
    ...(draft.strategy ? [{ anchor: "strategy", label: "重点发展方向", part: draft.strategy }] : []),
  ];
  const productContent = studySections.map(item => {
    const product = "product" in item ? item.product : undefined;
    const fields = product ? [["解决什么问题", product.purpose], ["谁使用、谁付钱", product.customers],
      ["它怎样工作", product.mechanism], ["怎样赚钱", product.monetization], ["客户有哪些替代方案", product.alternatives],
      ["优势与护城河", product.advantage], ["未来竞争力", product.outlook], ["证据与未知项", product.uncertainty]] : [];
    return `<section id="${item.anchor}"><small>${item.label}</small><h2>${escape(item.part.headline)}</h2>${product
      ? fields.map(([label, body]) => `<h3>${label}</h3>${paragraphs(body!)}`).join("")
      : paragraphs(item.part.body)}<div class="refs">依据 ${[...new Set(item.part.refs.map(link))].join("")}</div></section>`;
  }).join("");
  const visibleChapters = draft.studyVersion ? chapters.filter(([key]) => key !== "cycle" && key !== "decision") : chapters;
  const headings = visibleChapters.map(([anchor, title]) => ({ anchor, title }));
  const contents = visibleChapters.map(([key, label]) => {
    const part = draft[key];
    const ids = key === "cycle" ? [...part.refs, ...diagnostic.sources.map(s => s.id)] : part.refs;
    const refs = [...new Set(ids.map(link))].join("");
    return `<section id="${key}"><small>${label}</small><h2>${escape(part.headline)}</h2>${paragraphs(part.body)}
      ${key === "cycle" ? `<div class="check"><small>截至 ${periodEnd} 的季度 · ${diagnostic.label}</small><strong>${escape(diagnostic.value)}</strong>${paragraphs(draft.diagnostic.interpretation)}</div>` : ""}
      <div class="refs">依据 ${refs}</div></section>`;
  }).join("");
  const bibliography = sources.map(s => `<li><a href="${escape(s.url)}">${escape(s.title)}</a><br>${escape(s.date)} · ${escape(new URL(s.url).hostname)}</li>`).join("");
  const score = "企业竞争优势 " + draft.score + "/20";
  const html = `<article class="business-guide" lang="zh-CN"><small>${ticker} · 公司业务研究 · ${asOf}</small>
    <h1>${escape(draft.title)}</h1>${draft.studyVersion ? "" : `<div class="score"><span>企业竞争优势</span><strong>${draft.score} / 20</strong><small>判断信心${draft.confidence}</small></div>`}
    ${paragraphs(draft.thesis)}${productContent}${contents}
    <section id="watch"><h2>接下来验证什么</h2><ul>${draft.watch.map(w => "<li>" + escape(w) + "</li>").join("")}</ul></section>
    <footer id="sources"><details><summary>研究来源（${sources.length}）</summary><ol>${bibliography}</ol></details>
    <p>${draft.studyVersion ? "本文解释产品、商业模式和竞争力。未来判断有适用条件，季度经营与财务变化请参阅财报分析。" : "评分只衡量护城河、定价权和竞争壁垒。它是研究判断，不代表预期收益或仓位比例。"}</p></footer></article>`;
  const documentId = await sha256(JSON.stringify([ticker, asOf, html, css, sources]));
  const signalLabel = { positive: "业务前景积极", mixed: "前景有分歧", cautious: "业务前景审慎" }[draft.signal];
  const directory = {
    schemaVersion: "business-map-directory.v1", ticker, periodEnd, currency, totalRevenue: null,
    defaultBusinessId: "company", overview: draft.thesis,
    businesses: [{ businessId: "company", documentId, title: draft.studyVersion ? "公司产品与竞争力" : "公司深度研究", summary: draft.title, revenue: null,
      bookmarks: [...studySections.map(s => ({ anchor: s.anchor, title: s.part.headline })), ...headings, { anchor: "watch", title: "跟踪信号" }] }],
    companyOutlook: {
      verdict: draft.studyVersion ? draft.moat.headline : score + " · " + draft.moat.headline, signal: draft.signal, signalLabel,
      keyDrivers: [draft.model.headline, draft.pricing.headline], keyRisks: [draft.disruption.headline, draft.cycle.headline],
      watchItems: draft.watch.slice(0, 4), variantPerception: draft.outlook.headline,
    },
  };
  const publicationVersion = await sha256(JSON.stringify(directory));
  return businessMapCandidate.parse({ directory: { ...directory, publicationVersion },
    documents: [{ schemaVersion: "business-map-document.v1", ticker, documentId, html, css, sources }] });
}
