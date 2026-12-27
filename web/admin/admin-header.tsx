import type { ReactNode } from "react";
import { ChevronDown, Search } from "reicon-react";
import { cn } from "cn";
import { CompanyLogo } from "@/web/shared/company-logo";
import { AdminSidebarToggle } from "./app-sidebar";

export function AdminPageHeader({
  title,
  ticker,
  onPickCompany,
  onOpenQuickSwitcher,
  hasRibbon = false,
  className,
  children,
}: {
  title: string;
  ticker?: string;
  onPickCompany?: () => void;
  onOpenQuickSwitcher?: () => void;
  hasRibbon?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <header className={cn("ra-admin-header", className)} data-has-ribbon={hasRibbon || undefined}>
      <AdminSidebarToggle mobileOnly />
      <h1 className="ra-page-title">
        <span className="truncate">{title}</span>
        {ticker && (
          onPickCompany ? (
            <button
              type="button"
              className="ra-page-ticker-btn"
              onClick={onPickCompany}
              aria-label={`当前公司 ${ticker}，点击切换公司`}
              title="切换公司 (⌘K)"
            >
              <CompanyLogo symbol={ticker} />
              <span>{ticker}</span>
              <ChevronDown size={13} strokeWidth={1.6} className="text-muted-foreground" aria-hidden="true" />
            </button>
          ) : (
            <span className="ra-page-ticker-btn">
              <CompanyLogo symbol={ticker} />
              <span>{ticker}</span>
            </span>
          )
        )}
      </h1>
      <div className="ml-auto flex min-w-0 items-center gap-2">
        {children}
        {onOpenQuickSwitcher && (
          <button
            type="button"
            className="ra-quick-trigger"
            onClick={onOpenQuickSwitcher}
            aria-label="快速跳转页面或公司"
            title="快速跳转页面或公司 (⌘K)"
          >
            <Search size={15} strokeWidth={1.6} aria-hidden="true" />
            <span className="ra-quick-label">跳转…</span>
            <kbd className="ra-kbd">⌘K</kbd>
          </button>
        )}
      </div>
    </header>
  );
}
