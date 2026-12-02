import { useEffect, useRef, useState, type ReactNode } from "react";
import { Search } from "reicon-react";
import { Input } from "@/web/shared/ui/input";
import type { BusinessMapDirectory, IssuerSuggestion } from "@/src/api/admin/types/business-map-admin";
import { adminApi, AdminApiError } from "./admin-api";
import "./valuation-stage.css";

/** Lazy-mounted disclosure section for admin panels below public stages. */
export function AdminDisclosure({
  label,
  defaultOpen = false,
  badge,
  className = "",
  children,
}: {
  label: string;
  defaultOpen?: boolean;
  badge?: string;
  className?: string;
  children: ReactNode;
}) {
  const [toggled, setToggled] = useState<boolean | null>(null);
  const [mounted, setMounted] = useState(defaultOpen);
  const isOpen = toggled ?? defaultOpen;
  const isMounted = mounted || isOpen;

  return (
    <details
      className={`val-disclosure min-w-0 ${className}`.trim()}
      open={isOpen}
      onToggle={event => {
        const next = event.currentTarget.open;
        setToggled(next);
        if (next) setMounted(true);
      }}
    >
      <summary>
        <span className="val-disclosure-label flex items-center gap-2">
          <span>{label}</span>
          {badge && <span className="val-badge" data-tone="neutral">{badge}</span>}
        </span>
      </summary>
      {isMounted && <div className="val-disclosure-body">{children}</div>}
    </details>
  );
}

/** Inline company selector shown on company-scoped sections before a ticker is chosen. */
export function CompanyEmptyPicker({
  sectionTitle,
  recentTickers,
  onSelect,
  onUnauthorized,
  onAuthenticated,
}: {
  sectionTitle: string;
  recentTickers: string[];
  onSelect: (ticker: string) => void;
  onUnauthorized?: () => void;
  onAuthenticated?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ query: string; rows: IssuerSuggestion[]; failed: boolean } | null>(null);
  const callbacks = useRef({ onUnauthorized, onAuthenticated });

  useEffect(() => {
    callbacks.current = { onUnauthorized, onAuthenticated };
  }, [onUnauthorized, onAuthenticated]);

  useEffect(() => {
    const term = query.trim();
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const options = { signal: controller.signal };
      const req = term
        ? adminApi<{ issuers: IssuerSuggestion[] }>(`business-map/issuers?${new URLSearchParams({ q: term })}`, options).then(r => r.issuers)
        : adminApi<BusinessMapDirectory>("business-map/directory?filter=on&page=1", options).then(r => r.rows);
      void req
        .then(rows => {
          if (controller.signal.aborted) return;
          setResult({ query: term, rows, failed: false });
          callbacks.current.onAuthenticated?.();
        })
        .catch(err => {
          if (controller.signal.aborted) return;
          if (err instanceof AdminApiError && (err.status === 401 || err.status === 403)) {
            callbacks.current.onUnauthorized?.();
          }
          setResult({ query: term, rows: [], failed: true });
        });
    }, term ? 160 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  const trimmedQuery = query.trim();
  const current = result?.query === trimmedQuery ? result : null;

  return (
    <section className="flex max-w-3xl flex-col gap-5 rounded-lg border bg-card p-6" aria-label={`选择公司以查看${sectionTitle}`}>
      <div className="space-y-1">
        <h2 className="text-base font-semibold text-foreground">请选择公司以查看「{sectionTitle}」</h2>
        <p className="text-sm text-muted-foreground">可以从最近访问或已开启公司中选择，或直接按代码/名称搜索。</p>
      </div>

      {recentTickers.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">最近访问</span>
          {recentTickers.map(symbol => (
            <button
              key={symbol}
              type="button"
              onClick={() => onSelect(symbol)}
              className="rounded-full border bg-secondary/40 px-3 py-1 font-mono text-xs font-semibold text-foreground transition-colors hover:bg-secondary"
            >
              {symbol}
            </button>
          ))}
        </div>
      )}

      <div className="relative">
        <Search size={16} strokeWidth={1.5} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="输入 Ticker 或公司名快速切换…"
          aria-label="搜索公司 Ticker 或公司名"
          className="pl-9"
        />
      </div>

      {!current ? (
        <p className="text-sm text-muted-foreground" role="status">正在加载公司列表…</p>
      ) : current.failed ? (
        <p className="text-sm text-destructive" role="alert">无法读取公司目录，请检查管理认证状态。</p>
      ) : current.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground" role="status">未找到匹配的公司。</p>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {current.rows.slice(0, 18).map(company => (
            <button
              key={company.ticker}
              type="button"
              onClick={() => onSelect(company.ticker)}
              className="flex min-w-0 flex-col gap-0.5 rounded-md border bg-background px-3 py-2.5 text-left transition-colors hover:bg-muted/60"
            >
              <span className="font-mono text-sm font-semibold text-foreground">{company.ticker}</span>
              <span className="truncate text-xs text-muted-foreground">{company.name}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
