import { Suspense, lazy, useCallback, useEffect, useState, type ReactNode } from "react";
import { SidebarInset, SidebarProvider } from "@/web/shared/ui/sidebar";
import { Tabs, TabsList, TabsTrigger } from "@/web/shared/ui/tabs";
import type { AiModelsTab } from "./ai-models";
import { AppSidebar } from "./app-sidebar";
import { AdminPageHeader } from "./admin-header";
import { AdminPageLoading } from "./admin-loading";
import { AdminDisclosure, CompanyEmptyPicker } from "./admin-disclosure";
import { AdminInbox, useInbox } from "./admin-messages";
import { addressTicker } from "./address-ticker";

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

type Page = { path: string; title: string; global?: true };
const PAGES: Record<Section, Page> = {
  "research-runs": { path: "/admin/research/runs", title: "研究任务", global: true },
  "research-reports": { path: "/admin/research/reports", title: "研究报告", global: true },
  "research-skills": { path: "/admin/research/skills", title: "Skills 管理", global: true },
  macro: { path: "/admin/macro", title: "宏观数据", global: true },
  industry: { path: "/admin/industry", title: "行业研究（暂未开放）", global: true },
  portfolio: { path: "/admin/portfolio", title: "持仓风控", global: true },
  stream: { path: "/admin/stream", title: "财报与动态" },
  business: { path: "/admin/business", title: "公司业务" },
  financials: { path: "/admin/financials", title: "财务数据" },
  valuation: { path: "/admin/valuation", title: "公司估值（暂未开放）" },
  company: { path: "/admin/company", title: "公司设置" },
  directory: { path: "/admin/directory", title: "公司与数据管理", global: true },
  models: { path: "/admin/models", title: "模型配置", global: true },
  messages: { path: "/admin/messages", title: "消息与运维", global: true },
};

export const THEME_KEY = "businessview-admin-theme";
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
    const raw = localStorage.getItem(RECENT_TICKERS_KEY);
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
  try { localStorage.setItem(RECENT_TICKERS_KEY, JSON.stringify(next)); } catch { /* private storage */ }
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

export function BusinessViewAdmin() {
  const [address, setAddress] = useState(fromLocation);
  const [error, setError] = useState("");
  const [light, setLight] = useState(() => !document.documentElement.classList.contains("dark"));
  const [stageRefresh, setStageRefresh] = useState(0);
  const [recentTickers, setRecentTickers] = useState<string[]>(() => recordRecentTicker(loadRecentTickers(), fromLocation().ticker));
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    try { return localStorage.getItem(SIDEBAR_KEY) !== "collapsed"; } catch { return true; }
  });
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

  function handleSidebarOpenChange(next: boolean) {
    setSidebarOpen(next);
    try { localStorage.setItem(SIDEBAR_KEY, next ? "expanded" : "collapsed"); } catch { /* private storage */ }
  }

  function toggleTheme() {
    const next = !light;
    setLight(next);
    document.documentElement.classList.toggle("dark", !next);
    document.documentElement.classList.toggle("light", next);
    try { localStorage.setItem(THEME_KEY, next ? "light" : "dark"); } catch { /* private storage */ }
  }

  const onUnauthorized = useCallback(() => setError("管理接口拒绝访问"), []);
  const onAuthenticated = useCallback(() => setError(""), []);
  const bumpStage = useCallback(() => setStageRefresh((n) => n + 1), []);
  const auth = { onUnauthorized, onAuthenticated };
  const params = new URLSearchParams(search);
  const modelsTab: AiModelsTab = section === "models" && params.get("tab") === "tools" ? "tools" : "providers";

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
      <AppValuation ticker={ticker} />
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
        selectTicker={(symbol) => {
          if (page.global) go("stream", symbol);
          else if (symbol !== ticker) go(section, symbol);
        }}
        unread={inbox?.unread ?? 0}
        light={light}
        toggleTheme={toggleTheme}
      />
      <SidebarInset className="min-w-0 bg-background" aria-label={page.title}>
        <div className="ra-shell-body min-w-0 px-4 pb-6 md:px-7 xl:px-9">
          {section !== "directory" && (
            <AdminPageHeader className="ra-shell-header" title={page.title} ticker={page.global ? undefined : ticker}>
              {section === "models" && (
                <Tabs
                  className="ml-auto shrink-0"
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
          )}
          {error && <p role="alert" className="mb-4 text-sm">{error}</p>}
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
    </SidebarProvider>
  );
}
