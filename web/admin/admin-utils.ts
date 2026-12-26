import { useEffect, useRef, useState } from "react";
import type { BusinessMapDirectory, IssuerSuggestion } from "@/src/api/admin/types/business-map-admin";
import type { FlowMetric } from "@/src/foundation/financials/business-flow-contract";
import { adminApi, AdminApiError } from "./admin-api";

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

export function isAdminUnauthorized(err: unknown): boolean {
  return err instanceof AdminApiError && (err.status === 401 || err.status === 403);
}

export function getSessionStorage(): Storage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

type DateTimeFormatStyle = "ymdhm" | "mdhm";

const SHANGHAI_PARTS_FMT = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function fmtDateTime(
  value: string | null | undefined,
  options?: { format?: DateTimeFormatStyle; fallback?: string },
): string {
  const empty = options?.fallback ?? "—";
  if (!value) return empty;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return options?.fallback ?? value;
  const parts = SHANGHAI_PARTS_FMT.formatToParts(new Date(ms));
  const get = (t: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === t)?.value ?? "";
  const y = get("year");
  const mo = get("month");
  const da = get("day");
  const h = get("hour");
  const mi = get("minute");
  const date = options?.format === "mdhm" ? `${mo}/${da}` : `${y}/${mo}/${da}`;
  return `${date} ${h}:${mi}`;
}

export function fmtMoney(
  value: string | number | null | undefined,
  currency = "USD",
  options?: { locale?: string; maxFractionDigits?: number },
): string {
  if (value == null || value === "" || !Number.isFinite(Number(value))) return "—";
  const numeric = Number(value);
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
