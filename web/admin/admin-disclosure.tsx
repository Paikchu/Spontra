import { useState, type ReactNode } from "react";
import { Search } from "reicon-react";
import { Input } from "@/web/shared/ui/input";
import { useCompanySearch } from "./admin-utils";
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
          {badge && <span className="text-xs font-normal text-muted-foreground">{badge}</span>}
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
  const current = useCompanySearch(query, { immediateEmpty: true, onAuthenticated, onUnauthorized });

  return (
    <section className="flex max-w-3xl flex-col gap-5" aria-label={`选择公司以查看${sectionTitle}`}>
      {recentTickers.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {recentTickers.map(symbol => (
            <button
              key={symbol}
              type="button"
              onClick={() => onSelect(symbol)}
              className="font-mono text-xs font-semibold text-muted-foreground transition-colors hover:text-foreground"
            >
              {symbol}
            </button>
          ))}
        </div>
      )}

      <div className="relative max-w-sm">
        <Search size={16} strokeWidth={1.5} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="搜索 Ticker 或公司名"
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
        <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
          {current.rows.slice(0, 18).map(company => (
            <button
              key={company.ticker}
              type="button"
              onClick={() => onSelect(company.ticker)}
              className="-mx-2 flex min-w-0 flex-col gap-0.5 rounded-sm px-2 py-2 text-left transition-colors hover:bg-muted/50"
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
