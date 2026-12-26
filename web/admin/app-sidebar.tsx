/// <reference types="vite/client" />
import spontraIcon from "./spontra-icon.png";
import { useState } from "react";
import { Activity, Bell, Book, BriefcaseDollar, Building, ChartLine, ChevronDown, Cpu, FileText, Globe, Grid2, Layers, Menu, Moon, Search, Settings, SidebarLeft, Sliders, Sun, TagPrice } from "reicon-react";
import { cn } from "cn";
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader, SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarRail, useSidebar } from "@/web/shared/ui/sidebar";
import { Button } from "@/web/shared/ui/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/web/shared/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/web/shared/ui/popover";
import { useCompanySearch } from "./admin-utils";
import type { Section } from "./business-view-admin";

const RESEARCH_ITEMS = [
  ["research-runs", FileText],
  ["research-reports", Book],
  ["research-skills", Sliders],
] as const;

const MARKET_ITEMS = [
  ["macro", Globe],
  ["industry", Grid2],
] as const;

const COMPANY_ITEMS = [
  ["stream", Activity],
  ["business", ChartLine],
  ["financials", Layers],
  ["valuation", TagPrice],
] as const;

const SERVICE_ITEMS = [
  ["portfolio", BriefcaseDollar],
] as const;

const SYSTEM_ITEMS = [
  ["directory", Settings],
  ["company", Building],
  ["models", Cpu],
  ["messages", Bell],
] as const;

export function AdminSidebarToggle({ mobileOnly = false }: { mobileOnly?: boolean }) {
  const { open, openMobile, isMobile, toggleSidebar } = useSidebar();
  if (mobileOnly && !isMobile) return null;
  const expanded = isMobile ? openMobile : open;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="ra-sidebar-toggle"
      aria-label="切换侧边栏"
      aria-expanded={expanded}
      title={expanded ? "收起侧边栏 (⌘B)" : "展开侧边栏 (⌘B)"}
      onClick={toggleSidebar}
    >
      {mobileOnly ? (
        <Menu size={18} strokeWidth={1.5} aria-hidden="true" />
      ) : (
        <SidebarLeft size={18} strokeWidth={1.5} aria-hidden="true" />
      )}
    </Button>
  );
}

type Props = {
  section: Section; ticker: string; pages: Record<Section, { title: string; path: string }>;
  navigate: (section: Section) => void; selectTicker: (ticker: string) => void;
  unread: number;
  light: boolean; toggleTheme: () => void;
};

export function AppSidebar({ section, ticker, pages, navigate, selectTicker, unread, light, toggleTheme }: Props) {
  const { state, isMobile, setOpenMobile } = useSidebar();
  const collapsed = !isMobile && state === "collapsed";
  const [open, setOpen] = useState(false), [query, setQuery] = useState("");
  const current = useCompanySearch(query, { enabled: open });
  const tickerQuery = ticker ? `?${new URLSearchParams({ ticker })}` : "";
  const companyPickerLabel = ticker ? `切换公司（${ticker}）` : "搜索公司";

  function renderItems(items: ReadonlyArray<readonly [Section, typeof Globe]>, label?: string) {
    return (
      <SidebarMenu className="ra-nav-list" aria-label={label}>
        {items.map(([key, Icon]) => {
          const itemLabel = key === "messages" && unread > 0
            ? `${pages[key].title} (${unread})`
            : pages[key].title;
          return (
            <SidebarMenuItem key={key}>
              <SidebarMenuButton asChild className="ra-nav-row" tooltip={itemLabel} isActive={section === key}>
                <a
                  href={pages[key].path + tickerQuery}
                  aria-current={section === key ? "page" : undefined}
                  aria-label={itemLabel}
                  onClick={(event) => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    navigate(key);
                    setOpenMobile(false);
                  }}
                >
                  <Icon size={17} strokeWidth={1.6} aria-hidden="true" />
                  <span className="group-data-[collapsible=icon]:hidden">{pages[key].title}</span>
                </a>
              </SidebarMenuButton>
              {key === "messages" && unread > 0 && (
                <SidebarMenuBadge aria-label={`${unread} 条未读`}>{unread > 99 ? "99+" : unread}</SidebarMenuBadge>
              )}
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    );
  }

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="ra-nav-header">
        <div className="flex min-w-0 items-center gap-2 group-data-[collapsible=icon]:hidden">
          <img src={spontraIcon} width="24" height="24" alt="" className="size-6 shrink-0 rounded-md" />
          <strong className="truncate text-[15px] font-semibold">Spontra</strong>
        </div>
        <AdminSidebarToggle />
      </SidebarHeader>
      <SidebarContent asChild>
        <nav className="ra-nav" aria-label="管理后台">
          <SidebarGroup className="ra-nav-group" role="group" aria-labelledby="ra-nav-research">
            <SidebarGroupLabel className="ra-nav-label" id="ra-nav-research">研究中心</SidebarGroupLabel>
            {renderItems(RESEARCH_ITEMS)}
          </SidebarGroup>
          <SidebarGroup className="ra-nav-group" role="group" aria-labelledby="ra-nav-market">
            <SidebarGroupLabel className="ra-nav-label" id="ra-nav-market">市场数据</SidebarGroupLabel>
            {renderItems(MARKET_ITEMS)}
          </SidebarGroup>
          <SidebarGroup className="ra-nav-group" role="group" aria-labelledby="ra-nav-company">
            <SidebarGroupLabel className="ra-nav-label" id="ra-nav-company">公司研究</SidebarGroupLabel>
            <Popover open={open} onOpenChange={(value) => { setOpen(value); if (!value) setQuery(""); }}>
              <PopoverTrigger asChild>
                <Button
                  variant="unstyled"
                  type="button"
                  className={cn("ra-nav-row ra-company-picker", ticker && "ra-company-picker-selected")}
                  aria-label={companyPickerLabel}
                  title={collapsed ? companyPickerLabel : undefined}
                >
                  <Search size={17} strokeWidth={1.6} aria-hidden="true" />
                  <span className="truncate group-data-[collapsible=icon]:hidden">{ticker || "搜索公司"}</span>
                  <ChevronDown size={14} strokeWidth={1.6} className="ml-auto group-data-[collapsible=icon]:hidden" aria-hidden="true" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-76 max-w-[calc(100vw-2rem)] p-0 shadow-none" align="start">
                <Command shouldFilter={false}>
                  <CommandInput aria-label="输入 Ticker 或公司名" placeholder="Ticker 或公司名" value={query} onValueChange={setQuery} />
                  <CommandList>
                    <CommandEmpty>{!current ? "搜索中…" : current.failed ? "无法读取公司目录" : "无匹配公司"}</CommandEmpty>
                    {current?.rows.map((c) => (
                      <CommandItem
                        key={c.ticker}
                        value={c.ticker}
                        onSelect={() => { selectTicker(c.ticker); setOpen(false); setQuery(""); setOpenMobile(false); }}
                      >
                        <span className="w-14 shrink-0 font-semibold">{c.ticker}</span>
                        <span className="truncate text-muted-foreground">{c.name}</span>
                      </CommandItem>
                    ))}
                  </CommandList>
                </Command>
              </PopoverContent>
            </Popover>
            {renderItems(COMPANY_ITEMS, "公司研究")}
          </SidebarGroup>
          <SidebarGroup className="ra-nav-group" role="group" aria-labelledby="ra-nav-service">
            <SidebarGroupLabel className="ra-nav-label" id="ra-nav-service">用户服务</SidebarGroupLabel>
            {renderItems(SERVICE_ITEMS)}
          </SidebarGroup>
          <SidebarGroup className="ra-nav-group" role="group" aria-labelledby="ra-nav-admin">
            <SidebarGroupLabel className="ra-nav-label" id="ra-nav-admin">系统管理</SidebarGroupLabel>
            {renderItems(SYSTEM_ITEMS)}
          </SidebarGroup>
        </nav>
      </SidebarContent>
      <SidebarFooter className="ra-nav-footer">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              className="ra-nav-row"
              tooltip={light ? "深色外观" : "浅色外观"}
              aria-label={light ? "深色外观" : "浅色外观"}
              onClick={toggleTheme}
            >
              {light ? <Moon size={17} strokeWidth={1.6} aria-hidden="true" /> : <Sun size={17} strokeWidth={1.6} aria-hidden="true" />}
              <span className="truncate group-data-[collapsible=icon]:hidden">{light ? "深色外观" : "浅色外观"}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail aria-label="切换侧边栏" title="收起或展开侧边栏" />
    </Sidebar>
  );
}
