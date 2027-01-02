import { normalizeTicker } from "../../../foundation/financials/runtime/policy.ts";
import { FUNDAMENTAL_METRIC_LABEL_ZH } from "../../../foundation/financials/fundamental-metric-catalog.ts";
import { macroSeriesById } from "../../../foundation/macro/catalog.ts";
import type { ProgressCaption } from "./contract.ts";
import type { TaskCommand } from "./scheduled/plan.ts";

// Only the public company/filing tools may add a ticker. No free text, private
// portfolio symbols, query strings, identifiers or result text enter the caption.
export function caption(verb: string, subject: string, ticker?: unknown): ProgressCaption {
  const symbol = typeof ticker === "string" && /^[a-zA-Z]{1,5}(?:[.-][a-zA-Z])?$/.test(ticker.trim())
    ? normalizeTicker(ticker)
    : "";
  const compactTitle = verb + subject;
  if (compactTitle.length > 8) return { title: "正在处理", compactTitle: "处理" };
  const title = symbol && symbol.length + compactTitle.length <= 14
    ? `正在${verb} ${symbol} ${subject}`
    : "正在" + compactTitle;
  return { title, compactTitle };
}

export function financialSubject(metric: unknown): string {
  if (typeof metric === "string" && Object.hasOwn(FUNDAMENTAL_METRIC_LABEL_ZH, metric)) {
    const name = FUNDAMENTAL_METRIC_LABEL_ZH[metric as keyof typeof FUNDAMENTAL_METRIC_LABEL_ZH];
    if (name.length <= 6) return name;
  }
  return "财务数据";
}

// Only display the name from the local catalog. Neither model arguments nor
// labels in a remote dataset should be able to supply the text of the header.
export function macroSeriesCaption(verb: "查询" | "分析", id: unknown): ProgressCaption {
  const label = typeof id === "string" ? macroSeriesById(id)?.titleZh : undefined;
  const fallback = caption(verb, "宏观指标");
  return label && label.length <= 14 ? { ...fallback, title: "正在" + verb + label } : fallback;
}

export function scheduledTaskProgress(operation: TaskCommand["operation"]): ProgressCaption {
  const verb = { create: "创建", list: "查询", update: "修改", pause: "暂停", resume: "恢复", cancel: "取消" };
  return caption(verb[operation], "定时任务");
}

export const companySubjects = {
  filings: "财报资料", business: "公司业务", expectations: "市场预期", valuation: "估值资料", events: "公司动态",
};

type Data = Record<string, unknown>;
const record = (value: unknown): value is Data => !!value && typeof value === "object" && !Array.isArray(value);
const hasRows = (value: unknown): value is unknown[] => Array.isArray(value) && value.length > 0;
const finite = (value: unknown) => Number.isFinite(value)
  || (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)));
const hasReading = (rows: unknown, key: string) =>
  hasRows(rows) && rows.some(row => record(row) && finite(row[key]));
const hasContent = (text: unknown) =>
  typeof text === "string" && !!text.replace(/<\/?untrusted_web_content>/g, "").trim();

function macroAnalysis(data: Data) {
  if (data.available !== true) return;
  const detail = data.seriesDetail;
  const hasChartPoints = hasRows(data.observations) && data.observations.some(row =>
    record(row) && hasRows(row.values) && row.values.some(finite));
  if (hasChartPoints || (record(detail) && hasReading(detail.points, "value"))) {
    return macroSeriesCaption("分析", hasChartPoints ? data.seriesId
      : record(detail) && record(detail.series) ? detail.series.seriesId : undefined);
  }
  const curve = data.yieldCurveAnalysis;
  if (hasReading(data.yields, "yieldPct") || (record(curve) && hasReading(curve.spreads, "spreadBps"))) {
    return caption("分析", data.focus === "all" ? "宏观数据" : "收益率曲线");
  }
  const anchors = record(data.valuationPack) && data.valuationPack.discountAnchors;
  if (record(anchors) && (hasReading(anchors.yieldCurve, "yieldPct") ||
      ["riskFree10y", "realRate10y", "breakeven10y", "policyRateBps", "hyOasBps"].some(k => finite(anchors[k])))) {
    return caption("分析", "宏观数据");
  }
  if (hasRows(data.signals) && data.signals.some(s => record(s) && hasRows(s.metrics) &&
      s.metrics.some(m => record(m) && typeof m.value === "string" && /\d/.test(m.value)))) {
    return caption("分析", "宏观信号");
  }
}

// Check the actual payload returned to this turn. An empty query, an outline
// with no content and an unavailable series are not proof of analysis.
function companyAnalysis(data: Data): ProgressCaption | undefined {
  if (hasRows(data.financials)) {
    const readings = data.financials.flatMap(row => {
      if (!record(row) || row.status !== "ready" || !hasRows(row.series)) return [];
      return row.series.filter(record)
        .filter(s => s.available === true && hasReading(s.points, "value"))
        .map(s => ({ ticker: row.ticker, metric: s.metric }));
    });
    if (readings.length) {
      const sameMetric = readings.every(r => r.metric === readings[0].metric);
      const subject = financialSubject(sameMetric ? readings[0].metric : undefined);
      if (readings.every(r => r.ticker === readings[0].ticker)) return caption("分析", subject, readings[0].ticker);
      return sameMetric ? caption("对比", subject) : caption("分析", "财务数据");
    }
  }
  const found = (Object.keys(companySubjects) as (keyof typeof companySubjects)[])
    .filter(key => {
      if (key === "filings") return hasRows(data.filings);
      if (key === "events") return record(data.events) && hasRows(data.events.recent);
      if (key === "valuation") return data.valuationStatus === "ready" && record(data.valuation)
        && record(data.valuation.prices) && Object.values(data.valuation.prices).some(finite);
      const report = data[key];
      return record(report) && (hasContent(report.summary) || hasRows(report.toc));
    });
  if (found.length) return caption("分析", found.length === 1 ? companySubjects[found[0]!] : "公司资料", data.ticker);
}

function analysisFor(name: string, data: Data): ProgressCaption | undefined {
  switch (name) {
    case "get_portfolio_snapshot":
      if (record(data.snapshot) && hasRows(data.snapshot.positions)) return caption("分析", "持仓敞口");
      break;
    case "read_company_research":
      return companyAnalysis(data);
    case "read_sec_filing":
      if (hasRows(data.excerpts) && data.excerpts.some(e => record(e) && hasContent(e.text))) {
        return caption("分析", "申报原文", data.ticker);
      }
      if (hasRows(data.filings) && data.filings.some(f => record(f) && hasContent(f.accessionNumber))) {
        return caption("核对", "申报目录", data.ticker);
      }
      break;
    case "read_research_report":
      if (hasContent(data.bodyMarkdown) || hasContent(data.sectionMarkdown) ||
          (record(data.valuationDrivers) && hasRows(data.valuationDrivers.drivers))) {
        return caption("分析", "研报内容", record(data.publication) ? data.publication.ticker : undefined);
      }
      if (record(data.publication) && hasContent(data.publication.summary)) return caption("分析", "研报摘要", data.publication.ticker);
      if (hasContent(data.summary) || (record(data.finding) && hasContent(data.finding.analysis))) return caption("分析", "研究资料");
      break;
    case "read_macro_monitor":
      return macroAnalysis(data);
    case "manage_risk_guardrails":
      if (hasReading(data.evaluations, "observedValue") || (record(data.evaluation) && finite(data.evaluation.observedValue))) {
        return caption("分析", "风控检查结果");
      }
      break;
    case "simulate_position_change":
      if (record(data.simulation) && hasReading(data.simulation.tickerDeltas, "deltaAmountBase")) {
        return caption("对比", "调仓前后风险");
      }
      break;
    case "web_search":
      if (hasRows(data.items) || hasRows(data.hits)) return caption("筛选", "搜索结果");
      break;
    case "web_fetch":
      if (hasContent(data.content) || hasContent(data.markdown)) {
        return caption("分析", "网页资料");
      }
  }
}

export function toolOutcome(name: string, text: string, structuredOutput?: unknown): { failed: boolean; analysis?: ProgressCaption } {
  let data: unknown;
  try {
    // SDK output text contains search terms, page titles and untrusted material.
    // Use the actual filtered items / page window whenever the SDK provides them.
    data = structuredOutput ?? JSON.parse(text);
  } catch {
    // The SDK renders Markdown as a metadata line followed by a wrapped page.
    if (name === "web_fetch" && text.startsWith("web_fetch:") &&
        hasContent(text.match(/<untrusted_web_content>([\s\S]*?)<\/untrusted_web_content>/)?.[1])) {
      return { failed: false, analysis: caption("分析", "网页资料") };
    }
    // Progress must never change a tool result.
    return { failed: false };
  }
  if (!record(data) || data.truncated || data.available === false) return { failed: false };
  if (data.error || data.ok === false) return { failed: true };
  return { failed: false, analysis: analysisFor(name, data) };
}
