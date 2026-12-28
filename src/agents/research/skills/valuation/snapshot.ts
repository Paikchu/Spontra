import type { AnalysisEnv } from "../../../../operations.ts";
import { parseCsv } from "../../../../ai/computer/utils.ts";
import { sourceState } from "./view.ts";
import { sha256 } from "../../../../lib/sha256.ts";
import { readPublishedResearch } from "../../store/publications.ts";
import { filingIndex, latestResearch, statements } from "../expectations/snapshot.ts";
import type { SourceDocument } from "../business/evidence.ts";
import type { ForecastBasis, PriorBase } from "./model.ts";
import { archivedCapitalInputs } from "./shares.ts";

export type ValuationSnapshot = {
  analysisVersion?: 1;
  shareInputs?: Awaited<ReturnType<typeof archivedCapitalInputs>>;
  basis: ForecastBasis;
  documents: SourceDocument[];
  filings: Awaited<ReturnType<typeof filingIndex>>;
  previous: PriorBase | null;
};

const numberOrNull = (raw: string | undefined) => (raw?.trim() && Number.isFinite(Number(raw)) ? Number(raw) : null);

export function trailingYear(csv: string, currency: string, asOf: string) {
  const rows = parseCsv(csv).slice(0, 4);
  if (rows.length !== 4) throw new Error("估值需要四个已披露的连续季度");
  const history = rows.map((row, i) => {
    const start = Date.parse(row.periodStart!),
      end = Date.parse(row.periodEnd!);
    const days = (end - start) / 86400000 + 1;
    if (
      !(days >= 77 && days <= 105) ||
      end > Date.parse(asOf) ||
      row.currency !== currency ||
      !row.statementSources ||
      (i > 0 && Date.parse(rows[i - 1]!.periodStart!) !== end + 86400000)
    )
      throw new Error("财务期间不连续、无来源或币种不一致");
    return {
      periodStart: row.periodStart!,
      periodEnd: row.periodEnd!,
      revenue: numberOrNull(row.revenue),
      income: numberOrNull(row.netIncome),
      source: row.statementSources,
    };
  });
  const periodEnd = history[0]!.periodEnd;
  const span = (Date.parse(periodEnd) - Date.parse(history[3]!.periodStart)) / 86400000 + 1;
  if (span < 350 || span > 378) throw new Error("四个季度未覆盖完整年度");
  if (Date.parse(asOf) - Date.parse(periodEnd) > 185 * 86400000) throw new Error("最近财务期间过旧，请先更新财报");
  const revenue = history.every((q) => q.revenue !== null) ? history.reduce((s, q) => s + q.revenue!, 0) : null;
  if (revenue !== null && (!(revenue > 0) || !Number.isFinite(revenue))) throw new Error("过去四季合计收入无效");
  return { history, periodEnd, revenue };
}

export async function captureValuation(
  env: AnalysisEnv,
  ticker: string,
  now = new Date(),
): Promise<ValuationSnapshot> {
  if (!env.DB) throw new Error("估值研究需要财务和业务研究资料");
  const db = env.DB,
    cutoff = now.getTime(),
    asOf = now.toISOString();
  const [data, business, earnings, prior, filings] = await Promise.all([
    statements(db, ticker, cutoff),
    latestResearch(db, ticker, "business", cutoff),
    latestResearch(db, ticker, "earnings", cutoff),
    latestResearch(db, ticker, "valuation", cutoff),
    filingIndex(db, ticker, cutoff),
  ]);
  if (!business || business.subjectKey !== "business:" + ticker)
    throw new Error("请先发布该公司的业务研究及可验证的业务假设");
  if (!data?.versionId || data.outdated) throw new Error("请先完成最新四季财务数据采集，再发起估值");
  const [research, results, last, latest] = await Promise.all([
    readPublishedResearch(env, business.publicationId),
    earnings ? readPublishedResearch(env, earnings.publicationId) : null,
    prior ? readPublishedResearch(env, prior.publicationId) : null,
    sourceState(db, ticker, data.versionId, now),
  ]);
  const drivers = research?.valuationDrivers;
  if (
    !drivers ||
    drivers.ticker !== ticker ||
    research.publicationId !== business.publicationId ||
    research.contentSha256 !== drivers.reportSha256
  )
    throw new Error("选定业务版本缺少已校验的结构化假设，请用内置业务模板重新研究后再估值");
  if (
    earnings &&
    (!results ||
      results.ticker !== ticker ||
      results.publicationId !== earnings.publicationId ||
      (await sha256(results.bodyMarkdown)) !== results.contentSha256)
  )
    throw new Error("已发布财报研究未通过内容校验");
  if (prior && (!last?.valuation || last.publicationId !== prior.publicationId || last.ticker !== ticker))
    throw new Error("上版估值无法校验，已停止更新");
  const basis: ForecastBasis = {
    ticker,
    currency: data.currency,
    asOf,
    financialVersion: data.versionId,
    financialCompany: data.incomeModel === "financial" || data.incomeModel === "insurance",
    ...trailingYear(data.financials, data.currency, asOf),
    ...(latest.accession && latest.disclosedAt
      ? {
          disclosure: {
            accession: latest.accession,
            publishedAt: latest.disclosedAt,
            needsCheck: !!last?.valuation && latest.accession !== last.valuation.basis.disclosure?.accession,
          },
        }
      : {}),
    business: { publicationId: business.publicationId, version: business.versionNumber, drivers },
    earnings: results
      ? {
          publicationId: results.publicationId,
          contentSha256: results.contentSha256,
          publishedAt: results.publishedAt,
        }
      : null,
  };
  const documents: SourceDocument[] = [
    { id: "financials", title: "季度财务数据 · 货币基本单位", text: data.financials },
    {
      id: "business",
      title: "业务假设与验证信号",
      text: JSON.stringify(drivers, null, 2),
      date: business.publishedAt,
    },
  ];
  const shareInputs = await archivedCapitalInputs({ DB: db, SEC_FILINGS: env.SEC_FILINGS }, ticker, asOf, data.currency, basis.history[0]!);
  const capital = [shareInputs?.text, data.capital].filter(Boolean).join("\n\n");
  if (capital) documents.push({ id: "capital", title: "已披露资本结构", text: capital });
  if (results)
    documents.push({
      id: "earnings",
      title: "已发布财报研究",
      text: results.bodyMarkdown.slice(0, 40000),
      date: results.publishedAt,
    });
  // The previous valuation and market prices are not mounted in the author's workspace.
  const previous = last?.valuation
    ? {
        publicationId: last.publicationId,
        publishedAt: last.publishedAt,
        version: last.versionNumber,
        currency: last.valuation.basis.currency,
        periodEnd: last.valuation.basis.periodEnd,
        method: last.valuation.proposal.selection.primary,
        input: last.valuation.scenarios.base.input,
      }
    : null;
  return { analysisVersion: 1, basis, documents, filings, previous, shareInputs };
}
