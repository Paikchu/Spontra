import {
  Suspense,
  lazy,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { AlertTriangle, ArrowDown, ArrowDownRightCircle, ArrowLeft, ArrowUp, ArrowUpRightCircle, BoltCircle, ChartBar, ChevronRight, Docs, FileText, InfoCircle, Target, User } from "reicon-react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { Button } from "@/web/shared/ui/button";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/web/shared/ui/chart";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/web/shared/ui/select";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/web/shared/ui/tabs";
import { AdminDisclosure } from "./admin-disclosure";
import type { FilingReportSourceRef, PublicFilingDigest, PublicFilingDetail } from "@/src/agents/company/earnings/filings-contract";
import type { CompanyEvent, EventsResponse } from "@/src/agents/company/earnings/sec-events/events-contract";
import type { CapitalResponse } from "@/src/foundation/financials/capital-structure-contract";
import type { BusinessFlowQuarter, FlowSource } from "@/src/foundation/financials/business-flow-contract";
import type { BusinessTree, TreeNode, TreeRevenueModel, TreeSource } from "@/src/agents/company/business/tree-contract";
import type { BusinessMapDirectory, BusinessMapDocument, MomentumSignal, OutlookSignal } from "@/src/agents/company/business/publication/contract";
import { ArtifactDocumentFrame } from "@/web/preview/ArtifactFrame";
import { ArticleTracePanel } from "./article-trace";
import {
  compareBenchmarkVersions,
  filterBenchmarkVersionsForArticle,
  findBenchmarkForFiling,
  findBenchmarksForTicker,
} from "./report-benchmark-model";
import "@/web/preview/article-preview.css";
import "./business-stage.css";
import "./stream-stage.css";

const ReportBenchmark = lazy(() => import("./report-benchmark").then(m => ({ default: m.ReportBenchmark })));

const locale = "lang=zh-CN&schema=artifact-i18n-v3-merged";
function usePublication<T>(ticker: string, path: string | null, lang = true, refreshKey = 0) {
  const url = path === null ? "" : `/api/business/v1/companies/${encodeURIComponent(ticker)}${path}${lang ? `${path.includes("?") ? "&" : "?"}${locale}` : ""}`;
  const [result, setResult] = useState<{ url: string; data?: T; failure?: boolean }>();
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    void fetch(url, {
      signal: controller.signal,
      credentials: "same-origin",
      cache: refreshKey > 0 ? "no-store" : "default",
    }).then(async response => {
      if (!response.ok) throw new Error(String(response.status));
      const data = await response.json() as T;
      if (!controller.signal.aborted) setResult({ url, data });
    }).catch(() => { if (!controller.signal.aborted) setResult({ url, failure: true }); });
    return () => controller.abort();
  }, [url, refreshKey]);
  return result?.url === url ? result : undefined;
}
const caption = "caption-top mb-3 text-left text-base font-semibold text-foreground";
const muted = "text-sm text-muted-foreground";
function money(value: string | number | null | undefined, currency = "USD", scale = 1) {
  if (value == null || value === "" || !Number.isFinite(Number(value))) return "—";
  return Intl.NumberFormat("zh-CN", { style: "currency", currency, maximumFractionDigits: 2 }).format(Number(value) * scale);
}
function compactMoney(value: string | number | null | undefined, currency = "USD") {
  if (value == null || value === "" || !Number.isFinite(Number(value))) return "—";
  const amount = Number(value);
  const symbol = currency === "USD" ? "$" : `${currency} `;
  const absVal = Math.abs(amount);
  const sign = amount < 0 ? "−" : "";
  if (absVal >= 1e12) return `${sign}${symbol}${(absVal / 1e12).toFixed(2)}T`;
  if (absVal >= 1e9) return `${sign}${symbol}${(absVal / 1e9).toFixed(2)}B`;
  if (absVal >= 1e6) return `${sign}${symbol}${(absVal / 1e6).toFixed(1)}M`;
  return `${sign}${symbol}${Math.round(absVal).toLocaleString("en-US")}`;
}
function safeLink(value: string | null | undefined) { return value?.startsWith("https://") ? value : undefined; }
const DISCLOSURE_KIND_LABELS: Record<FilingReportSourceRef["disclosureKind"], string> = {
  "periodic-report": "定期财报",
  "earnings-release": "业绩公告",
  transcript: "电话会纪要",
  amendment: "修订文件",
  "non-earnings-event": "重大事件",
  "web-research": "外部检索",
  "external-document": "外部文档",
  news: "新闻资讯",
};
function formatSourceHost(href: string): string | null {
  try {
    return new URL(href).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}
function status(result: { failure?: boolean } | undefined, empty: string) {
  return <p className={muted} role={result?.failure ? "alert" : "status"}>{result?.failure ? "读取失败，请刷新重试" : !result ? "加载中…" : empty}</p>;
}
function fmtDateTime(value: string | null | undefined) {
  if (!value) return "—";
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(ms));
  const get = (t: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === t)?.value ?? "";
  return `${get("year")}/${get("month")}/${get("day")} ${get("hour")}:${get("minute")}`;
}

type PreviewWidth = "auto" | "1024" | "390";
type InspectorPanel = "benchmark" | "trace" | "sources";
type StreamRouteState = {
  filingId: string | null;
  av: number | null;
  ah: string | null;
  bv: string | null;
  panel: InspectorPanel | null;
  autoBenchmark: boolean;
};

function readStreamRouteFromUrl(): StreamRouteState {
  try {
    const params = new URLSearchParams(window.location.search);
    const filingId = params.get("filing") || null;
    const avRaw = params.get("av");
    const ah = params.get("ah");
    const validAv = avRaw && /^[1-9]\d{0,8}$/.test(avRaw) ? Number(avRaw) : null;
    const validAh = ah && /^[0-9a-f]{64}$/.test(ah) ? ah : null;
    const panelRaw = params.get("panel");
    const panel: InspectorPanel | null = panelRaw === "benchmark" || panelRaw === "trace" || panelRaw === "sources" ? panelRaw : null;
    return {
      filingId,
      av: validAv && validAh ? validAv : null,
      ah: validAv && validAh ? validAh : null,
      bv: params.get("bv") || null,
      panel,
      autoBenchmark: params.get("benchmark") === "1",
    };
  } catch {
    return { filingId: null, av: null, ah: null, bv: null, panel: null, autoBenchmark: false };
  }
}

function syncStreamRouteUrl(next: StreamRouteState, push = true) {
  try {
    const url = new URL(window.location.href);
    const setOrDel = (key: string, val: string | null) => {
      if (val) url.searchParams.set(key, val);
      else url.searchParams.delete(key);
    };
    setOrDel("filing", next.filingId);
    setOrDel("av", next.av != null && next.ah ? String(next.av) : null);
    setOrDel("ah", next.av != null && next.ah ? next.ah : null);
    setOrDel("bv", next.filingId ? next.bv : null);
    setOrDel("panel", next.filingId ? next.panel : null);
    url.searchParams.delete("bm");
    setOrDel("benchmark", next.autoBenchmark && !next.filingId ? "1" : null);
    const target = `${url.pathname}${url.search}${url.hash}`;
    if (target !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      if (push) window.history.pushState(null, "", target);
      else window.history.replaceState(null, "", target);
    }
  } catch {
    /* ignore history errors */
  }
}

type Feed = { status?: string; filings?: { filings: PublicFilingDigest[] } };
type StoryIconKind = "earnings" | "insiderSell" | "insiderBuy" | "executive" | "doc";
type Story = {
  id: string;
  date: string;
  title: string;
  metaLine: string;
  form: string;
  category: "reports" | "management";
  kind: "earningsReport" | "insiderPurchase" | "other";
  iconKind: StoryIconKind;
  isNegativeSignal?: boolean;
  isEarnings?: boolean;
  periodLabel?: string | null;
  overallSignal?: PublicFilingDigest["overallSignal"];
  highlights?: NonNullable<PublicFilingDigest["highlights"]>;
  fallbackHeadline?: string | null;
  filing?: PublicFilingDigest;
  event?: CompanyEvent;
  purchase?: boolean;
};

const EVENT_CLASS_LABEL: Record<string, string> = {
  earnings: "业绩",
  guidance: "指引",
  executive: "高管变动",
  financing: "融资",
  deal: "交易合作",
  capital_return: "资本回报",
  legal: "法律事项",
};

function shortMonthDay(iso: string): string {
  return iso.length >= 10 ? iso.slice(5, 10).replaceAll("-", ".") : iso;
}

function dotDate(iso: string): string {
  return iso.slice(0, 10).replaceAll("-", ".");
}

function inferQuarterHeading(iso: string): string {
  if (iso.length < 7) return "近期动态";
  const year = Number.parseInt(iso.slice(0, 4), 10);
  const month = Number.parseInt(iso.slice(5, 7), 10);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) return "近期动态";
  const quarter = Math.floor((month - 1) / 3) + 1;
  return `${year} 财年 Q${quarter}`;
}

function shiftQuarter(period: string, quarters: number) {
  const source = new Date(`${period}T00:00:00Z`);
  const year = source.getUTCFullYear(), month = source.getUTCMonth(), day = source.getUTCDate();
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const max = new Date(Date.UTC(year, month + quarters * 3 + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month + quarters * 3, day === last ? max : Math.min(day, max))).toISOString().slice(0, 10);
}

function stories(filings: PublicFilingDigest[], events: CompanyEvent[], ticker: string): Story[] {
  const result: Story[] = [];
  const seen = new Set<string>();
  const earningsFilings = filings.filter(f => f.isEarningsReport || Boolean(f.periodEnd?.trim()));
  const standaloneByAcc = new Map<string, PublicFilingDigest>();
  for (const f of filings) {
    if (!f.isEarningsReport && !f.periodEnd?.trim()) standaloneByAcc.set(f.accessionNumber, f);
  }

  for (const f of earningsFilings.slice(0, 40)) {
    seen.add(f.accessionNumber);
    const periodEnd = f.periodEnd || f.reportDate || f.filingDate;
    const date = f.date ?? f.filingDate;
    const quarter = f.periodLabel?.trim() || inferQuarterHeading(periodEnd);
    const title = f.reportTitle?.trim() || `${ticker} ${quarter} 财报研读`;
    const metaLine = [shortMonthDay(date), "财报研读", quarter].filter(Boolean).join(" · ");
    const highlights = f.highlights?.length ? f.highlights : (f.reportBundle?.highlights ?? []);
    const overallSignal = f.overallSignal ?? f.reportBundle?.overallSignal ?? null;
    result.push({
      id: f.accessionNumber,
      date,
      title,
      metaLine,
      form: f.form,
      category: "reports",
      kind: "earningsReport",
      iconKind: "earnings",
      isEarnings: true,
      periodLabel: f.periodLabel,
      overallSignal,
      highlights,
      fallbackHeadline: f.headline?.trim() || null,
      filing: f,
    });
  }

  for (const e of events.slice(0, 120)) {
    const insider = e.insider;
    if (insider) {
      const sold = insider.sold?.shares ?? 0;
      const bought = insider.bought?.shares ?? 0;
      if (sold <= 0 && bought <= 0) continue;
      const isSell = sold >= bought;
      const roleText = insider.title || (insider.isDirector ? "董事" : "内部人");
      const title = `${insider.ownerName} ${isSell ? "卖出" : "买入"}`;
      const metaLine = `${shortMonthDay(e.filedAt)} · 内部人交易 · ${roleText} · Form ${e.form}`;
      result.push({
        id: e.id,
        date: e.filedAt,
        title,
        metaLine,
        form: e.form,
        category: "management",
        kind: sold === 0 ? "insiderPurchase" : "other",
        iconKind: isSell ? "insiderSell" : "insiderBuy",
        isNegativeSignal: isSell,
        purchase: sold === 0,
        event: e,
      });
    } else if (!seen.has(e.id)) {
      const matchingFiling = standaloneByAcc.get(e.id);
      const headline = e.summary?.headline?.trim() || matchingFiling?.headline?.trim() || null;
      if (!headline) continue;
      seen.add(e.id);
      const isMgmt = e.class === "executive";
      const classWord = EVENT_CLASS_LABEL[e.class ?? ""] ?? "公告";
      result.push({
        id: e.id,
        date: e.filedAt,
        title: headline,
        metaLine: `${shortMonthDay(e.filedAt)} · ${classWord} · ${e.form}`,
        form: e.form,
        category: isMgmt ? "management" : "reports",
        kind: "other",
        iconKind: isMgmt ? "executive" : "doc",
        filing: matchingFiling,
        event: e,
      });
    }
  }

  for (const f of filings) {
    if (seen.has(f.accessionNumber)) continue;
    const headline = f.headline?.trim();
    if (!headline) continue;
    seen.add(f.accessionNumber);
    const date = f.date ?? f.filingDate;
    result.push({
      id: f.accessionNumber,
      date,
      title: headline,
      metaLine: `${shortMonthDay(date)} · 公告 · ${f.form}`,
      form: f.form,
      category: "reports",
      kind: "other",
      iconKind: "doc",
      filing: f,
    });
  }

  return result.sort((a, b) => b.date.localeCompare(a.date) || Number(Boolean(b.isEarnings)) - Number(Boolean(a.isEarnings)) || a.id.localeCompare(b.id));
}

function StreamItemIcon({ iconKind, negative }: { iconKind: StoryIconKind; negative?: boolean }) {
  const cls = negative ? "stream-row-icon is-muted" : "stream-row-icon";
  const Icon = iconKind === "earnings"
    ? Docs
    : iconKind === "insiderSell"
      ? ArrowDownRightCircle
      : iconKind === "insiderBuy"
        ? ArrowUpRightCircle
        : iconKind === "executive"
          ? User
          : FileText;
  return <span className={cls} aria-hidden="true"><Icon size={16} strokeWidth={1.5} /></span>;
}

function StreamOverallSignal({ signal }: { signal: NonNullable<Story["overallSignal"]> }) {
  const isUp = signal.direction !== "down";
  const count = Math.min(Math.max(signal.strength, 1), 3);
  const label = isUp ? `整体偏正向，强度 ${count}` : `整体偏承压，强度 ${count}`;
  const ArrowIcon = isUp ? ArrowUp : ArrowDown;
  return (
    <span className="stream-row-signal" data-dir={isUp ? "up" : "down"} aria-label={label} title={label}>
      {Array.from({ length: count }, (_, idx) => (
        <ArrowIcon key={idx} size={12} strokeWidth={2.2} aria-hidden="true" />
      ))}
    </span>
  );
}

function StreamHighlightMarker({ signal }: { signal: "positive" | "negative" | "risk" | "neutral" }) {
  if (signal === "positive") {
    return (
      <span className="stream-highlight-marker" data-signal="positive" aria-hidden="true">
        <ArrowUp size={10} strokeWidth={2.2} />
      </span>
    );
  }
  if (signal === "negative") {
    return (
      <span className="stream-highlight-marker" data-signal="negative" aria-hidden="true">
        <ArrowDown size={10} strokeWidth={2.2} />
      </span>
    );
  }
  if (signal === "risk") {
    return (
      <span className="stream-highlight-marker" data-signal="risk" aria-hidden="true">!</span>
    );
  }
  return (
    <span className="stream-highlight-marker" data-signal="neutral" aria-hidden="true">
      <span className="stream-highlight-dot" />
    </span>
  );
}

const SPLIT_STORAGE_KEY = "spontra-stream-split-ratio";
const DEFAULT_SPLIT_RATIO = 54;
const MIN_SPLIT_RATIO = 30;
const MAX_SPLIT_RATIO = 72;
const MIN_PANE_PX = 320;
const RESIZER_PX = 16;

function readSavedSplitRatio(): number {
  try {
    const raw = localStorage.getItem(SPLIT_STORAGE_KEY);
    const num = raw ? Number(raw) : Number.NaN;
    if (Number.isFinite(num)) return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, num));
  } catch {
    /* private storage */
  }
  return DEFAULT_SPLIT_RATIO;
}

function saveSplitRatio(ratio: number) {
  try {
    localStorage.setItem(SPLIT_STORAGE_KEY, String(Math.round(ratio * 10) / 10));
  } catch {
    /* private storage */
  }
}

type Scoped = { ticker: string; refreshKey?: number; onUnauthorized?: () => void; children: ReactNode };
export function AppStream({
  ticker,
  initialTab = "all",
  refreshKey = 0,
  statements,
  onUnauthorized,
  children,
}: Scoped & { initialTab?: "all" | "reports" | "management" | "statements"; statements?: ReactNode }) {
  const versionSelectId = useId();
  const splitRef = useRef<HTMLDivElement>(null);
  const inspectorPaneRef = useRef<HTMLElement>(null);
  const filings = usePublication<Feed>(ticker, "/filings", true, refreshKey), events = usePublication<EventsResponse>(ticker, "/events", true, refreshKey);
  const [mode, setMode] = useState<string>(initialTab);
  const [routeState, setRouteState] = useState<StreamRouteState>(readStreamRouteFromUrl);
  const [dismissedAutoBenchmark, setDismissedAutoBenchmark] = useState(false);
  const [inspectorPanelState, setInspectorPanelState] = useState<{ filingId: string; open: boolean | null }>({ filingId: "", open: null });
  const [compareState, setCompareState] = useState<{ entryKey: string; versionId: string }>({ entryKey: "", versionId: "auto" });
  const [previewWidth, setPreviewWidth] = useState<PreviewWidth>("auto");
  const [retryNonce, setRetryNonce] = useState(0);
  const [splitRatio, setSplitRatio] = useState<number>(readSavedSplitRatio);
  const [isResizing, setIsResizing] = useState(false);
  const latestRatioRef = useRef(splitRatio);

  useEffect(() => {
    const onPopState = () => setRouteState(readStreamRouteFromUrl());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const allEntries = useMemo(
    () => stories(filings?.data?.filings?.filings ?? [], events?.data?.events?.events ?? [], ticker),
    [filings?.data?.filings?.filings, events?.data?.events?.events, ticker],
  );
  const entries = useMemo(
    () => allEntries.filter(item => mode === "all" || mode === item.category),
    [allEntries, mode],
  );

  const matchEntryBenchmark = (item: Story) => findBenchmarkForFiling({
    ticker,
    accessionNumber: item.id,
    topicId: item.filing?.topicId,
    form: item.form,
    periodEnd: item.filing?.periodEnd,
    reportDate: item.filing?.reportDate,
    isEarningsReport: item.isEarnings,
    bundleSources: item.filing?.reportBundle?.sources,
  });

  const directActive = routeState.filingId ? allEntries.find(e => e.id === routeState.filingId) : undefined;
  const autoBenchmarkMatch = !directActive && routeState.autoBenchmark && !dismissedAutoBenchmark
    ? allEntries.find(item => Boolean(matchEntryBenchmark(item)))
    : undefined;
  const active = directActive ?? autoBenchmarkMatch;

  const isInsider = Boolean(active?.event?.insider);
  const detail = usePublication<PublicFilingDetail>(ticker, active && !isInsider ? `/filings/${active.id}` : null, true, refreshKey);

  const isD1Historical = Boolean(active && !isInsider && routeState.av != null && routeState.ah);
  const historicalDetail = usePublication<PublicFilingDetail>(
    ticker,
    isD1Historical && active
      ? `/filings/${active.id}?artifactVersion=${routeState.av}&artifactHash=${routeState.ah}`
      : null,
    true,
    refreshKey + retryNonce,
  );

  const blocks = new Map<string, Story[]>();
  for (const item of entries) {
    const key = item.purchase ? `trade:${item.date.slice(0, 10)}` : item.id;
    const group = blocks.get(key);
    if (group) group.push(item);
    else blocks.set(key, [item]);
  }

  const artifactVersions = useMemo(() => detail?.data?.artifactVersions ?? [], [detail?.data?.artifactVersions]);
  const selectedD1Summary = isD1Historical
    ? artifactVersions.find(v => v.version === routeState.av && v.hash === routeState.ah)
    : undefined;
  const headD1Summary = artifactVersions.find(v => v.isCurrent);
  const activeEditionSummary = isD1Historical ? selectedD1Summary : headD1Summary;

  const displayedDetail = isD1Historical ? (historicalDetail?.data ?? detail?.data) : detail?.data;
  const liveArtifact = detail?.data?.artifact ?? null;
  const displayedArtifact = isD1Historical ? (historicalDetail?.data?.artifact ?? liveArtifact) : liveArtifact;
  const historicalD1Loading = Boolean(isD1Historical && !historicalDetail);
  const historicalD1Error = Boolean(isD1Historical && historicalDetail?.failure);

  const activeArticleContext = useMemo(() => {
    if (activeEditionSummary) {
      return {
        version: activeEditionSummary.version,
        hash: activeEditionSummary.hash,
        sourceHash: isD1Historical
          ? (historicalDetail?.data?.artifact?.sourceHash ?? null)
          : (liveArtifact?.sourceHash ?? null),
        publishedAt: activeEditionSummary.publishedAt,
      };
    }
    if (displayedArtifact) {
      return {
        version: displayedArtifact.version,
        hash: displayedArtifact.hash,
        sourceHash: displayedArtifact.sourceHash ?? null,
        publishedAt: displayedArtifact.publishedAt ?? null,
      };
    }
    return null;
  }, [
    activeEditionSummary,
    isD1Historical,
    historicalDetail?.data?.artifact?.sourceHash,
    liveArtifact?.sourceHash,
    displayedArtifact,
  ]);

  const matchedBenchmark = useMemo(
    () => (active ? findBenchmarkForFiling({
      ticker,
      accessionNumber: active.id,
      topicId: active.filing?.topicId,
      form: active.form,
      periodEnd: active.filing?.periodEnd,
      reportDate: active.filing?.reportDate,
      isEarningsReport: active.isEarnings,
      bundleSources: active.filing?.reportBundle?.sources,
    }) : null),
    [active, ticker],
  );
  const benchmarkVersions = useMemo(
    () => (matchedBenchmark ? [...matchedBenchmark.versions].sort(compareBenchmarkVersions) : []),
    [matchedBenchmark],
  );
  const scopedBenchmarkVersions = useMemo(
    () => (activeArticleContext
      ? filterBenchmarkVersionsForArticle(benchmarkVersions, activeArticleContext, artifactVersions)
      : benchmarkVersions),
    [benchmarkVersions, activeArticleContext, artifactVersions],
  );
  const activeBenchmarkVersion = useMemo(() => {
    if (!scopedBenchmarkVersions.length) return null;
    if (routeState.bv) {
      const found = scopedBenchmarkVersions.find(v => v.versionId === routeState.bv);
      if (found) return found;
    }
    return scopedBenchmarkVersions[scopedBenchmarkVersions.length - 1]!;
  }, [scopedBenchmarkVersions, routeState.bv]);

  const benchmarkEntryKey = matchedBenchmark?.benchmarkKey ?? "";
  const compareVersionId = compareState.entryKey === benchmarkEntryKey ? compareState.versionId : "auto";

  const bundle = displayedDetail?.filing?.reportBundle ?? detail?.data?.filing?.reportBundle;
  const bundleSources = useMemo(() => bundle?.sources ?? [], [bundle?.sources]);
  const bundleVersion = bundle?.version;
  const insider = active?.event?.insider;

  const scopedDataSources = useMemo<FilingReportSourceRef[]>(() => {
    if (bundleSources.length > 0) {
      if (activeEditionSummary && bundle?.artifactSubject) {
        if (activeEditionSummary.subject === bundle.artifactSubject) {
          const matched = bundleSources.filter(
            src => src.incorporatedInVersion == null || src.incorporatedInVersion <= activeEditionSummary.version,
          );
          if (matched.length > 0) return matched;
        } else {
          const matched = bundleSources.filter(
            src => src.accessionNumber === activeEditionSummary.subject || src.sourceId === activeEditionSummary.subject,
          );
          if (matched.length > 0) return matched;
        }
      }
      return bundleSources;
    }
    const fallbackHref = safeLink(displayedDetail?.filing?.edgarUrl ?? active?.event?.edgarUrl ?? active?.filing?.edgarUrl);
    if (active && fallbackHref) {
      return [{
        accessionNumber: displayedDetail?.filing?.accessionNumber ?? active.id,
        form: active.form,
        filingDate: displayedDetail?.filing?.filingDate ?? active.date.slice(0, 10),
        disclosureKind: "periodic-report",
        title: active.title,
        edgarUrl: fallbackHref,
      }];
    }
    return [];
  }, [bundleSources, activeEditionSummary, bundle?.artifactSubject, displayedDetail?.filing, active]);

  const showInspector = Boolean(
    active
    && !isInsider
    && (inspectorPanelState.filingId === active.id && inspectorPanelState.open !== null
      ? inspectorPanelState.open
      : true),
  );
  const inspectorTab: InspectorPanel = routeState.panel ?? ((matchedBenchmark || routeState.autoBenchmark) ? "benchmark" : "trace");

  const traceArticleKey = activeEditionSummary?.subject ?? displayedArtifact?.subject ?? bundle?.artifactSubject ?? active?.id ?? "";
  const traceArticleVersion = activeEditionSummary
    ? String(activeEditionSummary.version)
    : displayedArtifact?.version != null
      ? String(displayedArtifact.version)
      : bundleVersion != null
        ? String(bundleVersion)
        : detail?.data?.filing?.reportVersion ?? null;

  function updateRoute(next: StreamRouteState, push = true) {
    setRouteState(next);
    syncStreamRouteUrl(next, push);
  }

  function openStory(item: Story) {
    setDismissedAutoBenchmark(false);
    updateRoute({
      filingId: item.id,
      av: null,
      ah: null,
      bv: null,
      panel: null,
      autoBenchmark: false,
    });
  }

  function closeStory() {
    setDismissedAutoBenchmark(true);
    updateRoute({
      filingId: null,
      av: null,
      ah: null,
      bv: null,
      panel: null,
      autoBenchmark: false,
    });
  }

  function returnToLive() {
    if (!active) return;
    const liveRef = headD1Summary
      ? {
          version: headD1Summary.version,
          hash: headD1Summary.hash,
          sourceHash: liveArtifact?.sourceHash ?? null,
          publishedAt: headD1Summary.publishedAt,
        }
      : liveArtifact
        ? {
            version: liveArtifact.version,
            hash: liveArtifact.hash,
            sourceHash: liveArtifact.sourceHash ?? null,
            publishedAt: liveArtifact.publishedAt ?? null,
          }
        : null;
    const matched = liveRef ? filterBenchmarkVersionsForArticle(benchmarkVersions, liveRef, artifactVersions) : [];
    updateRoute({
      filingId: active.id,
      av: null,
      ah: null,
      bv: matched.at(-1)?.versionId ?? null,
      panel: routeState.panel,
      autoBenchmark: false,
    });
  }

  function selectD1Edition(subject: string, version: number, hash: string) {
    if (!active) return;
    const targetSummary = artifactVersions.find(v => v.subject === subject && v.version === version && v.hash === hash);
    const isHead = Boolean(targetSummary?.isCurrent);
    const matched = filterBenchmarkVersionsForArticle(
      benchmarkVersions,
      { version, hash, publishedAt: targetSummary?.publishedAt ?? null },
      artifactVersions,
    );
    updateRoute({
      filingId: active.id,
      av: isHead ? null : version,
      ah: isHead ? null : hash,
      bv: matched.at(-1)?.versionId ?? null,
      panel: routeState.panel,
      autoBenchmark: false,
    });
  }

  function selectBenchmarkReport(versionId: string) {
    if (!active) return;
    updateRoute({
      filingId: active.id,
      av: routeState.av,
      ah: routeState.ah,
      bv: versionId,
      panel: routeState.panel,
      autoBenchmark: false,
    });
  }

  function handleInspectorTabChange(nextVal: string) {
    const next: InspectorPanel = nextVal === "trace" ? "trace" : nextVal === "sources" ? "sources" : "benchmark";
    inspectorPaneRef.current?.querySelectorAll<HTMLElement>(".stream-inspector-body").forEach(el => {
      el.scrollTop = 0;
    });
    if (!active) return;
    updateRoute({
      filingId: active.id,
      av: routeState.av,
      ah: routeState.ah,
      bv: routeState.bv,
      panel: next,
      autoBenchmark: false,
    }, false);
  }

  function clampSplitForContainer(rawPct: number): number {
    const rect = splitRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= MIN_PANE_PX * 2 + RESIZER_PX) {
      return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, rawPct));
    }
    const minFromPx = (MIN_PANE_PX / rect.width) * 100;
    const maxFromPx = ((rect.width - MIN_PANE_PX - RESIZER_PX) / rect.width) * 100;
    const low = Math.max(MIN_SPLIT_RATIO, minFromPx);
    const high = Math.min(MAX_SPLIT_RATIO, maxFromPx);
    if (low >= high) return DEFAULT_SPLIT_RATIO;
    return Math.min(high, Math.max(low, rawPct));
  }

  function handleResizerPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    latestRatioRef.current = splitRatio;
    setIsResizing(true);
  }

  function handleResizerPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const rect = splitRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const pct = clampSplitForContainer(((e.clientX - rect.left - RESIZER_PX / 2) / rect.width) * 100);
    latestRatioRef.current = pct;
    setSplitRatio(pct);
  }

  function handleResizerPointerEnd(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setIsResizing(false);
    saveSplitRatio(latestRatioRef.current);
  }

  function handleResizerReset() {
    latestRatioRef.current = DEFAULT_SPLIT_RATIO;
    setSplitRatio(DEFAULT_SPLIT_RATIO);
    saveSplitRatio(DEFAULT_SPLIT_RATIO);
  }

  function handleResizerKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    let next: number | null = null;
    if (e.key === "ArrowLeft") next = splitRatio - 2;
    else if (e.key === "ArrowRight") next = splitRatio + 2;
    else if (e.key === "Home") next = MIN_SPLIT_RATIO;
    else if (e.key === "End") next = MAX_SPLIT_RATIO;
    else if (e.key === "Enter") next = DEFAULT_SPLIT_RATIO;
    if (next === null) return;
    e.preventDefault();
    const clamped = clampSplitForContainer(next);
    latestRatioRef.current = clamped;
    setSplitRatio(clamped);
    saveSplitRatio(clamped);
  }

  const d1OptionKey = (v: { subject: string; version: number; hash: string }) => `d1|${v.subject}|${v.version}|${v.hash}`;

  const selectValue = (() => {
    if (isD1Historical && routeState.av && routeState.ah) {
      const found = artifactVersions.find(v => v.version === routeState.av && v.hash === routeState.ah);
      if (found) return d1OptionKey(found);
    }
    const head = artifactVersions.find(v => v.isCurrent);
    if (head) return d1OptionKey(head);
    return artifactVersions[0] ? d1OptionKey(artifactVersions[0]) : "";
  })();

  const historicalEditionVersion = selectedD1Summary?.version ?? routeState.av;
  const historicalEditionPublishedAt = selectedD1Summary?.publishedAt ?? historicalDetail?.data?.artifact?.publishedAt ?? null;
  const tickerBenchmarks = useMemo(() => findBenchmarksForTicker(ticker), [ticker]);
  const showStandaloneBenchmarkFallback = !active
    && routeState.autoBenchmark
    && !dismissedAutoBenchmark
    && Boolean(filings?.data)
    && tickerBenchmarks.length > 0;

  return <div className="stream-stage">
    {!active && <div className="stream-tabs-bar">
      <Tabs value={mode} onValueChange={setMode}>
        <TabsList>
          <TabsTrigger value="all">全部</TabsTrigger>
          <TabsTrigger value="reports">财报</TabsTrigger>
          <TabsTrigger value="management">管理层动态</TabsTrigger>
          {statements && <TabsTrigger value="statements">财务报表</TabsTrigger>}
        </TabsList>
      </Tabs>
    </div>}
    {!active && mode === "statements" && statements ? statements : active ? <article className="stream-detail-active flex min-w-0 flex-col">
      <div className="stream-detail-bar">
        <div className="stream-detail-identity">
          <Button type="button" variant="ghost" size="sm" className="stream-back-btn" onClick={closeStory}>
            <ArrowLeft size={15} strokeWidth={1.75} aria-hidden="true" />
            返回动态
          </Button>
          <span className="stream-bar-sep" aria-hidden="true" />
          <span className="stream-detail-context">
            {ticker} · {active.date} · {active.isEarnings ? ["财报研读", active.periodLabel].filter(Boolean).join(" · ") : active.form}
          </span>
        </div>

        {!isInsider && (
          <div className="stream-detail-controls">
            {artifactVersions.length > 1 ? (
              <div className="stream-article-picker">
                <label htmlFor={versionSelectId} className="stream-control-label">文章</label>
                <div className="stream-version-select">
                  <Select
                    value={selectValue}
                    onValueChange={val => {
                      const target = artifactVersions.find(v => d1OptionKey(v) === val);
                      if (target) selectD1Edition(target.subject, target.version, target.hash);
                    }}
                  >
                    <SelectTrigger id={versionSelectId} aria-label="切换已生成文章版本" className="h-8 w-full text-[13px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {artifactVersions.map(v => {
                        const key = d1OptionKey(v);
                        return (
                          <SelectItem key={key} value={key}>
                            v{v.version}
                            {v.isCurrent ? " · 当前线上" : ""}
                            {` · ${fmtDateTime(v.publishedAt)} · ${v.hash.slice(0, 7)}`}
                          </SelectItem>
                        );
                      })}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            ) : artifactVersions.length === 1 ? (
              <span className="stream-edition-stamp">
                v{artifactVersions[0]!.version} · 当前线上
              </span>
            ) : null}

            {displayedArtifact && (
              <div className="stream-seg" role="group" aria-label="原文预览宽度">
                {(["auto", "1024", "390"] as const).map(w => (
                  <button
                    key={w}
                    type="button"
                    aria-pressed={previewWidth === w}
                    onClick={() => setPreviewWidth(w)}
                  >
                    {w === "auto" ? "自适应" : `${w}px`}
                  </button>
                ))}
              </div>
            )}

            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="stream-inspector-toggle"
              aria-expanded={showInspector}
              onClick={() => setInspectorPanelState({ filingId: active.id, open: !showInspector })}
            >
              {showInspector ? "收起侧栏" : "展开侧栏"}
            </Button>
          </div>
        )}
      </div>

      <div
        ref={splitRef}
        className="stream-split"
        data-split={showInspector ? "true" : undefined}
        data-resizing={isResizing ? "true" : undefined}
        style={showInspector ? ({ "--stream-split-left": `${splitRatio}%` } as CSSProperties) : undefined}
      >
        <div className="stream-article-pane">
          {isD1Historical && (
            <div className="stream-history-notice" role="status">
              <span>
                正在查看历史文章 v{historicalEditionVersion}
                {historicalEditionPublishedAt ? ` · ${fmtDateTime(historicalEditionPublishedAt)}` : ""}
              </span>
              <button type="button" className="stream-history-return" onClick={returnToLive}>
                回到当前线上
              </button>
            </div>
          )}

          {historicalD1Loading && (
            <div className="val-banner" data-tone="info" role="status">正在读取历史发布版本…</div>
          )}
          {historicalD1Error && (
            <div className="val-banner flex flex-wrap items-center justify-between gap-2" data-tone="warn" role="alert">
              <span>读取所选历史发布版本失败。</span>
              <div className="flex gap-2">
                <Button type="button" size="sm" variant="outline" onClick={() => setRetryNonce(n => n + 1)}>重试</Button>
                <Button type="button" size="sm" variant="outline" onClick={returnToLive}>回到当前线上</Button>
              </div>
            </div>
          )}

          <>
            {!displayedArtifact && (
              <div className="stream-fallback-head">
                <h2 className="stream-fallback-title">{active.title}</h2>
                {active.overallSignal && <StreamOverallSignal signal={active.overallSignal} />}
              </div>
            )}
            {displayedArtifact ? (
              <div className="stream-viewport-stage">
                <div className="stream-viewport-frame" data-width={previewWidth}>
                  <ArtifactDocumentFrame key={displayedArtifact.hash} artifact={displayedArtifact} hostTitle={active.title}/>
                </div>
              </div>
            ) : (
              <div className="stream-fallback-body">
                {(!detail || detail.failure) && !insider && status(detail, "")}
                {(active.filing?.highlights?.length ?? 0) > 0 && (
                  <div className="stream-highlights stream-highlights-full">
                    {active.filing!.highlights!.map((point, idx) => (
                      <div key={idx} className="stream-highlight-item" data-has-next={idx < active.filing!.highlights!.length - 1 ? "true" : undefined}>
                        <StreamHighlightMarker signal={point.signal} />
                        <span className="stream-highlight-text">{point.text}</span>
                      </div>
                    ))}
                  </div>
                )}
                {active.event?.summary?.analystView && <p className="stream-fallback-lead">{active.event.summary.analystView}</p>}
                {active.filing?.analystView && !active.event?.summary?.analystView && <p className="stream-fallback-lead">{active.filing.analystView}</p>}
                {(active.filing?.bullets.length ?? 0) > 0 && (
                  <dl className="stream-fallback-bullets">
                    {active.filing!.bullets.map(line => (
                      <div key={line.label} className="stream-fallback-bullet-row">
                        <dt>{line.label}</dt>
                        <dd>{line.detail}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {(active.filing?.risks?.length ?? 0) > 0 && (
                  <div className="stream-fallback-section">
                    <h3>风险提示</h3>
                    <ul className="stream-fallback-risks">
                      {active.filing!.risks!.map(line => <li key={line}>{line}</li>)}
                    </ul>
                  </div>
                )}
                {insider && (
                  <dl className="stream-insider-dl">
                    <div>
                      <dt>交易方</dt>
                      <dd>{insider.ownerName} · {insider.title ?? "内部人"}</dd>
                    </div>
                    {insider.sold && (
                      <div>
                        <dt>公开市场卖出</dt>
                        <dd>{insider.sold.shares.toLocaleString()} 股 · {money(insider.sold.averagePrice)} / 股 · {money(insider.sold.proceeds)}</dd>
                      </div>
                    )}
                    {insider.bought && (
                      <div>
                        <dt>公开市场买入</dt>
                        <dd>{insider.bought.shares.toLocaleString()} 股 · {money(insider.bought.averagePrice)} / 股 · {money(insider.bought.cost)}</dd>
                      </div>
                    )}
                    {insider.rule10b51 && (
                      <div>
                        <dt>交易计划</dt>
                        <dd>依据 Rule 10b5-1 预设交易计划执行</dd>
                      </div>
                    )}
                  </dl>
                )}
                {insider && safeLink(active.event?.edgarUrl ?? active.filing?.edgarUrl) && (
                  <div className="stream-sources-block">
                    <span className={muted}>数据来源</span>
                    <a className="underline" href={safeLink(active.event?.edgarUrl ?? active.filing?.edgarUrl)} target="_blank" rel="noreferrer">SEC 原始文件</a>
                  </div>
                )}
              </div>
            )}
          </>
        </div>

        {showInspector && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="调节文章与右侧面板宽度"
            aria-valuemin={MIN_SPLIT_RATIO}
            aria-valuemax={MAX_SPLIT_RATIO}
            aria-valuenow={Math.round(splitRatio)}
            tabIndex={0}
            className="stream-split-resizer"
            data-active={isResizing ? "true" : undefined}
            title="拖动调节左右栏宽度（双击重置）"
            onPointerDown={handleResizerPointerDown}
            onPointerMove={handleResizerPointerMove}
            onPointerUp={handleResizerPointerEnd}
            onPointerCancel={handleResizerPointerEnd}
            onDoubleClick={handleResizerReset}
            onKeyDown={handleResizerKeyDown}
          />
        )}

        {showInspector && (
          <aside ref={inspectorPaneRef} className="stream-inspector-pane" aria-label="右侧分析与评测面板">
            <Tabs value={inspectorTab} onValueChange={handleInspectorTabChange} className="stream-inspector-tabs">
              <div className="stream-inspector-head">
                <TabsList className="stream-inspector-tablist" aria-label="右侧栏视图切换">
                  <TabsTrigger value="benchmark">评测报告</TabsTrigger>
                  <TabsTrigger value="trace">Agent 思维链</TabsTrigger>
                  <TabsTrigger value="sources">数据来源</TabsTrigger>
                </TabsList>
              </div>
              <TabsContent value="benchmark" className="stream-inspector-body">
                <Suspense fallback={<p className={muted} role="status">正在加载报告评测…</p>}>
                  <ReportBenchmark
                    ticker={ticker}
                    entry={matchedBenchmark ?? null}
                    articleContext={activeArticleContext}
                    allArticles={artifactVersions}
                    selectedVersionId={activeBenchmarkVersion?.versionId}
                    onSelectVersionId={selectBenchmarkReport}
                    compareVersionId={compareVersionId}
                    onCompareVersionIdChange={id => setCompareState({ entryKey: benchmarkEntryKey, versionId: id })}
                    embedded
                  />
                </Suspense>
              </TabsContent>
              <TabsContent value="trace" className="stream-inspector-body">
                {detail ? (
                  <ArticleTracePanel
                    embedded
                    kind="filing-report"
                    ticker={ticker}
                    articleKey={traceArticleKey}
                    version={traceArticleVersion}
                    accession={detail.data?.filing?.accessionNumber ?? active.id}
                    title={active.title}
                    onUnauthorized={onUnauthorized}
                  />
                ) : (
                  <p className={muted} role="status">正在加载 Agent 分析数据…</p>
                )}
              </TabsContent>
              <TabsContent value="sources" className="stream-inspector-body">
                {!detail ? (
                  <p className={muted} role="status">正在加载数据来源…</p>
                ) : scopedDataSources.length > 0 ? (
                  <div className="stream-sources-panel">
                    <ol className="stream-sources-list">
                      {scopedDataSources.map((src, idx) => {
                        const href = safeLink(src.edgarUrl ?? src.url);
                        const kindLabel = DISCLOSURE_KIND_LABELS[src.disclosureKind] ?? src.disclosureKind;
                        const host = href ? formatSourceHost(href) : null;
                        const metaParts = [src.accessionNumber, host].filter((v): v is string => Boolean(v));
                        const inner = (
                          <>
                            <div className="stream-source-top">
                              <div className="stream-source-id">
                                <span className="stream-source-form">{src.form}</span>
                                <span className="stream-source-kind">{kindLabel}</span>
                              </div>
                              <div className="stream-source-dates">
                                <span>{src.filingDate}</span>
                                {href && <span className="stream-source-ext" aria-hidden="true">↗</span>}
                              </div>
                            </div>
                            {src.title && <p className="stream-source-title">{src.title}</p>}
                            {metaParts.length > 0 && <p className="stream-source-meta">{metaParts.join(" · ")}</p>}
                          </>
                        );
                        const key = src.sourceId ?? src.accessionNumber ?? `${src.form}-${src.filingDate}-${idx}`;
                        return (
                          <li key={key}>
                            {href ? (
                              <a className="stream-source-row" href={href} target="_blank" rel="noreferrer">
                                {inner}
                              </a>
                            ) : (
                              <div className="stream-source-row" data-static="true">
                                {inner}
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ol>
                  </div>
                ) : (
                  <p className="stream-sources-empty">当前文章版本暂无可追溯的数据来源记录。</p>
                )}
              </TabsContent>
            </Tabs>
          </aside>
        )}
      </div>
    </article> : <>
      {(!filings || !events || filings.failure || events.failure) && status(filings?.failure ? filings : events?.failure ? events : undefined, "")}
      {!entries.length && filings?.data && events?.data && <p className={muted}>暂无已发布动态</p>}
      {showStandaloneBenchmarkFallback && (
        <section className="flex flex-col gap-3" aria-label="本地评测档案">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-medium">本地评测档案</span>
            <Button type="button" size="sm" variant="ghost" onClick={closeStory}>关闭</Button>
          </div>
          <Suspense fallback={<p className={muted} role="status">正在加载报告评测…</p>}>
            <ReportBenchmark ticker={ticker} />
          </Suspense>
        </section>
      )}
      <div className="stream-feed">
        {[...blocks].map(([key, rows]) => {
          const renderRow = (item: Story) => {
            if (item.kind === "earningsReport") {
              const points = item.highlights ?? [];
              return (
                <button
                  type="button"
                  key={item.id}
                  className="stream-row stream-row-earnings"
                  onClick={() => openStory(item)}
                >
                  <StreamItemIcon iconKind={item.iconKind} />
                  <div className="stream-row-body">
                    <div className="stream-row-title-row">
                      <span className="stream-row-title stream-row-title-earnings">{item.title}</span>
                      {item.overallSignal && <StreamOverallSignal signal={item.overallSignal} />}
                    </div>
                    {points.length > 0 ? (
                      <div className="stream-highlights">
                        {points.map((point, idx) => (
                          <div key={idx} className="stream-highlight-item" data-has-next={idx < points.length - 1 ? "true" : undefined}>
                            <StreamHighlightMarker signal={point.signal} />
                            <span className="stream-highlight-text">{point.text}</span>
                          </div>
                        ))}
                      </div>
                    ) : item.fallbackHeadline ? (
                      <p className="stream-row-fallback">{item.fallbackHeadline}</p>
                    ) : null}
                    <span className="stream-row-meta">{item.metaLine}</span>
                  </div>
                </button>
              );
            }
            return (
              <button
                type="button"
                key={item.id}
                className="stream-row"
                onClick={() => openStory(item)}
              >
                <StreamItemIcon iconKind={item.iconKind} negative={item.isNegativeSignal} />
                <div className="stream-row-body">
                  <span className="stream-row-title">{item.title}</span>
                  <span className="stream-row-meta">{item.metaLine}</span>
                </div>
              </button>
            );
          };

          if (key.startsWith("trade:") && rows.length > 1) {
            return (
              <details key={key} className="stream-insider-day">
                <summary className="stream-insider-day-summary">
                  {dotDate(rows[0].date)} · {rows.length} 条内部人买入
                </summary>
                <div className="stream-insider-day-list">
                  {rows.map(renderRow)}
                </div>
              </details>
            );
          }

          return <div key={key} className="stream-block">{rows.map(renderRow)}</div>;
        })}
      </div>
    </>}
    {!active && mode !== "statements" && children}
  </div>;
}

type Flow = { status: string; layers?: Record<string, boolean>; flow?: { quarters: BusinessFlowQuarter[] }; reports?: { quarters: BusinessFlowQuarter[] }; tree?: BusinessTree };
const SEGMENT_PALETTE = ["var(--bm-seg-0)", "var(--bm-seg-1)", "var(--bm-seg-2)", "var(--bm-seg-3)"] as const;

type LegacySource = { id: string; title: string; url: string };
type LegacyNode = {
  id: string;
  name: string;
  gloss: string | null;
  summary: string | null;
  revenue: number | null;
  revenueModels: TreeRevenueModel[];
  children: LegacyNode[];
  sources: LegacySource[];
  hasDetails: boolean;
};

function buildLegacyMap(publication: Flow | undefined) {
  if (!publication || publication.status !== "ready" || publication.layers?.map === false) return null;
  const tree = publication.layers?.tree === false ? undefined : publication.tree;
  const quarters = [...(publication.flow?.quarters ?? []), ...(publication.reports?.quarters ?? [])];
  const quarter = tree
    ? quarters.find(q => q.periodEnd === tree.periodEnd)
    : [...quarters].sort((a, b) => b.periodEnd.localeCompare(a.periodEnd))[0];
  const periodEnd = tree?.periodEnd ?? quarter?.periodEnd;
  if (!periodEnd) return null;

  const scale = quarter?.scale ?? 1;
  const currency = quarter?.currency ?? "USD";
  const scaled = (raw: string | null | undefined) => (raw != null && raw !== "" && Number.isFinite(Number(raw)) ? Number(raw) * scale : null);

  const breakdown = quarter?.revenueBreakdowns?.find(x => x.complete && ["business", "product_service", "end_market", "segment"].includes(x.kind));
  const legacySegments = quarter?.segments ?? [];
  const segments = legacySegments.length ? legacySegments : (breakdown?.nodes.filter(x => !x.parentId) ?? []);
  const childrenByParent = new Map<string | null, NonNullable<typeof breakdown>["nodes"]>();
  for (const node of breakdown?.nodes ?? []) {
    const list = childrenByParent.get(node.parentId) ?? [];
    list.push(node);
    childrenByParent.set(node.parentId, list);
  }
  const disclosed = new Map<string, { id: string; name: string; revenue: { value: string | null; sourceIds: string[] } | null; children?: Array<{ id: string; name: string; revenue: { value: string | null; sourceIds: string[] } }> }>();
  for (const s of legacySegments) {
    if (!disclosed.has(s.id)) disclosed.set(s.id, s);
    for (const c of s.children ?? []) {
      if (!disclosed.has(c.id)) disclosed.set(c.id, c);
    }
  }
  for (const n of breakdown?.nodes ?? []) {
    if (!disclosed.has(n.id)) disclosed.set(n.id, n);
  }

  const financialSources: Array<FlowSource> = quarter?.sources ?? [];
  const treeSources: Array<TreeSource> = tree?.sources ?? [];
  const pickSources = (ids: string[], from: Array<{ id: string; title: string; url: string }>): LegacySource[] => {
    const idSet = new Set(ids);
    return from.filter(s => idSet.has(s.id) && Boolean(safeLink(s.url))).map(s => ({ id: s.id, title: s.title, url: s.url }));
  };

  type RawDisclosed = { id: string; name: string; revenue?: { value: string | null; sourceIds: string[] } | null; children?: RawDisclosed[] };
  const makeDisclosedNode = (item: RawDisclosed): LegacyNode => {
    const children = legacySegments.length ? (item.children ?? []) : (childrenByParent.get(item.id) ?? []);
    const builtChildren = children.map(makeDisclosedNode);
    const sources = pickSources(item.revenue?.sourceIds ?? [], financialSources);
    return {
      id: item.id,
      name: item.name,
      gloss: null,
      summary: null,
      revenue: scaled(item.revenue?.value),
      revenueModels: [],
      children: builtChildren,
      sources,
      hasDetails: builtChildren.length > 0 || sources.length > 0,
    };
  };

  const makeTreeNode = (node: TreeNode): LegacyNode => {
    const item = node.flowNodeId ? disclosed.get(node.flowNodeId) : undefined;
    const models = node.revenue ?? [];
    const claimIds = [...(node.summary?.sourceIds ?? []), ...models.flatMap(m => m.sourceIds)];
    const seenUrls = new Set<string>();
    const links = [...pickSources(claimIds, treeSources), ...pickSources(item?.revenue?.sourceIds ?? [], financialSources)].filter(s => {
      if (seenUrls.has(s.url)) return false;
      seenUrls.add(s.url);
      return true;
    });
    const children = node.children.map(makeTreeNode);
    const summary = node.summary?.text ?? null;
    return {
      id: node.id || node.flowNodeId || node.name,
      name: node.name,
      gloss: node.gloss ?? null,
      summary,
      revenue: scaled(item?.revenue?.value),
      revenueModels: models,
      children,
      sources: links,
      hasDetails: Boolean(summary || models.length > 0 || children.length > 0 || links.length > 0),
    };
  };

  const branches = tree?.branches ?? [];
  const researched = new Set(branches.map(b => b.flowNodeId).filter(Boolean));
  const branchNodes: LegacyNode[] = branches.map(branch => {
    const item = disclosed.get(branch.flowNodeId);
    const links = [
      ...pickSources(branch.summary?.sourceIds ?? [], treeSources),
      ...pickSources(item?.revenue?.sourceIds ?? [], financialSources),
    ];
    const seenUrls = new Set<string>();
    const dedupedLinks = links.filter(s => {
      if (seenUrls.has(s.url)) return false;
      seenUrls.add(s.url);
      return true;
    });
    const children = branch.children.map(makeTreeNode);
    const summary = branch.summary?.text ?? null;
    return {
      id: branch.flowNodeId || branch.name,
      name: branch.name,
      gloss: null,
      summary,
      revenue: scaled(item?.revenue?.value),
      revenueModels: [],
      children,
      sources: dedupedLinks,
      hasDetails: Boolean(summary || children.length > 0 || dedupedLinks.length > 0),
    };
  });
  const unresearchedNodes = segments.filter(s => !researched.has(s.id)).map(s => makeDisclosedNode(s as RawDisclosed));
  const nodes = [...branchNodes, ...unresearchedNodes];
  if (!nodes.length) return null;

  const revAmount = quarter?.figures.revenue;
  const totalRevenue = scaled(revAmount?.value);
  const amounts = nodes.map(n => n.revenue);
  const shares = totalRevenue && totalRevenue > 0 && amounts.every((v): v is number => v != null && v >= 0)
    && Math.abs(amounts.reduce((acc, v) => acc + v, 0) - totalRevenue) <= totalRevenue * 1e-9
    ? amounts.map(v => v / totalRevenue)
    : [];

  return {
    periodEnd,
    fiscalYear: quarter?.fiscalYear ?? null,
    fiscalQuarter: quarter?.fiscalQuarter ?? null,
    currency,
    totalRevenue,
    nodes,
    shares,
    sources: pickSources(revAmount?.sourceIds ?? [], financialSources),
  };
}

function findLegacyNodeById(nodes: readonly LegacyNode[], id: string): LegacyNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const child = findLegacyNodeById(node.children, id);
    if (child) return child;
  }
  return null;
}

function useAdminDarkTheme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  useEffect(() => {
    const sync = () => setDark(document.documentElement.classList.contains("dark"));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

function businessDocSrc(doc: BusinessMapDocument, dark: boolean): string {
  const lightTokens = "--guide-canvas: transparent; --guide-ink: #13231f; --guide-secondary: #55685f; --guide-rule: rgba(11, 31, 26, .12); --guide-track: #e9efea; --guide-bar: #0e8b7c; --guide-raised: #e9efea; --guide-accent: #264ba9; --guide-up: #096b5f; --guide-down: #a33d34; --guide-shift: #91501b;";
  const darkTokens = "--guide-canvas: transparent; --guide-ink: #ededed; --guide-secondary: #a1a1a1; --guide-rule: rgba(255, 255, 255, .14); --guide-track: rgba(255, 255, 255, .12); --guide-bar: #79d9cd; --guide-raised: rgba(255, 255, 255, .06); --guide-accent: #a1b5ff; --guide-up: #79d9cd; --guide-down: #f08e83; --guide-shift: #fbbf24;";
  return `<!DOCTYPE html><html lang="zh-CN" class="${dark ? "dark" : "light"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><style>
    ${doc.css}
    html.light { color-scheme: light; ${lightTokens} }
    html.dark { color-scheme: dark; ${darkTokens} }
    html, body { background: transparent; color: var(--guide-ink); }
    body { margin: 0 auto; max-width: 760px; padding: 16px 4px 48px; font: 15px/1.65 "Geist Variable", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; }
    .business-guide { font: inherit; }
    .business-guide section, .business-guide footer { border-color: var(--guide-rule); margin-top: 22px; padding-top: 16px; }
    .business-guide footer, .business-guide footer small, .business-guide .series-row { color: var(--guide-secondary); }
    .business-guide .options input:checked + label { background: var(--guide-raised); border-color: var(--guide-accent); color: var(--guide-ink); }
    .business-guide .options label { border-color: var(--guide-rule); }
    .business-guide meter { appearance: none; -webkit-appearance: none; height: 5px; border-radius: 3px; overflow: hidden; background: var(--guide-track); margin: 4px 0 12px; }
    .business-guide meter::-webkit-meter-inner-element { display: block; }
    .business-guide meter::-webkit-meter-bar { height: 5px; border: 0; border-radius: 3px; background: var(--guide-track); }
    .business-guide meter::-webkit-meter-optimum-value { background: var(--guide-bar); border-radius: 3px; }
  </style></head><body>${doc.html}</body></html>`;
}

function BusinessOutlookIcon({ signal, size = 14 }: { signal: OutlookSignal; size?: number }) {
  if (signal === "positive") return <ArrowUpRightCircle size={size} strokeWidth={1.75} aria-hidden="true" />;
  if (signal === "cautious") return <AlertTriangle size={size} strokeWidth={1.75} aria-hidden="true" />;
  return <InfoCircle size={size} strokeWidth={1.75} aria-hidden="true" />;
}

const MOMENTUM_TEXT_LABEL: Record<MomentumSignal, string> = {
  accelerating: "加速",
  steady: "稳健",
  decelerating: "减速",
  investing: "投入",
};

function readBusinessDocFromUrl(): string | null {
  try {
    return new URLSearchParams(window.location.search).get("doc") || null;
  } catch {
    return null;
  }
}

function syncBusinessDocUrl(docId: string | null, push = true) {
  try {
    const url = new URL(window.location.href);
    if (docId) url.searchParams.set("doc", docId);
    else url.searchParams.delete("doc");
    const target = `${url.pathname}${url.search}${url.hash}`;
    if (target !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      if (push) window.history.pushState(null, "", target);
      else window.history.replaceState(null, "", target);
    }
  } catch {
    /* ignore history errors */
  }
}

export function AppBusiness({ ticker, refreshKey = 0, onUnauthorized, children }: Scoped) {
  const dark = useAdminDarkTheme();
  const dirFeed = usePublication<BusinessMapDirectory>(ticker, "/business-map", false, refreshKey);
  const result = usePublication<Flow>(ticker, "", true, refreshKey);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(readBusinessDocFromUrl);
  const [metricMode, setMetricMode] = useState<"revenue" | "operatingIncome">("revenue");
  const [legacyNodeId, setLegacyNodeId] = useState<string | null>(null);

  useEffect(() => {
    const onPopState = () => {
      setSelectedDocId(readBusinessDocFromUrl());
      setLegacyNodeId(null);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  function openBusinessDoc(docId: string | null) {
    setSelectedDocId(docId);
    syncBusinessDocUrl(docId, true);
    window.scrollTo(0, 0);
  }

  const directory = dirFeed?.data;
  const businesses = directory?.businesses ?? [];
  const activeDocId = selectedDocId && businesses.some(b => b.documentId === selectedDocId)
    ? selectedDocId
    : null;
  const docFeed = usePublication<BusinessMapDocument>(
    ticker,
    directory && activeDocId ? `/business-map/${encodeURIComponent(directory.publicationVersion)}/${encodeURIComponent(activeDocId)}` : null,
    false,
    refreshKey,
  );
  const activeEntry = activeDocId ? businesses.find(b => b.documentId === activeDocId) ?? null : null;
  const legacyMap = useMemo(() => buildLegacyMap(result?.data), [result?.data]);

  if (directory && businesses.length > 0 && businesses.some(b => b.businessId === directory.defaultBusinessId)) {
    const outlook = directory.companyOutlook;
    const doc = docFeed?.data;
    const hasOperatingIncome = directory.totalOperatingIncome != null
      && businesses.filter(b => b.operatingIncome != null).length >= 2;
    const mode = hasOperatingIncome ? metricMode : "revenue";

    const segmentShares = (() => {
      if (mode === "operatingIncome") {
        const positives = businesses.map(b => Math.max(0, b.operatingIncome ?? 0));
        const base = positives.reduce((sum, v) => sum + v, 0);
        return base > 0 ? positives.map(v => v / base) : [];
      }
      const revenues = businesses.map(b => Math.max(0, b.revenue ?? 0));
      const base = Math.max(directory.totalRevenue ?? 0, revenues.reduce((sum, v) => sum + v, 0));
      return base > 0 ? revenues.map(v => v / base) : [];
    })();

    const headlineValue = mode === "operatingIncome" ? directory.totalOperatingIncome : directory.totalRevenue;
    const headlineTitle = mode === "operatingIncome" ? "分部利润池与经营杠杆" : "分部收入与业务研判";
    const losingSegments = mode === "operatingIncome" ? businesses.filter(b => (b.operatingIncome ?? 0) < 0) : [];
    const revenueDifference = mode === "revenue" && directory.totalRevenue != null && businesses.every(b => b.revenue != null)
      ? directory.totalRevenue - businesses.reduce((sum, b) => sum + (b.revenue ?? 0), 0)
      : 0;

    return <div className="flex min-w-0 flex-col gap-6">
      {activeEntry ? (
        <div className="bm-detail-shell">
          <div className="bm-detail-bar">
            <div className="bm-detail-left">
              <Button type="button" variant="outline" size="sm" onClick={() => openBusinessDoc(null)}>
                <ArrowLeft size={15} strokeWidth={1.75} aria-hidden="true" />
                返回业务地图
              </Button>
              {businesses.length > 1 ? (
                <Select value={activeEntry.documentId} onValueChange={id => openBusinessDoc(id)}>
                  <SelectTrigger aria-label="切换业务板块" className="h-7 w-auto min-w-40 max-w-full text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {businesses.map(biz => (
                      <SelectItem key={biz.businessId} value={biz.documentId}>{biz.title}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <span className="text-sm font-semibold">{activeEntry.title}</span>
              )}
            </div>
            <span className="bm-period">截至 {directory.periodEnd}</span>
          </div>

          {!docFeed && <p className={muted} role="status">正在加载深度研报…</p>}
          {docFeed?.failure && <p className={muted} role="alert">读取业务详情失败，请刷新重试。</p>}
          {doc && (
            <>
              <iframe
                sandbox=""
                title={activeEntry.title}
                srcDoc={businessDocSrc(doc, dark)}
                className="bm-doc-frame"
              />
              {!doc.html.includes('id="sources"') && doc.sources.length > 0 && (
                <details className="min-w-0">
                  <summary className="cursor-pointer py-2 text-sm font-medium">参考来源（{doc.sources.length} 项）</summary>
                  <ul className="mt-2 flex flex-col gap-1.5 text-xs">
                    {doc.sources.map(src => {
                      const href = safeLink(src.url);
                      return (
                        <li key={src.id} className="flex flex-wrap items-baseline gap-2">
                          {href ? <a href={href} target="_blank" rel="noreferrer" className="underline">{src.title}</a> : <span>{src.title}</span>}
                          <span className={muted}>{src.date} · {src.locator}</span>
                        </li>
                      );
                    })}
                  </ul>
                </details>
              )}
            </>
          )}
          <ArticleTracePanel
            kind="business-guide-doc"
            ticker={ticker}
            articleKey={activeEntry.documentId}
            version={activeEntry.documentId}
            title={activeEntry.title}
            onUnauthorized={onUnauthorized}
          />
        </div>
      ) : (
        <div className="bm-guide">
          <section className="bm-overview" aria-label="业务地图总览">
            <div className="bm-overview-head">
              <time className="bm-period">截至 {directory.periodEnd}</time>
              {outlook && (
                <span className="bm-outlook-signal" data-signal={outlook.signal}>
                  <BusinessOutlookIcon signal={outlook.signal} size={14} />
                  <span>{outlook.signalLabel}</span>
                </span>
              )}
            </div>

            <p className="bm-overview-text">{directory.overview}</p>

            {outlook && (
              <>
                <p className="bm-verdict-text">{outlook.verdict}</p>

                {outlook.variantPerception && (
                  <div className="bm-variant">
                    <span className="bm-variant-label">核心预期差</span>
                    <p>{outlook.variantPerception}</p>
                  </div>
                )}

                <details className="bm-outlook-disclosure">
                  <summary className="bm-outlook-summary">
                    {outlook.marketImpliedView || outlook.whatChanged?.length ? "预期差、边际变化与追踪" : "前瞻驱动、风险与追踪"}
                  </summary>
                  <div className="bm-outlook-groups">
                    {outlook.marketImpliedView && (
                      <div className="bm-outlook-group">
                        <span className="bm-outlook-group-title">市场隐含预期</span>
                        <ul className="bm-outlook-items">
                          <li className="bm-outlook-item">
                            <span className="bm-outlook-item-icon" data-tone="muted"><ChartBar size={14} strokeWidth={1.75} aria-hidden="true" /></span>
                            <span>{outlook.marketImpliedView}</span>
                          </li>
                        </ul>
                      </div>
                    )}
                    {outlook.whatChanged && outlook.whatChanged.length > 0 && (
                      <div className="bm-outlook-group">
                        <span className="bm-outlook-group-title">本季边际变化</span>
                        <ul className="bm-outlook-items">
                          {outlook.whatChanged.map((line, i) => (
                            <li key={i} className="bm-outlook-item">
                              <span className="bm-outlook-item-icon" data-tone="shift"><BoltCircle size={14} strokeWidth={1.75} aria-hidden="true" /></span>
                              <span>{line}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <div className="bm-outlook-group">
                      <span className="bm-outlook-group-title">核心驱动</span>
                      <ul className="bm-outlook-items">
                        {outlook.keyDrivers.map((line, i) => (
                          <li key={i} className="bm-outlook-item">
                            <span className="bm-outlook-item-icon" data-tone="up"><ArrowUpRightCircle size={14} strokeWidth={1.75} aria-hidden="true" /></span>
                            <span>{line}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div className="bm-outlook-group">
                      <span className="bm-outlook-group-title">主要风险</span>
                      <ul className="bm-outlook-items">
                        {outlook.keyRisks.map((line, i) => (
                          <li key={i} className="bm-outlook-item">
                            <span className="bm-outlook-item-icon" data-tone="down"><AlertTriangle size={14} strokeWidth={1.75} aria-hidden="true" /></span>
                            <span>{line}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div className="bm-outlook-group">
                      <span className="bm-outlook-group-title">下阶段追踪</span>
                      <ul className="bm-outlook-items">
                        {outlook.watchItems.map((line, i) => (
                          <li key={i} className="bm-outlook-item">
                            <span className="bm-outlook-item-icon" data-tone="accent"><Target size={14} strokeWidth={1.75} aria-hidden="true" /></span>
                            <span>{line}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </details>
              </>
            )}
          </section>

          <section className="bm-segments" aria-label={headlineTitle}>
            <div className="bm-segments-head">
              <h2>{headlineTitle}</h2>
              {headlineValue != null && (
                <strong className="bm-segments-total" aria-label={`${mode === "operatingIncome" ? "营业利润" : "营收"}总计 ${compactMoney(headlineValue, directory.currency)}`}>
                  {compactMoney(headlineValue, directory.currency)}
                </strong>
              )}
            </div>

            {hasOperatingIncome && (
              <div className="bm-metric-tabs" role="group" aria-label="切换营收或营业利润池视角">
                <button
                  type="button"
                  className="bm-metric-tab"
                  aria-pressed={mode === "revenue"}
                  onClick={() => setMetricMode("revenue")}
                >
                  营收
                </button>
                <button
                  type="button"
                  className="bm-metric-tab"
                  aria-pressed={mode === "operatingIncome"}
                  onClick={() => setMetricMode("operatingIncome")}
                >
                  营业利润
                </button>
              </div>
            )}

            {segmentShares.length > 1 && segmentShares.some(v => v > 0) && (
              <div className="bm-share-bar" aria-hidden="true">
                {segmentShares.map((ratio, idx) => (ratio > 0 ? (
                  <div
                    key={businesses[idx]!.businessId}
                    className="bm-share-seg"
                    style={{ width: `${ratio * 100}%`, background: SEGMENT_PALETTE[idx % SEGMENT_PALETTE.length] }}
                  />
                ) : null))}
              </div>
            )}

            <div className="bm-segment-list">
              {businesses.map((biz, idx) => {
                const dotColor = SEGMENT_PALETTE[idx % SEGMENT_PALETTE.length];
                const fallbackShare = idx < segmentShares.length ? segmentShares[idx]! * 100 : null;
                const sharePct = biz.revenueSharePct ?? fallbackShare;
                const bodyCopy = biz.outlookHeadline ?? biz.summary;
                return (
                  <button
                    key={biz.businessId}
                    type="button"
                    className="bm-segment-row"
                    onClick={() => openBusinessDoc(biz.documentId)}
                  >
                    <div className="bm-segment-top">
                      <div className="bm-segment-id">
                        <span className="bm-segment-dot" style={{ background: dotColor }} aria-hidden="true" />
                        <span className="bm-segment-title">{biz.title}</span>
                        {biz.investmentRole && <span className="bm-segment-role">{biz.investmentRole}</span>}
                      </div>

                      {mode === "operatingIncome" && biz.operatingIncome != null ? (
                        <div className="bm-segment-metrics">
                          <span className={biz.operatingIncome < 0 ? "bm-segment-main-val is-loss" : "bm-segment-main-val"}>
                            {compactMoney(biz.operatingIncome, directory.currency)}
                          </span>
                          <div className="bm-segment-sub-val">
                            {biz.operatingMarginPct != null && <span>OPM {biz.operatingMarginPct.toFixed(1)}%</span>}
                            {biz.operatingIncomeSharePct != null ? (
                              <span className="bm-stat-accent">占EBIT {biz.operatingIncomeSharePct.toFixed(1)}%</span>
                            ) : biz.operatingMarginYoyPts != null ? (
                              <span className={biz.operatingMarginYoyPts >= 0 ? "bm-stat-up" : "bm-stat-down"}>
                                {biz.operatingMarginYoyPts > 0 ? "+" : ""}{biz.operatingMarginYoyPts.toFixed(1)}pp
                              </span>
                            ) : null}
                          </div>
                        </div>
                      ) : biz.revenue != null ? (
                        <div className="bm-segment-metrics">
                          <span className="bm-segment-main-val">{compactMoney(biz.revenue, directory.currency)}</span>
                          <div className="bm-segment-sub-val">
                            {sharePct != null && sharePct > 0 && <span>{sharePct.toFixed(1)}%</span>}
                            {biz.yoyGrowthPct != null ? (
                              <span className={biz.yoyGrowthPct >= 0 ? "bm-stat-up" : "bm-stat-down"}>
                                {biz.yoyGrowthPct > 0 ? "+" : ""}{biz.yoyGrowthPct.toFixed(1)}% 同比
                              </span>
                            ) : biz.qoqGrowthPct != null ? (
                              <span className={biz.qoqGrowthPct >= 0 ? "bm-stat-up" : "bm-stat-down"}>
                                {biz.qoqGrowthPct > 0 ? "+" : ""}{biz.qoqGrowthPct.toFixed(1)}% 环比
                              </span>
                            ) : null}
                          </div>
                        </div>
                      ) : null}
                    </div>

                    <p className="bm-segment-headline">{bodyCopy}</p>

                    <div className="bm-segment-foot">
                      <div className="bm-segment-signals">
                        {biz.momentumSignal && (
                          <span className="bm-momentum" data-signal={biz.momentumSignal}>
                            {biz.momentumLabel ?? MOMENTUM_TEXT_LABEL[biz.momentumSignal]}
                          </span>
                        )}
                        {biz.outlookSignal && biz.outlookLabel && (
                          <span className="bm-outlook-signal" data-signal={biz.outlookSignal}>
                            <BusinessOutlookIcon signal={biz.outlookSignal} size={13} />
                            <span>{biz.outlookLabel}</span>
                          </span>
                        )}
                      </div>
                      <span className="bm-segment-cta">
                        <span>{biz.bookmarks.length > 0 ? `深入研读 · ${biz.bookmarks.length} 节` : "深入研读"}</span>
                        <ChevronRight size={13} strokeWidth={2} aria-hidden="true" />
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            {mode === "operatingIncome" && losingSegments.length > 0 && (
              <p className="bm-segments-footnote">
                比例条仅按盈利分部绘制；亏损拖累：{losingSegments.map(b => `${b.title} ${compactMoney(b.operatingIncome, directory.currency)}`).join("、")}
              </p>
            )}
            {mode === "revenue" && Math.abs(revenueDifference) >= 1 && (
              <p className="bm-segments-footnote">
                合并营收与分部合计相差 {compactMoney(Math.abs(revenueDifference), directory.currency)}
              </p>
            )}
          </section>

          <ArticleTracePanel
            kind="business-guide-overview"
            ticker={ticker}
            articleKey={directory.publicationVersion}
            version={directory.publicationVersion}
            title={`${ticker} 业务地图总览`}
            onUnauthorized={onUnauthorized}
          />
        </div>
      )}
      <AdminDisclosure label="业务地图管理">{children}</AdminDisclosure>
    </div>;
  }

  const legacyNode = legacyMap && legacyNodeId ? findLegacyNodeById(legacyMap.nodes, legacyNodeId) : null;
  const legacyPeriod = legacyMap
    ? (legacyMap.fiscalYear != null && legacyMap.fiscalQuarter != null
        ? `${legacyMap.fiscalYear} 财年 Q${legacyMap.fiscalQuarter} · 截至 ${legacyMap.periodEnd}`
        : `截至 ${legacyMap.periodEnd}`)
    : "";

  const renderLegacyRows = (nodes: readonly LegacyNode[], currency: string, shares: readonly number[]) => (
    <div className="bm-segment-list">
      {nodes.map((node, idx) => {
        const dotColor = SEGMENT_PALETTE[idx % SEGMENT_PALETTE.length];
        const share = shares[idx];
        const content = (
          <>
            <div className="bm-legacy-row-main">
              <div className="bm-legacy-row-title">
                {shares.length > 0 && <span className="bm-segment-dot" style={{ background: dotColor }} aria-hidden="true" />}
                <span>{node.name}</span>
              </div>
              {node.gloss && <span className="bm-legacy-row-gloss">{node.gloss}</span>}
            </div>
            <div className="bm-legacy-row-trail">
              {node.revenue != null && (
                <div className="bm-segment-metrics">
                  <span className="bm-segment-main-val">{compactMoney(node.revenue, currency)}</span>
                  {share != null && <span className="bm-segment-sub-val">{(share * 100).toFixed(1)}%</span>}
                </div>
              )}
              {node.hasDetails && <ChevronRight size={14} strokeWidth={1.75} className="text-muted-foreground" aria-hidden="true" />}
            </div>
          </>
        );
        return node.hasDetails ? (
          <button key={node.id} type="button" className="bm-legacy-row" onClick={() => { setLegacyNodeId(node.id); window.scrollTo(0, 0); }}>
            {content}
          </button>
        ) : (
          <div key={node.id} className="bm-legacy-row">{content}</div>
        );
      })}
    </div>
  );

  return <div className="flex min-w-0 flex-col gap-6">
    {legacyMap ? (
      legacyNode ? (
        <div className="bm-legacy">
          <div>
            <Button type="button" variant="outline" size="sm" onClick={() => setLegacyNodeId(null)}>
              <ArrowLeft size={15} strokeWidth={1.75} aria-hidden="true" />
              返回业务构成
            </Button>
          </div>
          <div className="bm-legacy-detail-head">
            <h2>{legacyNode.name}</h2>
            {legacyNode.gloss && <span className={muted}>{legacyNode.gloss}</span>}
            {legacyNode.revenue != null && (
              <span className="text-sm font-semibold tabular-nums">营收 {compactMoney(legacyNode.revenue, legacyMap.currency)}</span>
            )}
          </div>
          {legacyNode.summary && <p className="bm-legacy-summary">{legacyNode.summary}</p>}
          {legacyNode.revenueModels.length > 0 && (
            <section className="bm-legacy-section" aria-label="收入模式">
              <h3>收入模式</h3>
              <dl className="bm-legacy-models">
                {legacyNode.revenueModels.map((model, idx) => (
                  <div key={`${model.label}-${idx}`}>
                    <dt>{model.label}</dt>
                    <dd>{model.text}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
          {legacyNode.children.length > 0 && (
            <section className="bm-legacy-section" aria-label="下属业务及产品">
              <h3>下属业务及产品</h3>
              {renderLegacyRows(legacyNode.children, legacyMap.currency, [])}
            </section>
          )}
          {legacyNode.sources.length > 0 && (
            <section className="bm-legacy-section" aria-label="来源">
              <h3>来源</h3>
              <ul className="flex flex-col gap-1.5 text-sm">
                {legacyNode.sources.map(src => (
                  <li key={src.url}><a href={src.url} target="_blank" rel="noreferrer" className="underline">{src.title}</a></li>
                ))}
              </ul>
            </section>
          )}
        </div>
      ) : (
        <div className="bm-legacy">
          <div className="bm-legacy-head">
            <div className="bm-legacy-title">
              <h2>业务构成</h2>
              <time className="bm-period">{legacyPeriod}</time>
            </div>
            {legacyMap.totalRevenue != null && (
              <div className="bm-legacy-total">
                <span>总营收</span>
                <strong>{compactMoney(legacyMap.totalRevenue, legacyMap.currency)}</strong>
              </div>
            )}
          </div>
          {legacyMap.shares.length > 1 && (
            <div className="bm-share-bar" aria-hidden="true">
              {legacyMap.shares.map((ratio, idx) => (ratio > 0 ? (
                <div
                  key={legacyMap.nodes[idx]!.id}
                  className="bm-share-seg"
                  style={{ width: `${ratio * 100}%`, background: SEGMENT_PALETTE[idx % SEGMENT_PALETTE.length] }}
                />
              ) : null))}
            </div>
          )}
          {renderLegacyRows(legacyMap.nodes, legacyMap.currency, legacyMap.shares)}
          {legacyMap.sources.length > 0 && (
            <section className="bm-legacy-section" aria-label="来源">
              <h3>来源</h3>
              <ul className="flex flex-col gap-1.5 text-sm">
                {legacyMap.sources.map(src => (
                  <li key={src.url}><a href={src.url} target="_blank" rel="noreferrer" className="underline">{src.title}</a></li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )
    ) : status(dirFeed?.failure && result?.failure ? result : result, "暂无已发布业务地图")}
    {result?.data?.tree && result.data.layers?.tree !== false && <ArticleTracePanel
      kind="business-tree"
      ticker={ticker}
      articleKey={ticker}
      version={result.data.tree.generatedAt}
      title={`${ticker} 业务脑图`}
      onUnauthorized={onUnauthorized}
    />}
    <AdminDisclosure label="业务地图管理">{children}</AdminDisclosure>
  </div>;
}

const incomeLabels: Record<string, string> = { revenue: "营收", cost: "营收成本", gross: "毛利润", research: "研发费用", sales: "销售费用", administration: "管理费用", operatingExpenses: "经营费用", operating: "经营利润", other: "非经营损益", pretax: "税前利润", tax: "所得税", net: "净利润" };
type LineItem = [string, string | number | null | undefined];
function financialTable(title: string, rows: LineItem[], currency?: string, scale?: number) {
  return rows.length ? <Table><TableCaption className={caption}>{title}</TableCaption><TableHeader><TableRow><TableHead>科目</TableHead><TableHead className="text-right">金额</TableHead></TableRow></TableHeader>
    <TableBody>{rows.map(([name, value], index) => <TableRow key={`${name}:${index}`}><TableCell>{name}</TableCell><TableCell className="text-right tabular-nums">{money(value, currency, scale)}</TableCell></TableRow>)}</TableBody></Table> : <p className={muted}>暂无{title}</p>;
}

export function AppStatements({ ticker, refreshKey = 0, children }: Scoped) {
  const flow = usePublication<Flow>(ticker, "", true, refreshKey), capital = usePublication<CapitalResponse>(ticker, "/capital", true, refreshKey);
  const [period, setPeriod] = useState(""), [comparison, setComparison] = useState("qoq");
  const quarters = flow?.data?.flow?.quarters ?? [];
  const caps = capital?.data?.capital?.quarters ?? [];
  const periods = [...new Set([...quarters, ...caps].map(q => q.periodEnd))].sort().reverse();
  const active = period || periods[0];
  const income = quarters.find(q => q.periodEnd === active);
  const current = caps.find(q => q.periodEnd === active);
  const cash = current?.cashFlow ?? current?.yearToDate, balance = current?.balanceSheet;
  const incomeRows: LineItem[] = Object.entries(income?.figures ?? {}).map(([key, figure]) => [incomeLabels[key] ?? key, figure.value]);
  const expenseRows: LineItem[] = (income?.expenseComponents ?? []).map(component => [component.name, component.amount.value]);
  const history = [...new Map([...(flow?.data?.reports?.quarters ?? []), ...quarters].map(q => [q.periodEnd, q])).values()].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
  const trend = history.map((q, index) => {
    const expected = shiftQuarter(q.periodEnd, comparison === "yoy" ? -4 : -1);
    const previous = history.slice(0, index).reverse().find(item => Math.abs(Date.parse(item.periodEnd) - Date.parse(expected)) <= 10 * 86400000);
    const revenue = q.figures.revenue, older = previous?.figures.revenue;
    const value = revenue?.value == null ? null : Number(revenue.value) * q.scale;
    const base = older?.value == null ? null : Number(older.value) * (previous?.scale ?? 1);
    return { period: q.label || q.periodEnd, revenue: value, growth: value != null && base && q.currency === previous?.currency &&
      revenue?.comparabilityKey && revenue.comparabilityKey === older?.comparabilityKey && !q.basisChanges?.includes("revenue") ? (value / base - 1) * 100 : null };
  });
  const cashTrend = [...caps].reverse().map(q => ({ period: q.periodEnd, cash: q.cashFlow?.operating?.total == null ? null : Number(q.cashFlow.operating.total) }));
  const cashRows: LineItem[] = cash ? ([["经营活动现金流", cash.operating], ["投资活动现金流", cash.investing], ["融资活动现金流", cash.financing]] as const).flatMap(([label, group]) => [[label, group?.total], ...(group?.lines ?? []).map(row => [row.label, row.value] as LineItem)]) : [];
  const balanceRows: LineItem[] = balance ? [...balance.assets, ...balance.liabilities, ...balance.equity].map(row => [row.label, row.value]) : [];
  return <div className="flex min-w-0 flex-col gap-6">
    {!!periods.length && (
      <div className="flex flex-wrap items-center gap-3">
        <Select value={active} onValueChange={setPeriod}>
          <SelectTrigger aria-label="选择财季" className="w-36"><SelectValue /></SelectTrigger>
          <SelectContent>{periods.map(date => <SelectItem key={date} value={date}>{date}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={comparison} onValueChange={setComparison}>
          <SelectTrigger aria-label="增长比较基准" className="w-24"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="qoq">环比</SelectItem><SelectItem value="yoy">同比</SelectItem></SelectContent>
        </Select>
      </div>
    )}
    {periods.length ? <Tabs defaultValue="income">
      <TabsList><TabsTrigger value="income">利润表</TabsTrigger><TabsTrigger value="cash">现金流</TabsTrigger><TabsTrigger value="balance">资产负债表</TabsTrigger></TabsList>
      <TabsContent value="income" className="flex flex-col gap-6">
        {trend.some(row => row.revenue != null) && <ChartContainer className="aspect-auto h-52 w-full" config={{ revenue: { label: "营收", color: "var(--primary)" } }}>
          <BarChart accessibilityLayer data={trend}><CartesianGrid vertical={false}/><XAxis dataKey="period" minTickGap={24}/><ChartTooltip content={<ChartTooltipContent/>}/><Bar dataKey="revenue" fill="var(--color-revenue)" isAnimationActive={false}/></BarChart>
        </ChartContainer>}
        {trend.some(row => row.growth != null) && <ChartContainer className="aspect-auto h-44 w-full" config={{ growth: { label: comparison === "yoy" ? "同比变化 (%)" : "环比变化 (%)", color: "var(--primary)" } }}>
          <LineChart accessibilityLayer data={trend}><CartesianGrid vertical={false}/><XAxis dataKey="period" minTickGap={24}/><YAxis width={48} tickFormatter={value => `${value}%`}/><ChartTooltip content={<ChartTooltipContent/>}/><Line dataKey="growth" stroke="var(--color-growth)" isAnimationActive={false}/></LineChart>
        </ChartContainer>}
        {financialTable("利润表", incomeRows, income?.currency, income?.scale)}
        {!!expenseRows.length && financialTable("经营费用", expenseRows, income?.currency, income?.scale)}
      </TabsContent>
      <TabsContent value="cash" className="flex flex-col gap-6">
        {cashTrend.some(row => row.cash != null) && <ChartContainer className="aspect-auto h-52 w-full" config={{ cash: { label: "经营现金流", color: "var(--primary)" } }}><BarChart accessibilityLayer data={cashTrend}><CartesianGrid vertical={false}/><XAxis dataKey="period" minTickGap={24}/><ChartTooltip content={<ChartTooltipContent/>}/><Bar dataKey="cash" fill="var(--color-cash)" isAnimationActive={false}/></BarChart></ChartContainer>}
        {cash && !current?.cashFlow && <p className={muted}>年初至今</p>}{financialTable("现金流", cashRows, cash?.currency)}
      </TabsContent>
      <TabsContent value="balance">{financialTable("资产负债表", balanceRows, balance?.currency)}</TabsContent>
    </Tabs> : status(flow?.failure ? flow : capital?.failure ? capital : flow && capital ? flow : undefined, "暂无财务报表")}
    <AdminDisclosure label="财务数据管理">{children}</AdminDisclosure>
  </div>;
}

export function AppEvents({ ticker, onOpenStream }: { ticker: string; onOpenStream?: () => void }) {
  return (
    <section className="flex flex-col items-start gap-3" data-ticker={ticker} aria-label="事件流">
      <p className={muted}>暂无外部事件</p>
      {onOpenStream && (
        <Button type="button" size="sm" variant="outline" onClick={onOpenStream}>
          前往动态
        </Button>
      )}
    </section>
  );
}

export { AppValuation } from "./valuation-stage";
