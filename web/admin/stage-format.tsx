import type { ReactNode } from "react";
import type { FilingReportSourceRef } from "@/src/agents/company/earnings/filings-contract";
import type { BusinessFlowQuarter } from "@/src/foundation/financials/business-flow-contract";
import type { BusinessTree } from "@/src/agents/company/business/tree-contract";
import { fmtCompactMoney, fmtDateTime as sharedFmtDateTime, fmtMoney, safeHttps } from "./admin-utils";
import { usePublicFeedCache } from "./public-feed-cache";

const LOCALE_QUERY = "lang=zh-CN&schema=artifact-i18n-v3-merged";

export function publicationUrl(ticker: string, path: string | null, lang = true): string {
  if (path === null) return "";
  return `/api/business/v1/companies/${encodeURIComponent(ticker)}${path}${lang ? `${path.includes("?") ? "&" : "?"}${LOCALE_QUERY}` : ""}`;
}

export function usePublication<T>(ticker: string, path: string | null, lang = true, refreshKey = 0) {
  return usePublicFeedCache<T>(publicationUrl(ticker, path, lang), refreshKey);
}

export const caption = "caption-top mb-3 text-left text-base font-semibold text-foreground";
export const muted = "text-sm text-muted-foreground";

export function money(value: string | number | null | undefined, currency = "USD", scale = 1) {
  return fmtMoney(value, currency, { scale });
}

export const compactMoney = fmtCompactMoney;

export const safeLink = safeHttps;

export const DISCLOSURE_KIND_LABELS: Record<FilingReportSourceRef["disclosureKind"], string> = {
  "periodic-report": "定期财报",
  "earnings-release": "业绩公告",
  transcript: "电话会纪要",
  amendment: "修订文件",
  "non-earnings-event": "重大事件",
  "web-research": "外部检索",
  "external-document": "外部文档",
  news: "新闻资讯",
};

export function status(result: { failure?: boolean } | undefined, empty: string) {
  return <p className={muted} role={result?.failure ? "alert" : "status"}>{result?.failure ? "读取失败，请刷新重试" : !result ? "加载中…" : empty}</p>;
}

export const fmtDateTime = (value: string | null | undefined) => sharedFmtDateTime(value, { format: "ymdhm" });

export function shiftQuarter(period: string, quarters: number) {
  const source = new Date(`${period}T00:00:00Z`);
  const year = source.getUTCFullYear(), month = source.getUTCMonth(), day = source.getUTCDate();
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const max = new Date(Date.UTC(year, month + quarters * 3 + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month + quarters * 3, day === last ? max : Math.min(day, max))).toISOString().slice(0, 10);
}

export type Scoped = { ticker: string; refreshKey?: number; onUnauthorized?: () => void; children: ReactNode };

export type Flow = {
  status: string;
  layers?: Record<string, boolean>;
  flow?: { quarters: BusinessFlowQuarter[] };
  reports?: { quarters: BusinessFlowQuarter[] };
  tree?: BusinessTree;
};
