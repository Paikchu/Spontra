import { Suspense, lazy, useCallback, useEffect, useState, type ReactNode } from "react";
import { CompanyLogo } from "@/web/shared/company-logo";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/web/shared/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/web/shared/ui/dialog";
import { SidebarInset, SidebarProvider } from "@/web/shared/ui/sidebar";
import { Tabs, TabsList, TabsTrigger } from "@/web/shared/ui/tabs";
import type { AiModelsTab } from "./ai-models";
import { AppSidebar, COMPANY_ITEMS } from "./app-sidebar";
import { AdminPageHeader } from "./admin-header";
import { AdminPageLoading } from "./admin-loading";
import { AdminDisclosure, CompanyEmptyPicker } from "./admin-disclosure";
import { AdminInbox, useInbox } from "./admin-messages";
import { addressTicker } from "./address-ticker";
import { useCompanySearch } from "./admin-utils";
import {
  authErrorMessage,
  clearAuthErrorFromUrl,
  currentReturnTo,
  fetchAuthSession,
  logoutSession,
  readAuthErrorFromUrl,
  type AuthSession,
} from "./auth-client";
import { AuthLoginGate } from "./auth-login-gate";
import { readPreference, savePreference, THEME_KEY } from "./preferences";

const ResearchRunsAdmin = lazy(() => import("./research-runs").then((m) => ({ default: m.ResearchRunsAdmin })));
const ResearchReportsAdmin = lazy(() => import("./research-reports").then((m) => ({ default: m.ResearchReportsAdmin })));
const ResearchSkillsAdmin = lazy(() => import("./research-skills").then((m) => ({ default: m.ResearchSkillsAdmin })));
const MacroAdmin = lazy(() => import("./macro-admin").then((m) => ({ default: m.MacroAdmin })));
const IndustryPlaceholder = lazy(() => import("./industry-placeholder").then((m) => ({ default: m.IndustryPlaceholder })));
const PortfolioAdmin = lazy(() => import("./portfolio-admin").then((m) => ({ default: m.PortfolioAdmin })));
const AppValuation = lazy(() => import("./valuation-stage").then((m) => ({ default: m.AppValuation })));
const AppStream = lazy(() => import("./stream-stage").then((m) => ({ default: m.AppStream })));
const AppBusiness = lazy(() => import("./business-stage").then((m) => ({ default: m.AppBusiness })));
const FinancialMaintenance = lazy(() => import("./financial-maintenance").then((m) => ({ default: m.FinancialMaintenance })));
const QuarterlyStatements = lazy(() => import("./quarterly-statements").then((m) => ({ default: m.QuarterlyStatements })));
const BusinessMapCompanies = lazy(() => import("./business-map-companies").then((m) => ({ default: m.BusinessMapCompanies })));
const AiModels = lazy(() => import("./ai-models").then((m) => ({ default: m.AiModels })));

export type Section =
  | "research-runs"
  | "research-reports"
  | "research-skills"
  | "macro"
  | "industry"
  | "portfolio"
  | "stream"
  | "business"
  | "financials"
  | "valuation"
  | "company"
  | "directory"
  | "models"
  | "messages";

type Page = { path: string; title: string; navTitle?: string; global?: true };
const PAGES: Record<Section, Page> = {
  "research-runs": { path: "/admin/research/runs", title: "研究任务", global: true },
  "research-reports": { path: "/admin/research/reports", title: "研究报告", global: true },
  "research-skills": { path: "/admin/research/skills", title: "Skills 管理", global: true },
  macro: { path: "/admin/macro", title: "宏观数据", global: true },
  industry: { path: "/admin/industry", title: "行业研究", global: true },
  portfolio: { path: "/admin/portfolio", title: "持仓风控", global: true },
  stream: { path: "/admin/stream", title: "财报与动态" },
  business: { path: "/admin/business", title: "公司业务" },
  financials: { path: "/admin/financials", title: "财务数据" },
  valuation: { path: "/admin/valuation", title: "估值与市场预期" },
  company: { path: "/admin/company", title: "公司设置" },
  directory: { path: "/admin/directory", title: "公司与数据管理", global: true },
  models: { path: "/admin/models", title: "模型配置", global: true },
  messages: { path: "/admin/messages", title: "消息与运维", global: true },
};

const QUICK_ROUTES: Section[] = [
  "research-runs",
  "research-reports",
  "research-skills",
  "macro",
  "portfolio",
  "directory",
  "models",
  "messages",
];

const SIDEBAR_KEY = "businessview-admin-sidebar";
const RECENT_TICKERS_KEY = "businessview-admin-recent-tickers";

const legacy: Record<string, Section> = {
  "/admin/business-map": "financials",
  "/admin/business-segments": "financials",
  "/admin/whitelist": "directory",
  "/admin/companies": "company",
  "/admin/l1": "stream",
  "/admin/library": "stream",
  "/admin/filings": "stream",
  "/admin/l2": "stream",
  "/admin/findings": "stream",
  "/admin/benchmark": "stream",
  "/admin/events": "stream",
};

function loadRecentTickers(): string[] {
  try {
    const raw = readPreference(RECENT_TICKERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string" && x.length > 0).slice(0, 8) : [];
  } catch {
    return [];
  }
}

function recordRecentTicker(prev: string[], symbol: string): string[] {
  if (!symbol) return prev;
  const next = [symbol, ...prev.filter((item) => item !== symbol)].slice(0, 8);
  if (next.length === prev.length && next.every((v, i) => v === prev[i])) return prev;
  savePreference(RECENT_TICKERS_KEY, JSON.stringify(next));
  return next;
}

function fromLocation() {
  const { pathname, search } = window.location;
  const path = pathname.replace(/\/$/, "");
  const ticker = addressTicker(search);
  const match = (Object.keys(PAGES) as Section[]).find((key) => PAGES[key].path === path);
  const section: Section = match ?? (legacy[path] ?? (ticker ? "stream" : "research-runs"));
  return { section, ticker, search };
}

function QuickSwitcherDialog({
  open,
  onOpenChange,
  recentTickers,
  onSelectTicker,
  onSelectSection,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  recentTickers: string[];
  onSelectTicker: (ticker: string) => void;
  onSelectSection: (section: Section) => void;
}) {
  const [query, setQuery] = useState("");
  const current = useCompanySearch(query, { enabled: open, immediateEmpty: true });
  const trimmed = query.trim().toLowerCase();
  const matchedRoutes = QUICK_ROUTES.filter((id) =>
    !trimmed || PAGES[id].title.toLowerCase().includes(trimmed) || id.includes(trimmed),
  );

  return (
    <Dialog open={open} onOpenChange={(next) => { onOpenChange(next); if (!next) setQuery(""); }}>
      <DialogContent className="overflow-hidden p-0 sm:max-w-lg max-sm:top-3 max-sm:translate-y-0 max-sm:max-h-[calc(100dvh-1.5rem)]" showCloseButton={false}>
        <DialogHeader className="sr-only">
          <DialogTitle>快速跳转</DialogTitle>
          <DialogDescription>搜索公司代码、公司名称或直接前往管理后台页面</DialogDescription>
        </DialogHeader>
        <Command shouldFilter={false}>
          <CommandInput
            aria-label="搜索公司或功能页面"
            placeholder="输入股票代码、公司名或页面名称…"
            value={query}
            onValueChange={setQuery}
          />
          <CommandList>
            <CommandEmpty>{!current ? "正在检索…" : "未找到匹配公司或页面"}</CommandEmpty>
            {!trimmed && recentTickers.length > 0 && (
              <CommandGroup heading="最近查看的公司">
                {recentTickers.slice(0, 5).map((symbol) => (
                  <CommandItem
                    key={`recent:${symbol}`}
                    value={`recent:${symbol}`}
                    onSelect={() => { onSelectTicker(symbol); onOpenChange(false); setQuery(""); }}
                  >
                    <CompanyLogo symbol={symbol} />
                    <span className="font-semibold text-foreground">{symbol}</span>
                    <span className="ml-auto text-xs text-muted-foreground">进入公司研究</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {current && current.rows.length > 0 && (
              <CommandGroup heading={trimmed ? "匹配公司" : "已开启公司"}>
                {current.rows.slice(0, 8).map((c) => (
                  <CommandItem
                    key={`co:${c.ticker}`}
                    value={`co:${c.ticker}`}
                    onSelect={() => { onSelectTicker(c.ticker); onOpenChange(false); setQuery(""); }}
                  >
                    <CompanyLogo symbol={c.ticker} />
                    <span className="w-16 shrink-0 font-semibold text-foreground">{c.ticker}</span>
                    <span className="truncate text-muted-foreground">{c.name}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {matchedRoutes.length > 0 && (
              <CommandGroup heading="页面导航">
                {matchedRoutes.map((id) => (
                  <CommandItem
                    key={`route:${id}`}
                    value={`route:${id}`}
                    onSelect={() => { onSelectSection(id); onOpenChange(false); setQuery(""); }}
                  >
                    <span className="font-medium text-foreground">{PAGES[id].title}</span>
                    <span className="ml-auto font-mono text-xs text-muted-foreground">{PAGES[id].path}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

export function BusinessViewAdmin() {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [checking, setChecking] = useState(true);
  const [authError, setAuthError] = useState(() => authErrorMessage(readAuthErrorFromUrl()));

  const checkSession = useCallback(async (signal?: AbortSignal) => {
    setChecking(true);
    try {
      const next = await fetchAuthSession(signal);
      if (!signal?.aborted) setSession(next);
    } catch (err) {
      if (!signal?.aborted) {
        setSession(null);
        setAuthError(err instanceof Error ? err.message : "无法检查登录状态。");
      }
    } finally {
      if (!signal?.aborted) setChecking(false);
    }
  }, []);

  useEffect(() => {
    clearAuthErrorFromUrl();
    const controller = new AbortController();
    fetchAuthSession(controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) setSession(next);
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setSession(null);
          setAuthError(err instanceof Error ? err.message : "无法检查登录状态。");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setChecking(false);
      });
    return () => controller.abort();
  }, []);

  const handleSignOut = useCallback(async () => {
    await logoutSession();
    setAuthError("");
    await checkSession();
  }, [checkSession]);

  const handleSessionExpired = useCallback(() => {
    setAuthError(authErrorMessage("session_expired"));
    void checkSession();
  }, [checkSession]);

  if (checking) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-background px-4">
        <AdminPageLoading />
      </main>
    );
  }

  if (!session?.authenticated || !session.user?.isAdmin) {
    return (
      <AuthLoginGate
        title="Spontra 管理后台"
        returnTo={currentReturnTo("/admin")}
        session={session}
        errorMessage={authError}
        onSignOut={handleSignOut}
        onRetry={() => {
          setAuthError("");
          void checkSession();
        }}
      />
    );
  }

  return (
    <AuthenticatedAdminWorkspace
      userEmail={session.user.email}
      onSignOut={() => void handleSignOut()}
      onSessionExpired={handleSessionExpired}
    />
  );
}

function AuthenticatedAdminWorkspace({
  userEmail,
  onSignOut,
  onSessionExpired,
}: {
  userEmail: string;
  onSignOut: () => void;
  onSessionExpired: () => void;
}) {
  const [address, setAddress] = useState(fromLocation);
  const [error, setError] = useState("");
  const [light, setLight] = useState(() => !document.documentElement.classList.contains("dark"));
  const [stageRefresh, setStageRefresh] = useState(0);
  const [recentTickers, setRecentTickers] = useState<string[]>(() => recordRecentTicker(loadRecentTickers(), fromLocation().ticker));
  const [sidebarOpen, setSidebarOpen] = useState(() => readPreference(SIDEBAR_KEY) !== "collapsed");
  const [quickOpen, setQuickOpen] = useState(false);
  const { section, ticker, search } = address;
  const page = PAGES[section];
  const { inbox, read } = useInbox();

  useEffect(() => {
    const loadAddress = () => {
      const next = fromLocation();
      setAddress(next);
      setError("");
      if (next.ticker) setRecentTickers((prev) => recordRecentTicker(prev, next.ticker));
    };
    const initial = fromLocation();
    if (window.location.pathname !== PAGES[initial.section].path || window.location.search !== initial.search) {
      window.history.replaceState(null, "", PAGES[initial.section].path + initial.search);
    }
    window.addEventListener("popstate", loadAddress);
    return () => window.removeEventListener("popstate", loadAddress);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setQuickOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    document.title = page.global || !ticker ? `${page.title} · Spontra` : `${ticker} · ${page.title} · Spontra`;
  }, [page.global, page.title, ticker]);

  function go(next: Section, symbol = ticker, params = new URLSearchParams()) {
    if (symbol && !PAGES[next].global) {
      params.set("ticker", symbol);
      setRecentTickers((prev) => recordRecentTicker(prev, symbol));
    }
    const query = params.size ? `?${params}` : "";
    const url = PAGES[next].path + query;
    if (url === window.location.pathname + window.location.search) return;
    window.history.pushState(null, "", url);
    setAddress({ section: next, ticker: symbol, search: query });
    setError("");
    window.scrollTo(0, 0);
  }

  function selectTicker(symbol: string) {
    if (page.global) go("stream", symbol);
    else if (symbol !== ticker) go(section, symbol);
  }

  function handleSidebarOpenChange(next: boolean) {
    setSidebarOpen(next);
    savePreference(SIDEBAR_KEY, next ? "expanded" : "collapsed");
  }

  function toggleTheme() {
    const next = !light;
    setLight(next);
    document.documentElement.classList.toggle("dark", !next);
    document.documentElement.classList.toggle("light", next);
    savePreference(THEME_KEY, next ? "light" : "dark");
  }

  const onUnauthorized = useCallback(() => {
    setError("登录会话已过期或未授权，请重新登录。");
    onSessionExpired();
  }, [onSessionExpired]);
  const onAuthenticated = useCallback(() => setError(""), []);
  const bumpStage = useCallback(() => setStageRefresh((n) => n + 1), []);
  const auth = { onUnauthorized, onAuthenticated };
  const params = new URLSearchParams(search);
  const modelsTab: AiModelsTab = section === "models" && params.get("tab") === "tools" ? "tools" : "providers";
  const showCompanyRibbon = !page.global && Boolean(ticker);

  function setModelsTab(next: AiModelsTab) {
    const nextParams = new URLSearchParams(search);
    if (next === "tools") nextParams.set("tab", "tools");
    else nextParams.delete("tab");
    const nextQuery = nextParams.size ? `?${nextParams}` : "";
    const nextUrl = PAGES.models.path + nextQuery;
    if (nextUrl === window.location.pathname + window.location.search) return;
    window.history.pushState(null, "", nextUrl);
    setAddress((prev) => ({ ...prev, search: nextQuery }));
  }

  let content: ReactNode = null;
  if (page.global || ticker) {
    content = section === "research-runs" ? (
      <ResearchRunsAdmin
        {...auth}
        initialRunId={params.get("runId")}
        onOpenPublication={(pubId) => go("research-reports", ticker, new URLSearchParams({ publicationId: pubId }))}
      />
    ) : section === "research-reports" ? (
      <ResearchReportsAdmin
        {...auth}
        initialPublicationId={params.get("publicationId")}
        onOpenRun={(runId) => go("research-runs", ticker, new URLSearchParams({ runId }))}
      />
    ) : section === "research-skills" ? (
      <ResearchSkillsAdmin {...auth} />
    ) : section === "macro" ? (
      <MacroAdmin {...auth} onMutated={bumpStage} />
    ) : section === "industry" ? (
      <IndustryPlaceholder />
    ) : section === "portfolio" ? (
      <PortfolioAdmin {...auth} onOpenCompany={(symbol) => go("stream", symbol)} />
    ) : section === "valuation" ? (
      <AppValuation
        key={ticker}
        ticker={ticker}
        onOpenRun={(runId) => go("research-runs", ticker, new URLSearchParams({ runId }))}
        onUnauthorized={onUnauthorized}
      />
    ) : section === "stream" ? (
      <AppStream
        ticker={ticker}
        refreshKey={stageRefresh}
        onOpenRun={(runId) => go("research-runs", ticker, new URLSearchParams({ runId }))}
        onUnauthorized={onUnauthorized}
      />
    ) : section === "business" ? (
      <AppBusiness
        ticker={ticker}
        refreshKey={stageRefresh}
        onOpenRun={(runId) => go("research-runs", ticker, new URLSearchParams({ runId }))}
        onUnauthorized={onUnauthorized}
      />
    ) : section === "financials" ? (
      <QuarterlyStatements ticker={ticker} onUnauthorized={onUnauthorized} />
    ) : section === "company" ? (
      <div className="flex min-w-0 flex-col gap-6">
        <BusinessMapCompanies {...auth} companyTicker={ticker} />
        <AdminDisclosure label="财务数据管理">
          <FinancialMaintenance {...auth} onMutated={bumpStage} companyTicker={ticker} />
        </AdminDisclosure>
      </div>
    ) : section === "directory" ? (
      <BusinessMapCompanies {...auth} onOpenCompany={(symbol) => go("stream", symbol)} />
    ) : section === "models" ? (
      <AiModels {...auth} activeTab={modelsTab} />
    ) : (
      <AdminInbox inbox={inbox} read={read} onOpen={(symbol) => go("company", symbol)} />
    );
  }

  return (
    <SidebarProvider className="report-admin bg-background text-foreground" open={sidebarOpen} onOpenChange={handleSidebarOpenChange} persistState={false}>
      <AppSidebar
        section={section}
        ticker={ticker}
        pages={PAGES}
        navigate={(next) => go(next)}
        selectTicker={selectTicker}
        unread={inbox?.unread ?? 0}
        light={light}
        toggleTheme={toggleTheme}
        userEmail={userEmail}
        onSignOut={onSignOut}
      />
      <SidebarInset className="min-w-0 bg-background" aria-label={page.title}>
        <div className="ra-shell-body min-w-0 px-4 pb-8 md:px-7 xl:px-9">
          <AdminPageHeader
            className="ra-shell-header"
            title={page.title}
            ticker={page.global ? undefined : ticker}
            hasRibbon={showCompanyRibbon}
            onPickCompany={!page.global && ticker ? () => setQuickOpen(true) : undefined}
            onOpenQuickSwitcher={() => setQuickOpen(true)}
          >
            {section === "models" && (
              <Tabs
                className="shrink-0"
                value={modelsTab}
                onValueChange={(value) => setModelsTab(value === "tools" ? "tools" : "providers")}
              >
                <TabsList aria-label="模型配置视图切换">
                  <TabsTrigger value="providers">供应商</TabsTrigger>
                  <TabsTrigger value="tools">按功能</TabsTrigger>
                </TabsList>
              </Tabs>
            )}
          </AdminPageHeader>

          {showCompanyRibbon && (
            <nav className="ra-company-ribbon" aria-label={`${ticker} 研究维度切换`}>
              {COMPANY_ITEMS.map(([key, Icon]) => {
                const targetPath = `${PAGES[key].path}?${new URLSearchParams({ ticker })}`;
                return (
                  <a
                    key={key}
                    href={targetPath}
                    className="ra-company-ribbon-tab"
                    aria-current={section === key ? "page" : undefined}
                    onClick={(event) => {
                      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                      event.preventDefault();
                      go(key, ticker);
                    }}
                  >
                    <Icon size={14} strokeWidth={1.6} aria-hidden="true" />
                    <span>{PAGES[key].title}</span>
                  </a>
                );
              })}
            </nav>
          )}

          {error && <p role="alert" className="ra-error ra-error-banner">{error}</p>}
          <div key={`${section}:${page.global ? "" : ticker}`} className="ra-main" data-section={section}>
            <Suspense fallback={<AdminPageLoading />}>
              {content ?? (
                <CompanyEmptyPicker
                  sectionTitle={page.title}
                  recentTickers={recentTickers}
                  onSelect={(symbol) => go(section, symbol)}
                  {...auth}
                />
              )}
            </Suspense>
          </div>
        </div>
      </SidebarInset>
      <QuickSwitcherDialog
        open={quickOpen}
        onOpenChange={setQuickOpen}
        recentTickers={recentTickers}
        onSelectTicker={selectTicker}
        onSelectSection={(next) => go(next)}
      />
    </SidebarProvider>
  );
}
