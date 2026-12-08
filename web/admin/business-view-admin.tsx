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

const AppMacro = lazy(() => import("./macro-stage").then(m => ({ default: m.AppMacro })));
const MacroAdmin = lazy(() => import("./macro-admin").then(m => ({ default: m.MacroAdmin })));
const AppIndustry = lazy(() => import("./industry-stage").then(m => ({ default: m.AppIndustry })));
const IndustryAdmin = lazy(() => import("./industry-admin").then(m => ({ default: m.IndustryAdmin })));
const AppCapitalFlow = lazy(() => import("./capital-flow-stage").then(m => ({ default: m.AppCapitalFlow })));
const CapitalFlowAdmin = lazy(() => import("./capital-flow-admin").then(m => ({ default: m.CapitalFlowAdmin })));
const PortfolioAdmin = lazy(() => import("./portfolio-admin").then(m => ({ default: m.PortfolioAdmin })));
const AppValuation = lazy(() => import("./valuation-stage").then(m => ({ default: m.AppValuation })));
const ValuationInputs = lazy(() => import("./valuation-inputs").then(m => ({ default: m.ValuationInputs })));
const AiKindPanel = lazy(() => import("./ai-runs").then(m => ({ default: m.AiKindPanel })));
const TranslationsPanel = lazy(() => import("./translations").then(m => ({ default: m.TranslationsPanel })));
const AppStream = lazy(() => import("./stream-stage").then(m => ({ default: m.AppStream })));
const AppStatements = lazy(() => import("./statements-stage").then(m => ({ default: m.AppStatements })));
const AppBusiness = lazy(() => import("./business-stage").then(m => ({ default: m.AppBusiness })));
const AppEvents = lazy(() => import("./stream-stage").then(m => ({ default: m.AppEvents })));
const FinancialMaintenance = lazy(() => import("./financial-maintenance").then(m => ({ default: m.FinancialMaintenance })));
const CompanyReports = lazy(() => import("./company-reports").then(m => ({ default: m.CompanyReports })));
const BusinessSegments = lazy(() => import("./business-segments").then(m => ({ default: m.BusinessSegments })));
const BusinessMapCompanies = lazy(() => import("./business-map-companies").then(m => ({ default: m.BusinessMapCompanies })));
const FilingMaterials = lazy(() => import("./filing-materials").then(m => ({ default: m.FilingMaterials })));
const AiModels = lazy(() => import("./ai-models").then(m => ({ default: m.AiModels })));

export type Section =
  | "macro"
  | "industry"
  | "capitalFlow"
  | "portfolio"
  | "valuation"
  | "stream"
  | "business"
  | "events"
  | "company"
  | "l1"
  | "directory"
  | "models"
  | "messages";
type Page = { path: string; title: string; global?: true };
const PAGES: Record<Section, Page> = {
  macro: { path: "/admin/macro", title: "宏观", global: true },
  industry: { path: "/admin/industry", title: "行业", global: true },
  capitalFlow: { path: "/admin/capital-flow", title: "资金面", global: true },
  portfolio: { path: "/admin/portfolio", title: "持仓风控", global: true },
  valuation: { path: "/admin/valuation", title: "估值" },
  stream: { path: "/admin/stream", title: "动态" },
  business: { path: "/admin/business", title: "业务地图" },
  events: { path: "/admin/events", title: "事件流" },
  company: { path: "/admin/company", title: "公司设置" },
  l1: { path: "/admin/l1", title: "原始文件" },
  directory: { path: "/admin/directory", title: "数据与生成", global: true },
  models: { path: "/admin/models", title: "模型配置", global: true },
  messages: { path: "/admin/messages", title: "消息与运维", global: true },
};
export const THEME_KEY = "businessview-admin-theme";
const SIDEBAR_KEY = "businessview-admin-sidebar";
const RECENT_TICKERS_KEY = "businessview-admin-recent-tickers";
const legacy: Record<string, Section> = {
  "/admin/business-map": "company",
  "/admin/whitelist": "directory",
  "/admin/companies": "company",
  "/admin/library": "l1",
  "/admin/filings": "l1",
  "/admin/l2": "l1",
  "/admin/findings": "valuation",
  "/admin/financials": "stream",
  "/admin/benchmark": "stream",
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
  const next = [symbol, ...prev.filter(item => item !== symbol)].slice(0, 8);
  if (next.length === prev.length && next.every((v, i) => v === prev[i])) return prev;
  try { localStorage.setItem(RECENT_TICKERS_KEY, JSON.stringify(next)); } catch { /* private storage */ }
  return next;
}

function fromLocation() {
  const { pathname, search } = window.location;
  const path = pathname.replace(/\/$/, "");
  const ticker = addressTicker(search);
  const match = (Object.keys(PAGES) as Section[]).find(key => PAGES[key].path === path);
  const section: Section = match ?? (path === "/admin/ai"
    ? new URLSearchParams(search).get("kind") === "valuation" ? "valuation" : "business"
    : legacy[path] ?? (ticker ? "valuation" : "macro"));
  let normalizedSearch = search;
  if (path === "/admin/financials") {
    const params = new URLSearchParams(search);
    if (!params.get("tab")) params.set("tab", "statements");
    normalizedSearch = params.size ? `?${params}` : "";
  } else if (path === "/admin/benchmark") {
    const params = new URLSearchParams(search);
    if (!params.get("benchmark")) params.set("benchmark", "1");
    normalizedSearch = params.size ? `?${params}` : "";
  }
  return { section, ticker, search: normalizedSearch };
}

export function BusinessViewAdmin() {
  const [address, setAddress] = useState(fromLocation), [error, setError] = useState("");
  const [light, setLight] = useState(() => !document.documentElement.classList.contains("dark"));
  const [stageRefresh, setStageRefresh] = useState(0);
  const [recentTickers, setRecentTickers] = useState<string[]>(() => recordRecentTicker(loadRecentTickers(), fromLocation().ticker));
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    try { return localStorage.getItem(SIDEBAR_KEY) !== "collapsed"; } catch { return true; }
  });
  const { section, ticker, search } = address, page = PAGES[section];
  const { inbox, read } = useInbox(true);
  useEffect(() => {
    const loadAddress = () => {
      const next = fromLocation();
      setAddress(next);
      setError("");
      if (next.ticker) setRecentTickers(prev => recordRecentTicker(prev, next.ticker));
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
    if (symbol) {
      params.set("ticker", symbol);
      setRecentTickers(prev => recordRecentTicker(prev, symbol));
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
  const bumpStage = useCallback(() => setStageRefresh(n => n + 1), []);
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
    content = section === "macro" ? <AppMacro refreshKey={stageRefresh}><MacroAdmin {...auth} onMutated={bumpStage}/></AppMacro>
      : section === "industry" ? <AppIndustry refreshKey={stageRefresh}><IndustryAdmin {...auth} onMutated={bumpStage}/></AppIndustry>
      : section === "capitalFlow" ? <AppCapitalFlow refreshKey={stageRefresh} onOpenCompany={symbol => go("valuation", symbol)}><CapitalFlowAdmin {...auth} onMutated={bumpStage}/></AppCapitalFlow>
      : section === "portfolio" ? <PortfolioAdmin {...auth} onOpenCompany={symbol => go("valuation", symbol)}/>
      : section === "valuation" ? <AppValuation ticker={ticker} refreshKey={stageRefresh} {...auth} onOpenMacro={() => go("macro")}>
        <div className="flex flex-col gap-6">
          <ValuationInputs ticker={ticker} {...auth} onMutated={bumpStage}/>
          <AiKindPanel ticker={ticker} kind="valuation" {...auth} onMutated={bumpStage}/>
          <AdminDisclosure label="中文译文"><TranslationsPanel ticker={ticker} {...auth}/></AdminDisclosure>
        </div>
      </AppValuation>
      : section === "stream" ? <AppStream
        ticker={ticker}
        refreshKey={stageRefresh}
        initialTab={params.get("tab") === "statements" ? "statements" : "all"}
        statements={<AppStatements ticker={ticker} refreshKey={stageRefresh}><FinancialMaintenance {...auth} onMutated={bumpStage} companyTicker={ticker}/></AppStatements>}
        onUnauthorized={onUnauthorized}
      >
        <AdminDisclosure label="财报发布管理"><CompanyReports ticker={ticker} {...auth} onMutated={bumpStage}/></AdminDisclosure>
      </AppStream>
      : section === "business" ? <AppBusiness ticker={ticker} refreshKey={stageRefresh} onUnauthorized={onUnauthorized}><BusinessSegments {...auth} onMutated={bumpStage} companyTicker={ticker}/></AppBusiness>
      : section === "events" ? <AppEvents ticker={ticker} onOpenStream={() => go("stream")}/>
      : section === "company" ? <BusinessMapCompanies {...auth} companyTicker={ticker}/>
      : section === "l1" ? <FilingMaterials {...auth} title={page.title} ticker={ticker} accession={params.get("accession") ?? ""} source={params.get("source") ?? undefined}/>
      : section === "directory" ? <BusinessMapCompanies {...auth} onOpenCompany={symbol => go("company", symbol)}/>
      : section === "models" ? <AiModels {...auth} activeTab={modelsTab}/>
      : <AdminInbox inbox={inbox} read={read} onOpen={symbol => go("company", symbol)} onOpenMarket={target => go(target)}/>;
  }
  const badgeCount = (inbox?.unread ?? 0) + (inbox?.marketAlerts?.length ?? 0);
  return <SidebarProvider className="report-admin bg-background text-foreground" open={sidebarOpen} onOpenChange={handleSidebarOpenChange} persistState={false}>
    <AppSidebar
      section={section}
      ticker={ticker}
      pages={PAGES}
      navigate={next => {
        if (section !== next) {
          go(next);
          return;
        }
        if (next === "valuation") {
          const currentParams = new URLSearchParams(window.location.search);
          if (currentParams.has("version") || currentParams.has("panel")) {
            go("valuation");
            window.dispatchEvent(new PopStateEvent("popstate"));
          }
        } else if (next === "stream") {
          const currentParams = new URLSearchParams(window.location.search);
          if (currentParams.has("filing") || currentParams.has("benchmark") || currentParams.has("panel") || currentParams.has("bm") || currentParams.has("av") || currentParams.has("bv")) {
            go("stream");
            window.dispatchEvent(new PopStateEvent("popstate"));
          }
        } else if (next === "business") {
          const currentParams = new URLSearchParams(window.location.search);
          if (currentParams.has("doc") || currentParams.has("version") || currentParams.has("panel")) {
            go("business");
            window.dispatchEvent(new PopStateEvent("popstate"));
          }
        }
      }}
      selectTicker={symbol => {
        if (page.global) go("valuation", symbol);
        else if (symbol !== ticker) go(section, symbol);
      }}
      unread={badgeCount}
      light={light}
      toggleTheme={toggleTheme}
    />
    <SidebarInset className="min-w-0 bg-background" aria-label={page.title}>
      <div className="ra-shell-body min-w-0 px-4 pb-6 md:px-7 xl:px-9">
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
        {error && <p role="alert" className="mb-4 text-sm">{error}</p>}
        <div
          key={`${section}:${page.global ? "" : ticker}:${section === "l1" ? search : section === "stream" ? params.get("tab") ?? "" : ""}`}
          className="ra-main"
          data-section={section}
        >
          <Suspense fallback={<AdminPageLoading workspace={Boolean(ticker) && (section === "valuation" || section === "business")} />}>
            {content ?? <CompanyEmptyPicker sectionTitle={page.title} recentTickers={recentTickers} onSelect={symbol => go(section, symbol)} {...auth} />}
          </Suspense>
        </div>
      </div>
    </SidebarInset>
  </SidebarProvider>;
}
