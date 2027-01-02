import type { ResearchSourceRead } from "../../contract.ts";
import {
  buildPriorFilingManifest,
  createPriorFilingLoader,
  priorFilingPrimarySourceId,
  priorFilingWorkspacePath,
} from "../prior-filings.ts";
import type { ResearchSkillDefinition } from "../types.ts";
import { captureSnapshot, type FrozenSnapshot } from "./snapshot.ts";

function priceContext(snapshot: FrozenSnapshot): string {
  const q = snapshot.quote;
  if (!q) return "未取得最近的收盘价，请优先查找带日期、币种和来源的报价。";
  if (q.simulated) return `模拟报价（${q.day}）${q.price} ${q.currency}，无真实成交记录。`;
  return [
    q.simulated === false ? `Yahoo Finance 已收盘日线，共 ${snapshot.closes.length} 个交易日。` : "",
    `最近收盘价（${q.day}）${q.price} ${q.currency}。`,
    `${q.startDay} 到 ${q.day} 共 ${q.count} 个交易日，收盘价区间 ${q.low}–${q.high} ${q.currency}。`,
  ].join("");
}

export const expectationsSkill: ResearchSkillDefinition = {
  id: "expectations",
  displayName: "市场预期",
  subjectKey: ({ ticker }) => `expectations:${ticker.trim().toUpperCase()}`,
  async prepareWorkspace(env, input) {
    const ticker = input.ticker.trim().toUpperCase();
    // A resumed run keeps its original market date. A new run captures a new one.
    const previous = input.journal?.get("snapshot");
    if (input.restoring && !previous) throw new Error("未找到本次研究的行情快照");
    let snapshot: FrozenSnapshot;
    if (previous) snapshot = JSON.parse(previous);
    else {
      snapshot = await captureSnapshot(env, ticker);
      if (input.journal) snapshot = JSON.parse(input.journal.putOnce("snapshot", JSON.stringify(snapshot)));
    }
    if (snapshot.ticker !== ticker) throw new Error("本次研究快照与公司不匹配");
    const { name, currency, asOf, quote, closes, filings, financials, prior, context } = snapshot;
    const initialSources: ResearchSourceRead[] = [];
    if (quote && !quote.simulated) initialSources.push({
      sourceType: "web", title: `${ticker} 历史收盘价（截至 ${quote.day}）`, url: quote.url, readAt: asOf,
    });
    if (financials.trim().includes("\n")) initialSources.push({
      sourceType: "financials", title: `${ticker} 季度财务数据`, readAt: asOf,
    });
    if (filings.length) initialSources.push({
      sourceType: "sec_filing", title: `${ticker} SEC 申报索引`, readAt: asOf,
    });
    const price = priceContext(snapshot);
    const capital = snapshot.capital;
    const history = prior ? `上期研究线索（${prior.publishedAt}）\n${prior.watch}` : "";
    const priorFilings = buildPriorFilingManifest(
      filings.map((f) => ({
        accessionNumber: f.accessionNumber,
        form: f.form,
        filingDate: f.filingDate,
        documentUrl: f.documentUrl ?? null,
      })),
      20,
    );
    const { loadPriorFiling, loadPriorFilingDocuments } = createPriorFilingLoader(env, ticker, priorFilings, input.journal);
    const filingsIndex = filings.map((f) => {
      const prior = priorFilings.find((p) => p.accessionNumber === f.accessionNumber);
      return {
        ...f,
        ...(prior ? { sourceId: priorFilingPrimarySourceId(prior.accessionNumber), workspacePath: priorFilingWorkspacePath(prior) } : {}),
      };
    });
    return {
      dataAsOf: asOf,
      researchCutoff: asOf,
      initialSources,
      contextSummary: [
        `${name}（${ticker}） · 研究时点 ${asOf} · 财报币种 ${currency ?? "未知"}`,
        price, capital?.slice(0, 1000), context, history.slice(0, 900),
        ...filings.slice(0, 8).map(f => `${f.filingDate} ${f.form} ${f.accessionNumber}`),
        financials.slice(0, 1800),
      ].filter(Boolean).join("\n"),
      workspaceFiles: [
        { path: "/workspace/in/company.json", content: JSON.stringify({ ticker, name, currency, asOf }) },
        { path: "/workspace/in/market.json", content: JSON.stringify({ ticker, asOf, quote, closes }, null, 2) },
        { path: "/workspace/in/research-context.md", content: [price, context, history].filter(Boolean).join("\n\n") },
        { path: "/workspace/in/financials.csv", content: financials },
        ...(capital ? [{ path: "/workspace/in/capital.md", content: capital }] : []),
        { path: "/workspace/in/filings-index.json", content: JSON.stringify(filingsIndex, null, 2) },
        { path: "/workspace/in/references.json", content: JSON.stringify(input.referenceInputs) },
      ],
      priorFilings,
      loadPriorFiling,
      loadPriorFilingDocuments,
    };
  },
};
