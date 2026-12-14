import { useEffect, useRef, useState } from "react";
import type { BusinessMapDirectory, IssuerSuggestion } from "@/src/api/admin/types/business-map-admin";
import type { FlowMetric } from "@/src/foundation/financials/business-flow-contract";
import { adminApi, AdminApiError } from "./admin-api";

/** Unified income-statement line labels across admin statements, charts, and directory diagnostics. */
export const INCOME_STATEMENT_LABELS: Record<FlowMetric, string> = {
  revenue: "营业收入",
  cost: "营业成本",
  gross: "毛利",
  research: "研发费用",
  sales: "销售费用",
  administration: "管理费用",
  operatingExpenses: "营业费用合计",
  operating: "营业利润",
  other: "其他收支",
  pretax: "税前利润",
  tax: "所得税",
  net: "净利润",
};

/** True when an admin API error requires re-authentication (401 Unauthorized or 403 Forbidden). */
export function isAdminUnauthorized(err: unknown): boolean {
  return err instanceof AdminApiError && (err.status === 401 || err.status === 403);
}

/** Safe accessor for window.sessionStorage (returns undefined in restricted contexts). */
export function getSessionStorage(): Storage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

/** Allow only explicit https:// URLs in outbound links. */
export function safeHttps(url: string | null | undefined): string | undefined {
  return url && url.startsWith("https://") ? url : undefined;
}

/** Format an ISO calendar date string (YYYY-MM-DD) or return "—". */
export function fmtDate(value: string | null | undefined): string {
  return value ? value.slice(0, 10) : "—";
}

export type DateTimeFormatStyle = "ymdhm" | "ymdhms" | "mdhm" | "mdhms" | "dot-ymdhm" | "iso-ms";

const SHANGHAI_PARTS_FMT = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

/** Format a timestamp consistently in Asia/Shanghai (24h). */
export function fmtDateTime(
  value: string | null | undefined,
  options?: { format?: DateTimeFormatStyle; fallback?: string },
): string {
  const empty = options?.fallback ?? "—";
  if (!value) return empty;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return options?.fallback ?? value;
  const d = new Date(ms);
  const parts = SHANGHAI_PARTS_FMT.formatToParts(d);
  const get = (t: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === t)?.value ?? "";
  const y = get("year");
  const mo = get("month");
  const da = get("day");
  const h = get("hour");
  const mi = get("minute");
  const s = get("second");
  switch (options?.format ?? "ymdhm") {
    case "ymdhms":
      return `${y}/${mo}/${da} ${h}:${mi}:${s}`;
    case "mdhm":
      return `${mo}/${da} ${h}:${mi}`;
    case "mdhms":
      return `${mo}/${da} ${h}:${mi}:${s}`;
    case "dot-ymdhm":
      return `${y}.${mo}.${da} ${h}:${mi}`;
    case "iso-ms":
      return `${y}-${mo}-${da} ${h}:${mi}:${s}.${String(d.getMilliseconds()).padStart(3, "0")}`;
    case "ymdhm":
    default:
      return `${y}/${mo}/${da} ${h}:${mi}`;
  }
}

export function fmtMoney(
  value: string | number | null | undefined,
  currency = "USD",
  options?: { scale?: number; locale?: string; maxFractionDigits?: number },
): string {
  if (value == null || value === "" || !Number.isFinite(Number(value))) return "—";
  const numeric = Number(value) * (options?.scale ?? 1);
  const cur = currency || "USD";
  try {
    return new Intl.NumberFormat(options?.locale ?? "zh-CN", {
      style: "currency",
      currency: cur,
      maximumFractionDigits: options?.maxFractionDigits ?? 2,
    }).format(numeric);
  } catch {
    return `${numeric.toFixed(2)} ${cur}`;
  }
}

export function fmtCompactMoney(
  value: string | number | null | undefined,
  currency = "USD",
  options?: { minusSign?: string },
): string {
  if (value == null || value === "" || !Number.isFinite(Number(value))) return "—";
  const amount = Number(value);
  const symbol = currency === "USD" ? "$" : `${currency} `;
  const absVal = Math.abs(amount);
  const sign = amount < 0 ? (options?.minusSign ?? "−") : "";
  if (absVal >= 1e12) return `${sign}${symbol}${(absVal / 1e12).toFixed(2)}T`;
  if (absVal >= 1e9) return `${sign}${symbol}${(absVal / 1e9).toFixed(2)}B`;
  if (absVal >= 1e6) return `${sign}${symbol}${(absVal / 1e6).toFixed(1)}M`;
  return `${sign}${symbol}${Math.round(absVal).toLocaleString("en-US")}`;
}

export function fmtDurationSeconds(seconds: number | null | undefined, options?: { hourMinutes?: boolean }): string {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} 秒`;
  if (s < 3600) return `${options?.hourMinutes ? Math.floor(s / 60) : Math.round(s / 60)} 分钟`;
  if (options?.hourMinutes) return `${Math.floor(s / 3600)} 小时 ${Math.floor((s % 3600) / 60)} 分`;
  return `${(s / 3600).toFixed(1)} 小时`;
}

/** Visibility-aware polling loop: ticks only when tab is visible and `enabled` is true. */
export function usePolling(callback: () => void, intervalMs: number, enabled = true): void {
  const cbRef = useRef(callback);
  useEffect(() => {
    cbRef.current = callback;
  }, [callback]);

  useEffect(() => {
    if (!enabled || intervalMs <= 0) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) cbRef.current();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs, enabled]);
}

/** Update query parameters in the browser URL without reloading, pushing or replacing history only on change. */
export function syncUrlSearchParams(
  updates: Record<string, string | null | undefined>,
  push = false,
): void {
  try {
    const url = new URL(window.location.href);
    for (const [key, val] of Object.entries(updates)) {
      if (val) url.searchParams.set(key, val);
      else url.searchParams.delete(key);
    }
    const next = `${url.pathname}${url.search}${url.hash}`;
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (next !== current) {
      if (push) window.history.pushState(null, "", next);
      else window.history.replaceState(null, "", next);
    }
  } catch {
    /* ignore history errors in restricted contexts */
  }
}

/** Subscribe to browser back/forward `popstate` events using a stable ref. */
export function usePopState(listener: () => void): void {
  const ref = useRef(listener);
  useEffect(() => {
    ref.current = listener;
  }, [listener]);
  useEffect(() => {
    const handler = () => ref.current();
    window.addEventListener("popstate", handler);
    return () => window.removeEventListener("popstate", handler);
  }, []);
}

/** Debounced company search against business-map issuers/directory endpoints. */
export function useCompanySearch(
  query: string,
  options?: {
    enabled?: boolean;
    debounceMs?: number;
    immediateEmpty?: boolean;
    onAuthenticated?: () => void;
    onUnauthorized?: () => void;
  },
): { rows: IssuerSuggestion[]; failed: boolean } | null {
  const enabled = options?.enabled ?? true;
  const debounceMs = options?.debounceMs ?? 160;
  const immediateEmpty = options?.immediateEmpty ?? false;
  const [result, setResult] = useState<{ query: string; rows: IssuerSuggestion[]; failed: boolean } | null>(null);
  const callbacks = useRef({ onAuthenticated: options?.onAuthenticated, onUnauthorized: options?.onUnauthorized });

  useEffect(() => {
    callbacks.current = { onAuthenticated: options?.onAuthenticated, onUnauthorized: options?.onUnauthorized };
  }, [options?.onAuthenticated, options?.onUnauthorized]);

  useEffect(() => {
    if (!enabled) return;
    const term = query.trim();
    const controller = new AbortController();
    const delay = !term && immediateEmpty ? 0 : debounceMs;
    const timer = window.setTimeout(() => {
      const reqOptions = { signal: controller.signal };
      const req = term
        ? adminApi<{ issuers: IssuerSuggestion[] }>(`business-map/issuers?${new URLSearchParams({ q: term })}`, reqOptions).then(r => r.issuers)
        : adminApi<BusinessMapDirectory>("business-map/directory?filter=on&page=1", reqOptions).then(r => r.rows);
      void req
        .then(rows => {
          if (controller.signal.aborted) return;
          setResult({ query: term, rows, failed: false });
          callbacks.current.onAuthenticated?.();
        })
        .catch(err => {
          if (controller.signal.aborted) return;
          if (isAdminUnauthorized(err)) callbacks.current.onUnauthorized?.();
          setResult({ query: term, rows: [], failed: true });
        });
    }, delay);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [enabled, query, debounceMs, immediateEmpty]);

  const trimmed = query.trim();
  return result?.query === trimmed ? { rows: result.rows, failed: result.failed } : null;
}
