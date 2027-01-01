import { D1SecRepository, readFiscalFocus } from "../../../../foundation/sec-filings/index.ts";
import type { AnalysisEnv } from "../../../../operations.ts";
import type { ResearchSourceRead } from "../../contract.ts";
import {
  buildPriorFilingManifest,
  createPriorFilingLoader,
  priorFilingPrimarySourceId,
  priorFilingWorkspacePath,
} from "../prior-filings.ts";
import type { ResearchSkillDefinition } from "../types.ts";
import { formatReferencesMarkdown, readResearchFinancials } from "../workspace-inputs.ts";
import { businessReportIssue } from "./report.ts";
import { readCompletePublicationForTicker } from "../../../../foundation/financials/data/publication.ts";
import { sha256 } from "../../../../lib/sha256.ts";
import type { PriorFilingManifestEntry } from "../../tools/input-mount.ts";

export const BUSINESS_VERSION = "research-business.v4";

export type FrozenBusinessSnapshot = {
  ticker: string;
  companyName: string;
  dataAsOf: string;
  latestPeriod: string | null;
  currency: string | null;
  fiscalYearEndMonth: number | null;
  productLeads: string[];
  financialsCsv: string;
  quarterCount: number;
  transcripts: Array<{
    path: string;
    title: string;
    periodEnd: string;
    url?: string;
    content: string;
  }>;
  filings: Array<{
    accessionNumber: string;
    form: string;
    filingDate: string;
    reportDate: string | null;
    documentUrl: string | null;
    indexUrl: string | null;
  }>;
  priorFilings: PriorFilingManifestEntry[];
};

export async function businessInputs(db: D1Database, ticker: string) {
  const publication = await readCompletePublicationForTicker(db, ticker);
  const latestPeriod = publication.flow?.quarters[0]?.periodEnd;
  if (publication.status !== "ready" || !latestPeriod) return null;
  const repo = new D1SecRepository(db);
  const recent = await repo.listPublicFilings(ticker, null, 20);
  const annual = recent.filings.find(f => /^(?:10-K|20-F|40-F)(?:\/A)?$/.test(f.form))
    ?? await repo.latestAnnualReport(ticker);
  const fingerprint = await sha256(JSON.stringify({
    skill: BUSINESS_VERSION, ticker, latestPeriod, annualAccession: annual?.accessionNumber ?? null,
  }));
  return { latestPeriod, fingerprint };
}

async function recentCalls(db: D1Database, ticker: string, asOf: string) {
  const since = new Date(asOf);
  since.setUTCFullYear(since.getUTCFullYear() - 1);
  const { results } = await db.prepare(`
    SELECT period_end AS periodEnd, title, source_url AS sourceUrl, content
    FROM company_transcripts
    WHERE ticker = ? AND status = 'ready' AND content IS NOT NULL
      AND period_end BETWEEN ? AND ? AND substr(filed_at, 1, 10) <= ?
    ORDER BY period_end DESC
  `).bind(ticker, since.toISOString().slice(0, 10), asOf, asOf)
    .all<{ periodEnd: string; title: string | null; sourceUrl: string | null; content: string }>();
  return results.filter(c => c.content.trim()).slice(0, 2).map((call, index) => ({
    path: `/workspace/in/transcripts/call-${index + 1}.md`,
    title: call.title || `${ticker} 财报电话会`,
    periodEnd: call.periodEnd,
    url: call.sourceUrl?.startsWith("https://") ? call.sourceUrl : undefined,
    content: call.content,
  }));
}

export const businessSkill: ResearchSkillDefinition = {
  id: "business",
  displayName: "公司业务分析",
  reportIssue: businessReportIssue,
  subjectKey: ({ ticker }) => `business:${ticker.trim().toUpperCase()}`,

  async prepareWorkspace(env: AnalysisEnv, input) {
    const ticker = input.ticker.trim().toUpperCase();
    const db = env.DB;
    const nowIso = new Date().toISOString();

    const pinned = input.journal?.get("business-snapshot");
    if (input.restoring && !pinned) {
      throw new Error("未找到本次业务研究的冻结输入快照，已停止恢复。");
    }

    let snapshot: FrozenBusinessSnapshot;
    if (pinned) {
      snapshot = JSON.parse(pinned) as FrozenBusinessSnapshot;
      if (snapshot.ticker !== ticker) {
        throw new Error("本次业务研究快照与公司代码不匹配，已停止分析。");
      }
    } else {
      const dataAsOf = input.researchDate ?? nowIso.slice(0, 10);
      const repo = db ? new D1SecRepository(db) : null;
      const [financials, fiscalFocus, filingsPage, annual, transcripts] = await Promise.all([
        readResearchFinancials(db, ticker, "business", dataAsOf),
        db ? readFiscalFocus(db, ticker).catch(() => null) : null,
        repo?.listPublicFilings(ticker, null, 20).catch(() => null),
        repo?.latestAnnualReport(ticker).catch(() => null),
        db ? recentCalls(db, ticker, dataAsOf).catch(() => []) : [],
      ]);
      const filings = filingsPage?.filings ?? [];
      const companyName = fiscalFocus?.issuers.get(ticker)?.name || filings[0]?.companyName || ticker;
      const latestPeriod = financials.latestPeriod ?? null;
      const { productLeads } = financials;

      const filingsSummary = [
        ...(annual ? [annual] : []),
        ...filings.filter((f) => f.accessionNumber !== annual?.accessionNumber),
      ]
        .filter((f) => f.filingDate <= dataAsOf)
        .map((f) => ({
          accessionNumber: f.accessionNumber,
          form: f.form,
          filingDate: f.filingDate,
          reportDate: f.reportDate ?? null,
          documentUrl: f.documentUrl ?? null,
          indexUrl: f.indexUrl ?? null,
        }));

      const priorFilings = buildPriorFilingManifest(filingsSummary, 20);
      snapshot = {
        ticker,
        companyName,
        dataAsOf,
        latestPeriod,
        currency: financials.currency ?? null,
        fiscalYearEndMonth: fiscalFocus?.issuers.get(ticker)?.fiscalYearEndMonth ?? null,
        productLeads,
        financialsCsv: financials.csv,
        quarterCount: financials.quarterCount,
        transcripts,
        filings: filingsSummary,
        priorFilings,
      };
      if (input.journal) {
        snapshot = JSON.parse(input.journal.putOnce("business-snapshot", JSON.stringify(snapshot))) as FrozenBusinessSnapshot;
      }
    }

    const {
      companyName,
      dataAsOf,
      latestPeriod,
      currency,
      fiscalYearEndMonth,
      productLeads,
      financialsCsv,
      quarterCount,
      transcripts,
      filings: filingsSummary,
      priorFilings,
    } = snapshot;
    const initialSources: ResearchSourceRead[] = [];

    for (const call of transcripts) {
      initialSources.push({
        title: `已挂载电话会 · ${call.title}（报告期 ${call.periodEnd}）`,
        sourceType: "transcript", url: call.url, readAt: nowIso,
      });
    }
    if (quarterCount > 0) {
      initialSources.push({
        title: `已挂载 ${ticker} 标准化财务报表（${quarterCount} 个季度，截至 ${latestPeriod}）`,
        sourceType: "financials",
        readAt: nowIso,
      });
    }
    if (filingsSummary.length > 0) {
      initialSources.push({
        title: `已挂载 ${ticker} SEC 申报索引（${filingsSummary.length} 份）`,
        sourceType: "sec_filing",
        readAt: nowIso,
      });
    }

    const companyMeta = {
      ticker,
      companyName,
      researchDate: dataAsOf,
      latestPeriodEnd: latestPeriod,
      productResearchLeads: productLeads,
      currency,
      financialsNote: "各行金额以 currency 列所示货币的基本单位列示，capex 支出为正值。空值表示缺失。分部及产品名称仅为检索线索。",
      fiscalYearEndMonth,
    };

    const filingsIndex = filingsSummary.map((f) => {
      const prior = priorFilings.find((p) => p.accessionNumber === f.accessionNumber);
      return {
        ...f,
        ...(prior ? { sourceId: priorFilingPrimarySourceId(prior.accessionNumber), workspacePath: priorFilingWorkspacePath(prior) } : {}),
      };
    });

    const workspaceFiles = [
      { path: "/workspace/in/company.json", content: JSON.stringify(companyMeta, null, 2) },
      { path: "/workspace/in/references.md", content: formatReferencesMarkdown(input.referenceInputs) },
      { path: "/workspace/in/transcripts-index.json", content: JSON.stringify(transcripts.map(({ path, title, periodEnd, url }) => ({ path, title, periodEnd, url })), null, 2) },
      ...transcripts.map(({ path, title, periodEnd, content }) => ({ path, content: `# ${title}（报告期 ${periodEnd}）\n\n${content}` })),
      { path: "/workspace/in/filings-index.json", content: JSON.stringify(filingsIndex, null, 2) },
      { path: "/workspace/in/financials.csv", content: financialsCsv },
    ];

    const contextSummary = [
      `公司：${companyName}（${ticker}），研究日 ${dataAsOf}`,
      ...(productLeads.length ? [`披露中的检索线索（需与产品页核实）：${productLeads.join("、").slice(0, 600)}`] : []),
      "先查产品、定价与技术文档，找客户、对手或供应商的证据检验购买和替换理由。核实战略时可参考招聘与交付记录。",
      `电话会文稿（报告期）：${transcripts.map((c) => c.periodEnd).join("、") || "暂无，尝试公司投资者关系网站"}`,
      `申报索引：${filingsSummary.slice(0, 4).map((f) => `${f.form} (${f.filingDate}, ${f.accessionNumber})`).join("、") || "暂无"}`,
      `财务数据仅供核验，最新报告期：${latestPeriod ?? "暂无"}`,
    ].join("\n");

    const { loadPriorFiling, loadPriorFilingDocuments } = createPriorFilingLoader(env, ticker, priorFilings, input.journal);

    return {
      workspaceFiles,
      productLeads,
      documents: [
        ...transcripts.map(call => ({
          id: `call-${call.periodEnd}`, title: `${call.title}（报告期 ${call.periodEnd}）`,
          url: call.url, text: call.content,
        })),
        ...(quarterCount ? [{ id: "financials", title: "标准化季度财务数据", text: financialsCsv }] : []),
      ],
      contextSummary,
      dataAsOf,
      researchCutoff: dataAsOf,
      priorFilings,
      loadPriorFiling,
      loadPriorFilingDocuments,
      initialSources,
    };
  },
};
