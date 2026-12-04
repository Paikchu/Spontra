import type { ReactNode } from "react";
import type { FilingReportSourceRef } from "@/src/agents/company/earnings/filings-contract";
import type { BusinessFlowQuarter } from "@/src/foundation/financials/business-flow-contract";
import type { BusinessTree } from "@/src/agents/company/business/tree-contract";
import { usePublicFeedCache } from "./public-feed-cache";

export const LOCALE_QUERY = "lang=zh-CN&schema=artifact-i18n-v3-merged";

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
  if (value == null || value === "" || !Number.isFinite(Number(value))) return "—";
  return Intl.NumberFormat("zh-CN", { style: "currency", currency, maximumFractionDigits: 2 }).format(Number(value) * scale);
}

export function compactMoney(value: string | number | null | undefined, currency = "USD") {
  if (value == null || value === "" || !Number.isFinite(Number(value))) return "—";
  const amount = Number(value);
  const symbol = currency === "USD" ? "$" : `${currency} `;
  const absVal = Math.abs(amount);
  const sign = amount < 0 ? "−" : "";
  if (absVal >= 1e12) return `${sign}${symbol}${(absVal / 1e12).toFixed(2)}T`;
  if (absVal >= 1e9) return `${sign}${symbol}${(absVal / 1e9).toFixed(2)}B`;
  if (absVal >= 1e6) return `${sign}${symbol}${(absVal / 1e6).toFixed(1)}M`;
  return `${sign}${symbol}${Math.round(absVal).toLocaleString("en-US")}`;
}

export function safeLink(value: string | null | undefined) {
  return value?.startsWith("https://") ? value : undefined;
}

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

export function fmtDateTime(value: string | null | undefined) {
  if (!value) return "—";
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(ms));
  const get = (t: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === t)?.value ?? "";
  return `${get("year")}/${get("month")}/${get("day")} ${get("hour")}:${get("minute")}`;
}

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
