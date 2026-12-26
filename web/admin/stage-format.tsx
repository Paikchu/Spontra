import type { ReactNode } from "react";
import { fmtCompactMoney, fmtDateTime as sharedFmtDateTime, fmtMoney, safeHttps } from "./admin-utils";
import { usePublicFeedCache } from "./public-feed-cache";

const LOCALE_QUERY = "lang=zh-CN";

export function publicationUrl(ticker: string, path: string | null, lang = true): string {
  if (path === null) return "";
  return `/api/business/v1/companies/${encodeURIComponent(ticker)}${path}${lang ? `${path.includes("?") ? "&" : "?"}${LOCALE_QUERY}` : ""}`;
}

export function usePublication<T>(ticker: string, path: string | null, lang = true, refreshKey = 0) {
  return usePublicFeedCache<T>(publicationUrl(ticker, path, lang), refreshKey);
}

export const muted = "text-sm text-muted-foreground";

export function money(value: string | number | null | undefined, currency = "USD", scale = 1) {
  return fmtMoney(value, currency, { scale });
}

export const compactMoney = fmtCompactMoney;

export const safeLink = safeHttps;

export function status(result: { failure?: boolean } | undefined, empty: string) {
  return <p className={muted} role={result?.failure ? "alert" : "status"}>{result?.failure ? "读取失败，请刷新重试" : !result ? "加载中…" : empty}</p>;
}

export const fmtDateTime = (value: string | null | undefined) => sharedFmtDateTime(value, { format: "ymdhm" });

export type Scoped = { ticker: string; refreshKey?: number; onUnauthorized?: () => void; children?: ReactNode };
