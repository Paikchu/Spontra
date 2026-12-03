import { Suspense, lazy, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowDown, ArrowDownRightCircle, ArrowLeft, ArrowUp, ArrowUpRightCircle, Docs, FileText, User } from "reicon-react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { Button } from "@/web/shared/ui/button";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/web/shared/ui/chart";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/web/shared/ui/select";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/web/shared/ui/tabs";
import { AdminDisclosure } from "./admin-disclosure";
import type { PublicFilingDigest, PublicFilingDetail } from "@/src/agents/company/earnings/filings-contract";
import type { CompanyEvent, EventsResponse } from "@/src/agents/company/earnings/sec-events/events-contract";
import type { CapitalResponse } from "@/src/foundation/financials/capital-structure-contract";
import type { BusinessFlowQuarter } from "@/src/foundation/financials/business-flow-contract";
import type { BusinessTree, TreeNode } from "@/src/agents/company/business/tree-contract";
import type { BusinessMapDirectory, BusinessMapDocument } from "@/src/agents/company/business/publication/contract";
import { ArtifactDocumentFrame } from "@/web/preview/ArtifactFrame";
import { ArticleTracePanel } from "./article-trace";
import {
  findBenchmarkForFiling,
  findBenchmarksForTicker,
  formatScore,
  getVersionReviews,
  summarizeTrack,
  type BenchmarkVersion,
} from "./report-benchmark-model";
import "@/web/preview/article-preview.css";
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
function safeLink(value: string | null | undefined) { return value?.startsWith("https://") ? value : undefined; }
function status(result: { failure?: boolean } | undefined, empty: string) {
  return <p className={muted} role={result?.failure ? "alert" : "status"}>{result?.failure ? "读取失败，请刷新重试" : !result ? "加载中…" : empty}</p>;
}
function fmtDateTime(value: string | null | undefined) {
  if (!value) return "—";
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  return new Date(ms).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

type PreviewWidth = "auto" | "1024" | "390";
type StreamRouteState = {
  filingId: string | null;
  av: number | null;
  ah: string | null;
  bv: string | null;
  bm: boolean;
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
    return {
      filingId,
      av: validAv && validAh ? validAv : null,
      ah: validAv && validAh ? validAh : null,
      bv: params.get("bv") || null,
      bm: params.get("bm") === "1",
      autoBenchmark: params.get("benchmark") === "1",
    };
  } catch {
    return { filingId: null, av: null, ah: null, bv: null, bm: false, autoBenchmark: false };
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
    setOrDel("bm", next.filingId && next.bm ? "1" : null);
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

function BenchmarkArticleBody({
  version,
  previewWidth,
  mdMode,
  title,
}: {
  version: BenchmarkVersion;
  previewWidth: PreviewWidth;
  mdMode: "rendered" | "raw";
  title: string;
}) {
  if (version.rawArticle.format === "html") {
    return (
      <div className="stream-viewport-stage">
        <div className="stream-viewport-frame" data-width={previewWidth}>
          <iframe
            className="stream-html-frame"
            sandbox=""
            title={`${title} v${version.versionNumber}`}
            srcDoc={version.rawArticle.content}
          />
        </div>
      </div>
    );
  }
  if (version.rawArticle.format === "markdown" && mdMode === "rendered") {
    return (
      <div className="stream-md-article">
        <Markdown remarkPlugins={[remarkGfm]}>{version.rawArticle.content || "（该版本未附带原始文章正文）"}</Markdown>
      </div>
    );
  }
  return <pre className="stream-raw-pre">{version.rawArticle.content || "（该版本未附带原始文章正文）"}</pre>;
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
  const filings = usePublication<Feed>(ticker, "/filings", true, refreshKey), events = usePublication<EventsResponse>(ticker, "/events", true, refreshKey);
  const [mode, setMode] = useState<string>(initialTab);
  const [routeState, setRouteState] = useState<StreamRouteState>(readStreamRouteFromUrl);
  const [dismissedAutoBenchmark, setDismissedAutoBenchmark] = useState(false);
  const [benchmarkPanelState, setBenchmarkPanelState] = useState<{ filingId: string; open: boolean | null }>({ filingId: "", open: null });
  const [compareState, setCompareState] = useState<{ entryKey: string; versionId: string }>({ entryKey: "", versionId: "auto" });
  const [compareLeft, setCompareLeft] = useState(false);
  const [previewWidth, setPreviewWidth] = useState<PreviewWidth>("auto");
  const [mdMode, setMdMode] = useState<"rendered" | "raw">("rendered");
  const [retryNonce, setRetryNonce] = useState(0);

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

  const isD1Historical = Boolean(active && !isInsider && routeState.av != null && routeState.ah && !routeState.bm);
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
    () => (matchedBenchmark ? [...matchedBenchmark.versions].sort((a, b) => a.versionNumber - b.versionNumber) : []),
    [matchedBenchmark],
  );
  const activeBenchmarkVersion = useMemo(() => {
    if (!benchmarkVersions.length) return null;
    if (routeState.bv) {
      const found = benchmarkVersions.find(v => v.versionId === routeState.bv);
      if (found) return found;
    }
    return benchmarkVersions[benchmarkVersions.length - 1]!;
  }, [benchmarkVersions, routeState.bv]);

  const benchmarkEntryKey = matchedBenchmark?.benchmarkKey ?? "";
  const compareVersionId = compareState.entryKey === benchmarkEntryKey ? compareState.versionId : "auto";
  const compareBenchmarkVersion = useMemo(() => {
    if (!activeBenchmarkVersion || benchmarkVersions.length < 2 || compareVersionId === "none") return null;
    if (compareVersionId !== "auto") {
      return benchmarkVersions.find(v => v.versionId === compareVersionId && v.versionId !== activeBenchmarkVersion.versionId) ?? null;
    }
    const idx = benchmarkVersions.findIndex(v => v.versionId === activeBenchmarkVersion.versionId);
    return idx > 0 ? benchmarkVersions[idx - 1]! : null;
  }, [activeBenchmarkVersion, benchmarkVersions, compareVersionId]);

  const artifactVersions = detail?.data?.artifactVersions ?? [];
  const leftBenchmarkVersion = routeState.bm && activeBenchmarkVersion ? activeBenchmarkVersion : null;
  const isShowingHistorical = Boolean(leftBenchmarkVersion || isD1Historical);

  const displayedDetail = isD1Historical ? (historicalDetail?.data ?? detail?.data) : detail?.data;
  const liveArtifact = detail?.data?.artifact ?? null;
  const displayedArtifact = isD1Historical ? (historicalDetail?.data?.artifact ?? liveArtifact) : liveArtifact;
  const historicalD1Loading = Boolean(isD1Historical && !historicalDetail);
  const historicalD1Error = Boolean(isD1Historical && historicalDetail?.failure);

  const bundle = displayedDetail?.filing?.reportBundle ?? detail?.data?.filing?.reportBundle;
  const bundleSources = bundle?.sources ?? [];
  const bundleVersion = bundle?.version;
  const insider = active?.event?.insider;

  const defaultShowBenchmark = Boolean(matchedBenchmark || routeState.autoBenchmark);
  const showBenchmark = Boolean(
    active
    && !isInsider
    && (benchmarkPanelState.filingId === active.id && benchmarkPanelState.open !== null
      ? benchmarkPanelState.open
      : defaultShowBenchmark),
  );

  function updateRoute(next: StreamRouteState, push = true) {
    setRouteState(next);
    syncStreamRouteUrl(next, push);
  }

  function openStory(item: Story) {
    setDismissedAutoBenchmark(false);
    setCompareLeft(false);
    updateRoute({
      filingId: item.id,
      av: null,
      ah: null,
      bv: null,
      bm: false,
      autoBenchmark: false,
    });
  }

  function closeStory() {
    setDismissedAutoBenchmark(true);
    setCompareLeft(false);
    updateRoute({
      filingId: null,
      av: null,
      ah: null,
      bv: null,
      bm: false,
      autoBenchmark: false,
    });
  }

  function returnToLive() {
    if (!active) return;
    setCompareLeft(false);
    updateRoute({
      filingId: active.id,
      av: null,
      ah: null,
      bv: activeBenchmarkVersion?.versionId ?? routeState.bv,
      bm: false,
      autoBenchmark: false,
    });
  }

  function selectD1Edition(subject: string, version: number, hash: string) {
    if (!active) return;
    const isHead = artifactVersions.some(v => v.subject === subject && v.version === version && v.hash === hash && v.isCurrent);
    const linkedBm = benchmarkVersions.find(v => v.artifactVersion === version && (!v.artifactHash || v.artifactHash === hash));
    setCompareLeft(false);
    updateRoute({
      filingId: active.id,
      av: isHead ? null : version,
      ah: isHead ? null : hash,
      bv: linkedBm?.versionId ?? activeBenchmarkVersion?.versionId ?? routeState.bv,
      bm: false,
      autoBenchmark: false,
    });
  }

  function selectBenchmarkVersion(versionId: string) {
    if (!active) return;
    const bmVer = benchmarkVersions.find(v => v.versionId === versionId);
    const linkedD1 = bmVer?.artifactVersion != null
      ? artifactVersions.find(v => v.version === bmVer.artifactVersion && (!bmVer.artifactHash || v.hash === bmVer.artifactHash))
      : undefined;
    if (linkedD1) {
      updateRoute({
        filingId: active.id,
        av: linkedD1.isCurrent ? null : linkedD1.version,
        ah: linkedD1.isCurrent ? null : linkedD1.hash,
        bv: versionId,
        bm: false,
        autoBenchmark: false,
      });
      return;
    }
    updateRoute({
      filingId: active.id,
      av: null,
      ah: null,
      bv: versionId,
      bm: true,
      autoBenchmark: false,
    });
  }

  const d1OptionKey = (v: { subject: string; version: number; hash: string }) => `d1|${v.subject}|${v.version}|${v.hash}`;

  const selectValue = (() => {
    if (leftBenchmarkVersion) return `bm:${leftBenchmarkVersion.versionId}`;
    if (isD1Historical && routeState.av && routeState.ah) {
      const found = artifactVersions.find(v => v.version === routeState.av && v.hash === routeState.ah);
      if (found) return d1OptionKey(found);
    }
    const head = artifactVersions.find(v => v.isCurrent);
    if (head) return d1OptionKey(head);
    return "live";
  })();

  const hasVersionChoices = artifactVersions.length > 0 || benchmarkVersions.length > 0;
  const leftIsHtml = Boolean(
    leftBenchmarkVersion
      ? leftBenchmarkVersion.rawArticle.format === "html"
      : displayedArtifact,
  );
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
    {!active && mode === "statements" && statements ? statements : active ? <article className="flex min-w-0 flex-col gap-4">
      <div className="stream-detail-bar">
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={closeStory}>
            <ArrowLeft size={15} strokeWidth={1.75} aria-hidden="true" />
            返回动态
          </Button>
          <span className={muted}>
            {active.date} · {active.isEarnings ? ["财报研读", active.periodLabel].filter(Boolean).join(" · ") : active.form}
          </span>
        </div>

        {!isInsider && (
          <div className="stream-detail-controls">
            {hasVersionChoices && (
              <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
                <label htmlFor={versionSelectId} className="shrink-0 text-xs font-medium text-muted-foreground">文章版本</label>
                <div className="stream-version-select">
                  <Select
                    value={selectValue}
                    onValueChange={val => {
                      if (val === "live") returnToLive();
                      else if (val.startsWith("d1|")) {
                        const target = artifactVersions.find(v => d1OptionKey(v) === val);
                        if (target) selectD1Edition(target.subject, target.version, target.hash);
                      } else if (val.startsWith("bm:")) {
                        selectBenchmarkVersion(val.slice(3));
                      }
                    }}
                  >
                    <SelectTrigger id={versionSelectId} aria-label="切换财报分析历史版本" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {artifactVersions.length === 0 && <SelectItem value="live">当前线上版本</SelectItem>}
                      {artifactVersions.length > 0 && (
                        <SelectGroup>
                          <SelectLabel>线上发布版本 ({artifactVersions.length})</SelectLabel>
                          {artifactVersions.map(v => {
                            const key = d1OptionKey(v);
                            return (
                              <SelectItem key={key} value={key}>
                                {v.isCurrent ? "[当前线上] " : "历史版本 "}v{v.version} · {fmtDateTime(v.publishedAt)} · {v.hash.slice(0, 7)}
                              </SelectItem>
                            );
                          })}
                        </SelectGroup>
                      )}
                      {artifactVersions.length > 0 && benchmarkVersions.length > 0 && <SelectSeparator />}
                      {benchmarkVersions.length > 0 && (
                        <SelectGroup>
                          <SelectLabel>评测历史快照 ({benchmarkVersions.length})</SelectLabel>
                          {[...benchmarkVersions].reverse().map(v => {
                            const vReviews = getVersionReviews(v);
                            const vc = summarizeTrack(vReviews, "content");
                            const vv = summarizeTrack(vReviews, "visual");
                            return (
                              <SelectItem key={`bm:${v.versionId}`} value={`bm:${v.versionId}`}>
                                评测 v{v.versionNumber}{v.isBaseline ? " (基线)" : ""} · {fmtDateTime(v.createdAt)}
                                {vc ? ` · 内 ${formatScore(vc.meanScore)}` : ""}
                                {vv ? ` · 视 ${formatScore(vv.meanScore)}` : ""}
                              </SelectItem>
                            );
                          })}
                        </SelectGroup>
                      )}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}
            {isShowingHistorical && (
              <Button type="button" size="sm" variant="outline" onClick={returnToLive}>
                返回当前线上
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant={showBenchmark ? "secondary" : "outline"}
              aria-pressed={showBenchmark}
              onClick={() => setBenchmarkPanelState({ filingId: active.id, open: !showBenchmark })}
            >
              {showBenchmark ? "收起报告评测" : matchedBenchmark ? "报告评测" : "评分标准与评测"}
            </Button>
          </div>
        )}
      </div>

      <div className="stream-split" data-split={showBenchmark ? "true" : undefined}>
        <div className="stream-article-pane">
          {!isInsider && (displayedArtifact || leftBenchmarkVersion) && (
            <div className="stream-pane-head">
              <div className="stream-pane-title">
                {leftBenchmarkVersion ? (
                  <span className="ra-badge" data-status="caution">
                    评测快照 v{leftBenchmarkVersion.versionNumber}{leftBenchmarkVersion.isBaseline ? " · 基线" : ""} ({leftBenchmarkVersion.rawArticle.format})
                  </span>
                ) : isD1Historical && displayedArtifact ? (
                  <span className="ra-badge" data-status="caution">
                    历史发布 v{displayedArtifact.version} · {fmtDateTime(displayedArtifact.publishedAt)}
                  </span>
                ) : displayedArtifact ? (
                  <span className="ra-badge" data-status="reviewed">
                    当前线上 v{displayedArtifact.version}
                  </span>
                ) : null}
              </div>

              <div className="stream-pane-actions">
                {leftBenchmarkVersion && compareBenchmarkVersion && (
                  <Button
                    type="button"
                    size="sm"
                    variant={compareLeft ? "secondary" : "outline"}
                    aria-pressed={compareLeft}
                    onClick={() => setCompareLeft(c => !c)}
                  >
                    {compareLeft ? "切回单栏" : `与 v${compareBenchmarkVersion.versionNumber} 对照`}
                  </Button>
                )}
                {leftBenchmarkVersion && leftBenchmarkVersion.rawArticle.format === "markdown" && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setMdMode(m => m === "rendered" ? "raw" : "rendered")}
                  >
                    {mdMode === "rendered" ? "源码" : "排版"}
                  </Button>
                )}
                {leftIsHtml && (
                  <div className="flex flex-wrap gap-1" role="group" aria-label="原文预览宽度">
                    {(["auto", "1024", "390"] as const).map(w => (
                      <Button
                        key={w}
                        type="button"
                        size="sm"
                        variant={previewWidth === w ? "secondary" : "outline"}
                        aria-pressed={previewWidth === w}
                        onClick={() => setPreviewWidth(w)}
                      >
                        {w === "auto" ? "自适应" : `${w}px`}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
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
                <Button type="button" size="sm" variant="outline" onClick={returnToLive}>返回当前线上</Button>
              </div>
            </div>
          )}

          {leftBenchmarkVersion ? (
            compareLeft && compareBenchmarkVersion ? (
              <div className="stream-compare-grid" data-compare="true">
                <div className="stream-article-box">
                  <div className="stream-article-box-head">
                    <span>对照 v{compareBenchmarkVersion.versionNumber}{compareBenchmarkVersion.isBaseline ? " (基线)" : ""}</span>
                    <span className="ra-mono">{compareBenchmarkVersion.rawArticle.format}</span>
                  </div>
                  <BenchmarkArticleBody
                    version={compareBenchmarkVersion}
                    previewWidth={previewWidth}
                    mdMode={mdMode}
                    title={active.title}
                  />
                </div>
                <div className="stream-article-box">
                  <div className="stream-article-box-head">
                    <span>当前 v{leftBenchmarkVersion.versionNumber}{leftBenchmarkVersion.isBaseline ? " (基线)" : ""}</span>
                    <span className="ra-mono">{leftBenchmarkVersion.rawArticle.format}</span>
                  </div>
                  <BenchmarkArticleBody
                    version={leftBenchmarkVersion}
                    previewWidth={previewWidth}
                    mdMode={mdMode}
                    title={active.title}
                  />
                </div>
              </div>
            ) : (
              <BenchmarkArticleBody
                version={leftBenchmarkVersion}
                previewWidth={previewWidth}
                mdMode={mdMode}
                title={active.title}
              />
            )
          ) : (
            <>
              {!displayedArtifact && (
                <div className="stream-fallback-head">
                  <h2 className="stream-fallback-title">{active.title}</h2>
                  {active.overallSignal && <StreamOverallSignal signal={active.overallSignal} />}
                </div>
              )}
              {displayedArtifact ? (
                <>
                  <div className="stream-viewport-stage">
                    <div className="stream-viewport-frame" data-width={previewWidth}>
                      <ArtifactDocumentFrame key={displayedArtifact.hash} artifact={displayedArtifact} hostTitle={active.title}/>
                    </div>
                  </div>
                  {bundleSources.length > 0 && <div className="stream-sources-block">
                    <span className={muted}>数据来源{bundleVersion ? ` · v${bundleVersion}` : ""}</span>
                    {bundleSources.map((src, idx) => {
                      const href = safeLink(src.edgarUrl ?? src.url);
                      const ver = src.incorporatedInVersion ? ` · v${src.incorporatedInVersion}` : "";
                      const label = `${src.form} · ${src.filingDate}${src.title ? ` · ${src.title}` : ""}${ver}`;
                      return href ? <a key={`${src.sourceId ?? src.accessionNumber ?? idx}`} className="underline" href={href} target="_blank" rel="noreferrer">{label}</a> : <span key={`${src.sourceId ?? src.accessionNumber ?? idx}`} className={muted}>{label}</span>;
                    })}
                  </div>}
                </>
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
                  {(bundleSources.length > 0 || safeLink(active.event?.edgarUrl ?? active.filing?.edgarUrl)) && (
                    <div className="stream-sources-block">
                      <span className={muted}>数据来源{bundleVersion ? ` · v${bundleVersion}` : ""}</span>
                      {bundleSources.length > 0 ? bundleSources.map((src, idx) => {
                        const href = safeLink(src.edgarUrl ?? src.url);
                        return href ? <a key={`${src.accessionNumber ?? idx}`} className="underline" href={href} target="_blank" rel="noreferrer">{src.form} · {src.filingDate}</a> : null;
                      }) : (
                        <a className="underline" href={safeLink(active.event?.edgarUrl ?? active.filing?.edgarUrl)} target="_blank" rel="noreferrer">SEC 原始文件</a>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {showBenchmark && (
          <aside className="stream-benchmark-pane" aria-label="报告评测对照面板">
            <Suspense fallback={<p className={muted} role="status">正在加载报告评测…</p>}>
              <ReportBenchmark
                ticker={ticker}
                entry={matchedBenchmark ?? null}
                selectedVersionId={activeBenchmarkVersion?.versionId}
                onSelectVersionId={selectBenchmarkVersion}
                compareVersionId={compareVersionId}
                onCompareVersionIdChange={id => setCompareState({ entryKey: benchmarkEntryKey, versionId: id })}
                embedded
              />
            </Suspense>
          </aside>
        )}
      </div>

      {!insider && detail && <ArticleTracePanel
        kind="filing-report"
        ticker={ticker}
        articleKey={displayedArtifact?.subject ?? bundle?.artifactSubject ?? active.id}
        version={displayedArtifact?.version != null ? String(displayedArtifact.version) : bundleVersion != null ? String(bundleVersion) : detail.data?.filing?.reportVersion ?? null}
        accession={detail.data?.filing?.accessionNumber ?? active.id}
        title={active.title}
        onUnauthorized={onUnauthorized}
      />}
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
function businessNode(node: TreeNode) {
  return <li key={node.id} className="flex flex-col gap-2">
    <strong>{node.name}</strong><p>{node.summary?.text ?? node.gloss}</p>
    {node.revenue?.map(item => <p key={item.label}>{item.label}：{item.text}</p>)}
    {node.children.length > 0 && <ul className="ml-4 flex flex-col gap-3">{node.children.map(businessNode)}</ul>}
  </li>;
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
  const vars = dark
    ? "--guide-ink: #f4f4f5; --guide-secondary: #a1a1aa; --guide-rule: rgba(255,255,255,.14); --guide-raised: rgba(255,255,255,.06); --guide-accent: #a1b5ff; --guide-up: #4ade80; --guide-down: #f87171; --guide-shift: #fbbf24; --guide-track: rgba(255,255,255,.12); --guide-bar: #a1b5ff;"
    : "--guide-ink: #181818; --guide-secondary: #666; --guide-rule: rgba(0,0,0,.12); --guide-raised: rgba(0,0,0,.04); --guide-accent: #264ba9; --guide-up: #15803d; --guide-down: #b91c1c; --guide-shift: #b45309; --guide-track: rgba(0,0,0,.1); --guide-bar: #264ba9;";
  return `<!DOCTYPE html><html lang="zh-CN"${dark ? ' class="dark"' : ""}><head><meta charset="utf-8"><style>
    :root { color-scheme: ${dark ? "dark" : "light"}; ${vars} }
    body { margin: 0; padding: 20px; font-family: system-ui, -apple-system, "PingFang SC", sans-serif; color: var(--guide-ink); background: transparent; }
    ${doc.css}
  </style></head><body>${doc.html}</body></html>`;
}

export function AppBusiness({ ticker, refreshKey = 0, onUnauthorized, children }: Scoped) {
  const dark = useAdminDarkTheme();
  const dirFeed = usePublication<BusinessMapDirectory>(ticker, "/business-map", false, refreshKey);
  const result = usePublication<Flow>(ticker, "", true, refreshKey);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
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

  if (directory && businesses.length > 0) {
    const outlook = directory.companyOutlook;
    const doc = docFeed?.data;
    return <div className="flex min-w-0 flex-col gap-6">
      {activeEntry ? (
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setSelectedDocId(null)}>
              <ArrowLeft size={15} strokeWidth={1.75} aria-hidden="true" />
              返回业务地图
            </Button>
            <span className={muted}>截至 {directory.periodEnd} · {activeEntry.title}</span>
          </div>
          {!docFeed && <p className={muted} role="status">正在加载业务详情…</p>}
          {docFeed?.failure && <p className={muted} role="alert">读取业务详情失败，请刷新重试。</p>}
          {doc && (
            <>
              <iframe
                sandbox=""
                title={activeEntry.title}
                srcDoc={businessDocSrc(doc, dark)}
                className="h-[72vh] min-h-[40rem] w-full resize-y border-0 bg-transparent"
              />
              {doc.sources.length > 0 && (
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
        <>
          <section className="flex flex-col gap-3" aria-label="业务地图总览">
            <time className={muted}>截至 {directory.periodEnd}</time>
            <div className="flex flex-wrap gap-6 text-sm tabular-nums">
              {directory.totalRevenue != null && (
                <span>总营收 <strong>{money(directory.totalRevenue, directory.currency)}</strong></span>
              )}
              {directory.totalOperatingIncome != null && (
                <span>营业利润 <strong>{money(directory.totalOperatingIncome, directory.currency)}</strong></span>
              )}
            </div>
            <p className="max-w-[78ch] text-sm leading-relaxed text-muted-foreground">{directory.overview}</p>
            {outlook && (
              <details className="pt-2">
                <summary className="cursor-pointer text-sm font-medium">
                  综合前瞻：{outlook.signalLabel} · {outlook.verdict}
                </summary>
                <div className="mt-3 space-y-2 text-xs text-muted-foreground">
                  {outlook.marketImpliedView && <p><strong className="text-foreground">市场共识：</strong>{outlook.marketImpliedView}</p>}
                  {outlook.variantPerception && <p><strong className="text-foreground">非共识：</strong>{outlook.variantPerception}</p>}
                  {outlook.whatChanged?.length ? <p><strong className="text-foreground">近期变化：</strong>{outlook.whatChanged.join("；")}</p> : null}
                  <p><strong className="text-foreground">核心驱动：</strong>{outlook.keyDrivers.join("；")}</p>
                  <p><strong className="text-foreground">核心风险：</strong>{outlook.keyRisks.join("；")}</p>
                  <p><strong className="text-foreground">追踪要点：</strong>{outlook.watchItems.join("；")}</p>
                </div>
              </details>
            )}
          </section>

          <section className="grid gap-6 md:grid-cols-2" aria-label="业务板块">
            {businesses.map(biz => {
              const tags = [biz.outlookLabel, biz.momentumLabel].filter(Boolean).join(" · ");
              return (
                <button
                  key={biz.businessId}
                  type="button"
                  onClick={() => setSelectedDocId(biz.documentId)}
                  className="-mx-3 flex flex-col gap-2 rounded-md p-3 text-left transition-colors hover:bg-muted/45"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-base font-semibold text-foreground">{biz.title}</span>
                    {tags && <span className="text-xs text-muted-foreground">{tags}</span>}
                  </div>
                  <div className="flex flex-wrap gap-4 text-xs text-muted-foreground tabular-nums">
                    {biz.revenue != null && <span>营收 <strong className="text-foreground">{money(biz.revenue, directory.currency)}</strong></span>}
                    {biz.revenueSharePct != null && <span>占比 {biz.revenueSharePct.toFixed(1)}%</span>}
                    {biz.yoyGrowthPct != null && <span>同比 {biz.yoyGrowthPct >= 0 ? "+" : ""}{biz.yoyGrowthPct.toFixed(1)}%</span>}
                    {biz.operatingMarginPct != null && <span>营业利润率 {biz.operatingMarginPct.toFixed(1)}%</span>}
                  </div>
                  <p className="line-clamp-3 text-xs leading-relaxed text-muted-foreground">{biz.summary}</p>
                </button>
              );
            })}
          </section>
          <ArticleTracePanel
            kind="business-guide-overview"
            ticker={ticker}
            articleKey={directory.publicationVersion}
            version={directory.publicationVersion}
            title={`${ticker} 业务地图总览`}
            onUnauthorized={onUnauthorized}
          />
        </>
      )}
      <AdminDisclosure label="业务地图管理">{children}</AdminDisclosure>
    </div>;
  }

  const publication = result?.data;
  const tree = publication?.layers?.tree === false ? undefined : publication?.tree;
  const quarters = [...(publication?.flow?.quarters ?? []), ...(publication?.reports?.quarters ?? [])];
  const quarter = tree ? quarters.find(row => row.periodEnd === tree.periodEnd) : quarters.sort((a, b) => b.periodEnd.localeCompare(a.periodEnd))[0];
  const branches = tree?.branches ?? [];
  const breakdown = quarter?.revenueBreakdowns?.find(x => x.complete && ["business", "product_service", "end_market", "segment"].includes(x.kind));
  const segments = quarter?.segments.length ? quarter.segments : breakdown?.nodes.filter(x => !x.parentId) ?? [];
  const disclosed = new Map([...(quarter?.segments ?? []), ...(breakdown?.nodes ?? [])].map(s => [s.id, s]));
  const rendered = new Set(branches.map(b => b.flowNodeId));
  return <div className="flex min-w-0 flex-col gap-6">
    {publication?.status === "ready" && (branches.length || segments.length) ? <>
      <div className="flex flex-wrap items-baseline gap-4"><h2 className="text-lg font-semibold">业务构成</h2><time className={muted}>{tree?.periodEnd ?? quarter?.periodEnd}</time></div>
      {quarter && <p className="text-base">总营收 <strong>{money(quarter.figures.revenue?.value, quarter.currency, quarter.scale)}</strong></p>}
      {branches.map(branch => <details key={branch.flowNodeId ?? branch.name} className="py-2">
        <summary className="cursor-pointer text-base font-medium">{branch.name} {branch.flowNodeId && disclosed.has(branch.flowNodeId) && <span className={muted}>{money(disclosed.get(branch.flowNodeId)?.revenue?.value, quarter?.currency, quarter?.scale)}</span>}</summary>
        <p className="mt-3 text-sm">{branch.summary?.text}</p>
        <ul className="mt-3 flex flex-col gap-3">{branch.children.map(businessNode)}</ul>
      </details>)}
      {segments.filter(s => !rendered.has(s.id)).map(s => <p key={s.id}>{s.name} <span className={muted}>{money(s.revenue?.value, quarter?.currency, quarter?.scale)}</span></p>)}
      {!!tree?.sources.length && <div className="flex flex-wrap gap-3">{tree.sources.filter(s => safeLink(s.url)).map(s => <a key={s.id} href={s.url} target="_blank" rel="noreferrer" className="underline">{s.title}</a>)}</div>}
    </> : status(dirFeed?.failure && result?.failure ? result : result, "暂无已发布业务地图")}
    {tree && <ArticleTracePanel
      kind="business-tree"
      ticker={ticker}
      articleKey={ticker}
      version={tree.generatedAt}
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
