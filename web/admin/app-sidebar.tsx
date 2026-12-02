/// <reference types="vite/client" />
import spontraIcon from "./spontra-icon.png";
import { useEffect, useState } from "react";
import { Activity, Bell, Building, CalendarDate, ChartLine, CheckListSquare, Coins, Cpu, FolderFiles, Globe, Grid2, Menu, Moon, Search, Settings, SidebarLeft, Sun, TagPrice } from "reicon-react";
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader, SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarRail, SidebarSeparator, useSidebar } from "@/web/shared/ui/sidebar";
import { Button } from "@/web/shared/ui/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/web/shared/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/web/shared/ui/popover";
import type { BusinessMapDirectory, IssuerSuggestion } from "@/src/api/admin/types/business-map-admin";
import { adminApi } from "./admin-api";
import type { Section } from "./business-view-admin";

const MARKET_ITEMS = [
  ["macro", Globe],
  ["industry", Grid2],
  ["capitalFlow", Coins],
] as const;

const COMPANY_TABS = [
  ["valuation", TagPrice],
  ["stream", Activity],
  ["business", ChartLine],
  ["events", CalendarDate],
] as const;

const COMPANY_TOOLS = [
  ["company", Building],
  ["l1", FolderFiles],
  ["benchmark", CheckListSquare],
] as const;

const GLOBAL_ITEMS = [
  ["directory", Settings],
  ["models", Cpu],
  ["messages", Bell],
] as const;

export function AdminSidebarToggle() {
  const { open, openMobile, isMobile, toggleSidebar } = useSidebar();
  const expanded = isMobile ? openMobile : open;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="size-8 shrink-0"
      aria-label="切换侧边栏"
      aria-expanded={expanded}
      title={expanded ? "收起侧边栏 (⌘B)" : "展开侧边栏 (⌘B)"}
      onClick={toggleSidebar}
    >
      {isMobile ? (
        <Menu size={18} strokeWidth={1.5} aria-hidden="true" />
      ) : (
        <SidebarLeft size={18} strokeWidth={1.5} aria-hidden="true" />
      )}
    </Button>
  );
}

type Props = {
  section: Section; ticker: string; pages: Record<Section, { title: string }>;
  navigate: (section: Section) => void; selectTicker: (ticker: string) => void;
  unread: number; light: boolean; toggleTheme: () => void;
};

export function AppSidebar({ section, ticker, pages, navigate, selectTicker, unread, light, toggleTheme }: Props) {
  const { state, isMobile, setOpenMobile } = useSidebar();
  const collapsed = !isMobile && state === "collapsed";
  const [open, setOpen] = useState(false), [query, setQuery] = useState("");
  const [result, setResult] = useState<{ query: string; rows: IssuerSuggestion[]; failed: boolean }>();
  useEffect(() => {
    if (!open) return;
    const term = query.trim();
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const options = { signal: controller.signal };
      const rows = term ? adminApi<{ issuers: IssuerSuggestion[] }>(`business-map/issuers?${new URLSearchParams({ q: term })}`, options).then(x => x.issuers)
        : adminApi<BusinessMapDirectory>("business-map/directory?filter=on&page=1", options).then(x => x.rows);
      void rows.then(rows => { if (!controller.signal.aborted) setResult({ query: term, rows, failed: false }); })
        .catch(() => { if (!controller.signal.aborted) setResult({ query: term, rows: [], failed: true }); });
    }, 160);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [open, query]);
  const current = result?.query === query.trim() ? result : null;

  function renderItems(items: ReadonlyArray<readonly [Section, typeof Globe]>) {
    return <SidebarMenu className="gap-1">
      {items.map(([key, Icon]) => <SidebarMenuItem key={key}>
        <SidebarMenuButton className="h-9 rounded-lg text-sm" isActive={section === key} aria-current={section === key ? "page" : undefined} onClick={() => { navigate(key); setOpenMobile(false); }}>
          <span className="grid size-6 shrink-0 place-items-center"><Icon size={18} strokeWidth={1.5} aria-hidden="true"/></span><span>{pages[key].title}</span>
        </SidebarMenuButton>
        {key === "messages" && unread > 0 && <SidebarMenuBadge aria-label={`${unread} 条未读`}>{unread > 99 ? "99+" : unread}</SidebarMenuBadge>}
        {key === "events" && <SidebarMenuBadge className="text-[11px] font-normal text-muted-foreground">规划</SidebarMenuBadge>}
      </SidebarMenuItem>)}
    </SidebarMenu>;
  }

  return <Sidebar collapsible="offcanvas">
    <SidebarHeader className="px-4 pt-6 pb-2" inert={collapsed}>
      <div className="flex items-center gap-3"><img src={spontraIcon} width="32" height="32" alt="" className="size-8 rounded-lg"/><strong className="text-lg font-semibold">Spontra</strong></div>
    </SidebarHeader>
    <SidebarContent asChild>
      <nav className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto px-2 group-data-[collapsible=icon]:overflow-hidden" aria-label="管理后台" inert={collapsed}>
        <SidebarGroup>
          <SidebarGroupLabel className="text-sm!">市场</SidebarGroupLabel>
          {renderItems(MARKET_ITEMS)}
        </SidebarGroup>
        <SidebarSeparator />
        <SidebarGroup className="gap-2">
          <Popover open={open} onOpenChange={value => { setOpen(value); if (!value) setQuery(""); }}>
            <PopoverTrigger asChild><Button variant="outline" className="w-full justify-start gap-2 rounded-lg" aria-label="搜索股票代码">
              <span className="grid size-6 place-items-center"><Search size={18} strokeWidth={1.5} aria-hidden="true"/></span>{ticker || "搜索公司"}
            </Button></PopoverTrigger>
            <PopoverContent className="w-76 max-w-[calc(100vw-2rem)] p-0 shadow-none" align="start">
              <Command shouldFilter={false}>
                <CommandInput aria-label="输入 Ticker 或公司名" placeholder="Ticker 或公司名" value={query} onValueChange={setQuery}/>
                <CommandList>
                  <CommandEmpty>{!current ? "搜索中…" : current.failed ? "无法读取公司目录" : "无匹配公司"}</CommandEmpty>
                  {current?.rows.map(c => <CommandItem key={c.ticker} value={c.ticker} onSelect={() => { selectTicker(c.ticker); setOpen(false); setQuery(""); setOpenMobile(false); }}>
                    <span className="w-14 shrink-0 font-semibold">{c.ticker}</span><span className="truncate text-muted-foreground">{c.name}</span>
                  </CommandItem>)}
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
          {renderItems(COMPANY_TABS)}
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel className="text-sm!">公司工具</SidebarGroupLabel>
          {renderItems(COMPANY_TOOLS)}
        </SidebarGroup>
        <SidebarGroup className="mt-auto">
          <SidebarGroupLabel className="text-sm!">全局管理</SidebarGroupLabel>
          {renderItems(GLOBAL_ITEMS)}
        </SidebarGroup>
      </nav>
    </SidebarContent>
    <SidebarFooter className="px-4 pb-4" inert={collapsed}>
      <Button variant="ghost" className="justify-start" onClick={toggleTheme}>
        <span className="grid size-6 place-items-center">{light ? <Moon size={18} strokeWidth={1.5} aria-hidden="true"/> : <Sun size={18} strokeWidth={1.5} aria-hidden="true"/>}</span>{light ? "深色外观" : "浅色外观"}
      </Button>
    </SidebarFooter>
    <SidebarRail aria-label="切换侧边栏" title="收起或展开侧边栏" />
  </Sidebar>;
}
