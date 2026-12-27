import { useState, type ReactNode } from "react";
import { Search } from "reicon-react";
import { CompanyLogo } from "@/web/shared/company-logo";
import { Input } from "@/web/shared/ui/input";
import { useCompanySearch } from "./admin-utils";
import "./admin-disclosure.css";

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
          {badge && <span className="text-xs font-normal text-muted-foreground">{badge}</span>}
        </span>
      </summary>
      {isMounted && <div className="val-disclosure-body">{children}</div>}
    </details>
  );
}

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
  const current = useCompanySearch(query, { immediateEmpty: true, onAuthenticated, onUnauthorized });

  return (
    <section className="flex max-w-4xl flex-col gap-6 pt-2" aria-label={`选择公司以查看${sectionTitle}`}>
      <div className="space-y-1">
        <h2 className="text-base font-semibold text-foreground">选择公司以查看{sectionTitle}</h2>
        <p className="text-[13px] text-muted-foreground">输入股票代码或公司名称，或随时按 ⌘K 快速切换。</p>
      </div>

      <div className="relative max-w-md">
        <Search size={15} strokeWidth={1.6} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="搜索代码或公司名…"
          aria-label="搜索公司代码或公司名"
          className="pl-9"
        />
      </div>

      {recentTickers.length > 0 && (
        <div className="flex flex-col gap-2">
          <div className="text-xs font-medium text-muted-foreground">最近查看</div>
          <div className="flex flex-wrap items-center gap-2">
            {recentTickers.map(symbol => (
              <button
                key={symbol}
                type="button"
                onClick={() => onSelect(symbol)}
                className="inline-flex h-8 items-center gap-2 rounded-[var(--sp-radius-sm)] border border-border bg-card px-2.5 text-[13px] font-semibold text-foreground transition-[border-color,background-color] duration-150 hover:border-[var(--line-strong)] hover:bg-muted/60"
              >
                <CompanyLogo symbol={symbol} />
                <span>{symbol}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {!current ? (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" role="status" aria-label="正在加载公司列表">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="h-14 rounded-[var(--sp-radius-sm)] border border-border bg-card p-3">
              <span className="ra-skeleton-block h-3.5 w-16" />
              <span className="ra-skeleton-block mt-2 h-3 w-36" />
            </div>
          ))}
        </div>
      ) : current.failed ? (
        <p className="ra-error ra-error-banner" role="alert">无法读取公司目录，请检查管理认证状态。</p>
      ) : current.rows.length === 0 ? (
        <p className="text-[13px] text-muted-foreground" role="status">未找到匹配的公司。</p>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="text-xs font-medium text-muted-foreground">{query.trim() ? "搜索结果" : "已开启公司"}</div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {current.rows.slice(0, 18).map(company => (
              <button
                key={company.ticker}
                type="button"
                onClick={() => onSelect(company.ticker)}
                className="flex min-w-0 items-center gap-3 rounded-[var(--sp-radius-sm)] border border-border bg-card px-3 py-2.5 text-left transition-[border-color,background-color] duration-150 hover:border-[var(--line-strong)] hover:bg-muted/50"
              >
                <CompanyLogo symbol={company.ticker} />
                <div className="flex min-w-0 flex-col">
                  <span className="text-[13px] font-semibold text-foreground">{company.ticker}</span>
                  <span className="truncate text-xs text-muted-foreground">{company.name}</span>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
