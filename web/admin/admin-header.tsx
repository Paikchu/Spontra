import type { ReactNode } from "react";
import { cn } from "cn";
import { AdminSidebarToggle } from "./app-sidebar";

export function AdminPageHeader({ title, ticker, className, children }: {
  title: string;
  ticker?: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <header className={cn("ra-admin-header", className)}>
      <AdminSidebarToggle mobileOnly />
      <h1 className="ra-page-title">
        {title}
        {ticker && <> <span className="ra-page-ticker">{ticker}</span></>}
      </h1>
      {children}
    </header>
  );
}
