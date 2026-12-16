import {
  Suspense,
  lazy,
  useEffect,
  useId,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { ArrowDown, ArrowDownRightCircle, ArrowUp, ArrowUpRightCircle, Docs, FileText, User } from "reicon-react";
import { Button } from "@/web/shared/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/web/shared/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/web/shared/ui/tabs";
import type { FilingReportSourceRef, PublicFilingDigest, PublicFilingDetail } from "@/src/agents/company/earnings/filings-contract";
import type { CompanyEvent, EventsResponse } from "@/src/agents/company/earnings/sec-events/events-contract";
import type { ReportAdminRunItem, ReportAdminRunsResponse } from "@/src/api/admin/types/admin";
import { ArtifactDocumentFrame } from "@/web/preview/ArtifactFrame";
import { adminApi, AdminApiError } from "./admin-api";
import { AdminPageLoading } from "./admin-loading";
import { syncUrlSearchParams, usePopState } from "./admin-utils";
import { ArticleTracePanel } from "./article-trace";
import { FilingRunControlDialog } from "./filing-run-control-dialog";
import { ModelVendorIcon, resolveModelVendor } from "./model-vendor";
import {
  ReportSplitWorkspace,
  formatSourceHost,
  parseInspectorPanel,
  type SplitInspectorPanel,
  type SplitWorkspaceSourceItem,
} from "./report-split-workspace";
import {
  compareBenchmarkVersions,
  filterBenchmarkVersionsForArticle,
  findBenchmarkForFiling,
  findBenchmarksForTicker,
  formatBenchmarkVersionLabel,
  getLoadedBenchmarkDataset,
  loadBenchmarkDataset,
  type BenchmarkDataset,
} from "./report-benchmark-model";
import { prefetchPublicFeed } from "./public-feed-cache";
import {
  DISCLOSURE_KIND_LABELS,
  fmtDateTime,
  money,
  muted,
  publicationUrl,
  safeLink,
  status,
  usePublication,
  type Scoped,
} from "./stage-format";
import "@/web/preview/article-preview.css";
import "./stream-stage.css";

const ReportBenchmark = lazy(() => import("./report-benchmark").then(m => ({ default: m.ReportBenchmark })));

type InspectorPanel = SplitInspectorPanel;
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
    const panel = parseInspectorPanel(params.get("panel"));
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
  syncUrlSearchParams({
    filing: next.filingId,
    av: next.av != null && next.ah ? String(next.av) : null,
    ah: next.av != null && next.ah ? next.ah : null,
    bv: next.filingId ? next.bv : null,
    panel: next.filingId ? next.panel : null,
    bm: null,
    benchmark: next.autoBenchmark && !next.filingId ? "1" : null,
  }, push);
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

function stories(filings: PublicFilingDigest[], events: CompanyEvent[], ticker: string): Story[] {
  const result: Story[] = [];
  const seen = new Set<string>();
  const earningsFilings = filings.filter(f => f.isEarningsReport || Boolean(f.periodEnd?.trim()));
  const standaloneByAcc = new Map<string, PublicFilingDigest>();
  for (const f of filings) {
    if (!f.isEarningsReport && !f.periodEnd?.trim()) standaloneByAcc.set(f.accessionNumber, f);
  }

  const displayedTopics = new Set<string>();
  for (const f of earningsFilings) {
    if (seen.has(f.accessionNumber)) continue;
    seen.add(f.accessionNumber);
    if (!f.hasReport && !f.headline?.trim() && !f.highlights?.length) continue;
    const periodEnd = f.periodEnd || f.reportDate || f.filingDate;
    const date = f.date ?? f.filingDate;
    const quarter = f.periodLabel?.trim() || (f.periodEnd ? inferQuarterHeading(periodEnd) : "");
    const form = f.form === "EARNINGS" ? "" : f.form;
    const kind = form.endsWith("/A") ? "修订文件" : /^(8-K|6-K)$/.test(form) ? "业绩公告"
      : form === "10-Q" ? "季度报告" : form ? "年度报告" : "财报研读";
    const heading = f.reportTitle?.trim() || [ticker,quarter,"财报研读"].filter(Boolean).join(" ");
    const title = form && !heading.includes(form) ? heading+" · "+form : heading;
    const shared = f.sharedReport && f.topicId;
    const repeated = shared && displayedTopics.has(shared);
    const peer = shared ? earningsFilings.find(other => other.topicId === shared && other.accessionNumber !== f.accessionNumber) : null;
    if (shared) displayedTopics.add(shared);
    const sharedLabel = peer ? "与 " + peer.form + " 共用研读" : shared ? "同季共用研读" : "";
    const metaLine = [shortMonthDay(date), kind, sharedLabel].filter(Boolean).join(" · ");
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
      overallSignal: repeated ? null : overallSignal,
      highlights: repeated ? [] : highlights,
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

  return result.sort((a, b) => b.date.localeCompare(a.date) || Number(Boolean(b.isEarnings)) - Number(Boolean(a.isEarnings)) || (a.isEarnings ? b.id.localeCompare(a.id) : a.id.localeCompare(b.id)));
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

export function AppStream({
  ticker,
  initialTab = "all",
  refreshKey = 0,
  statements,
  onUnauthorized,
  children,
}: Scoped & { initialTab?: "all" | "reports" | "management" | "statements"; statements?: ReactNode }) {
  const versionSelectId = useId();
  const filings = usePublication<Feed>(ticker, "/filings", true, refreshKey);
  const events = usePublication<EventsResponse>(ticker, "/events", true, refreshKey);
  const [mode, setMode] = useState<string>(initialTab);
  const [routeState, setRouteState] = useState<StreamRouteState>(readStreamRouteFromUrl);
  const [dismissedAutoBenchmark, setDismissedAutoBenchmark] = useState(false);
  const [inspectorPanelState, setInspectorPanelState] = useState<{ filingId: string; open: boolean | null }>({ filingId: "", open: null });
  const [traceRunState, setTraceRunState] = useState<{ filingId: string; runId: string | null }>({ filingId: "", runId: null });
  const [compareState, setCompareState] = useState<{ entryKey: string; versionId: string }>({ entryKey: "", versionId: "auto" });
  const [retryNonce, setRetryNonce] = useState(0);
  const [benchmarkDataset, setBenchmarkDataset] = useState<BenchmarkDataset | null>(() => getLoadedBenchmarkDataset());
  const [runControlOpen, setRunControlOpen] = useState<{ open: boolean; mode: "resume" | "fresh" }>({ open: false, mode: "resume" });
  const [adminRunsState, setAdminRunsState] = useState<{ accession: string; runs: ReportAdminRunItem[] }>({ accession: "", runs: [] });
  const [runsNonce, setRunsNonce] = useState(0);
  const [actionStatus, setActionStatus] = useState<{ accession: string; text: string } | null>(null);
  const [freshSubmitting, setFreshSubmitting] = useState(false);

  usePopState(() => setRouteState(readStreamRouteFromUrl()));

  const allEntries = useMemo(
    () => stories(filings?.data?.filings?.filings ?? [], events?.data?.events?.events ?? [], ticker),
    [filings?.data?.filings?.filings, events?.data?.events?.events, ticker],
  );
  const entries = useMemo(
    () => allEntries.filter(item => mode === "all" || mode === item.category),
    [allEntries, mode],
  );

  const shouldLoadBenchmark = import.meta.env.DEV && Boolean(routeState.filingId || routeState.autoBenchmark);
  useEffect(() => {
    if (!shouldLoadBenchmark || benchmarkDataset) return;
    let mounted = true;
    void loadBenchmarkDataset().then(loaded => { if (mounted) setBenchmarkDataset(loaded); });
    return () => { mounted = false; };
  }, [shouldLoadBenchmark, benchmarkDataset]);

  const directActive = routeState.filingId ? allEntries.find(e => e.id === routeState.filingId) : undefined;
  const autoBenchmarkMatch = useMemo(() => {
    if (directActive || !routeState.autoBenchmark || dismissedAutoBenchmark || !benchmarkDataset) return undefined;
    return allEntries.find(item => Boolean(findBenchmarkForFiling({
      ticker,
      accessionNumber: item.id,
      topicId: item.filing?.topicId,
      form: item.form,
      periodEnd: item.filing?.periodEnd,
      reportDate: item.filing?.reportDate,
      isEarningsReport: item.isEarnings,
      bundleSources: item.filing?.reportBundle?.sources,
    }, benchmarkDataset)));
  }, [directActive, routeState.autoBenchmark, dismissedAutoBenchmark, benchmarkDataset, allEntries, ticker]);
  const active = directActive ?? autoBenchmarkMatch;

  const isInsider = Boolean(active?.event?.insider);
  const detail = usePublication<PublicFilingDetail>(
    ticker,
    active && !isInsider ? `/filings/${active.id}?includeImpact=0` : null,
    true,
    refreshKey,
  );

  const isD1Historical = Boolean(active && !isInsider && routeState.av != null && routeState.ah);
  const historicalDetail = usePublication<PublicFilingDetail>(
    ticker,
    isD1Historical && active
      ? `/filings/${active.id}?artifactVersion=${routeState.av}&artifactHash=${routeState.ah}&includeImpact=0`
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
    () => (active && benchmarkDataset ? findBenchmarkForFiling({
      ticker,
      accessionNumber: active.id,
      topicId: active.filing?.topicId,
      form: active.form,
      periodEnd: active.filing?.periodEnd,
      reportDate: active.filing?.reportDate,
      isEarningsReport: active.isEarnings,
      bundleSources: active.filing?.reportBundle?.sources,
    }, benchmarkDataset) : null),
    [active, ticker, benchmarkDataset],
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
      const picked = active?.filing;
      if (picked?.sharedReport && picked.edgarUrl && activeEditionSummary?.isCurrent !== false &&
          !bundleSources.some(s => s.accessionNumber === picked.accessionNumber)) {
        return [{accessionNumber:picked.accessionNumber,form:picked.form,filingDate:picked.filingDate,
          disclosureKind: /^(8-K|6-K)/.test(picked.form) ? "earnings-release" as const : "periodic-report" as const,
          title:"所选申报入口", edgarUrl:picked.edgarUrl},...bundleSources];
      }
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
        disclosureKind: /^(8-K|6-K)/.test(active.form) ? "earnings-release" : "periodic-report",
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
  const activeAccession = detail?.data?.filing?.accessionNumber ?? active?.filing?.accessionNumber ?? (active && /^\d{10}-\d{2}-\d{6}$/.test(active.id) ? active.id : null);
  useEffect(() => {
    if (!activeAccession || isInsider) return;
    const controller = new AbortController();
    void adminApi<ReportAdminRunsResponse>(`reports/${ticker}/${activeAccession}/runs`, { signal: controller.signal })
      .then(res => setAdminRunsState({ accession: activeAccession, runs: res.runs }))
      .catch(error => {
        if (controller.signal.aborted) return;
        if (error instanceof AdminApiError && (error.status === 401 || error.status === 403)) onUnauthorized?.();
        setAdminRunsState({ accession: activeAccession, runs: [] });
      });
    return () => controller.abort();
  }, [ticker, activeAccession, isInsider, runsNonce, refreshKey, onUnauthorized]);

  const adminRuns = useMemo(
    () => (activeAccession && !isInsider && adminRunsState.accession === activeAccession ? adminRunsState.runs : []),
    [activeAccession, isInsider, adminRunsState],
  );

  const activeTraceRunId = active && traceRunState.filingId === active.id ? traceRunState.runId : null;
  const failedTraceRunOptions = useMemo(() => {
    const byId = new Map<string, string>();
    for (const v of [...scopedBenchmarkVersions].reverse()) {
      if (v.runStatus === "failed" && v.runId) {
        byId.set(v.runId, formatBenchmarkVersionLabel(v, benchmarkVersions, activeArticleContext?.version));
      }
    }
    for (const r of adminRuns) {
      if (!byId.has(r.runId)) {
        const stLabel = r.status === "failed" ? "失败" : r.status === "running" || r.status === "queued" ? "进行中" : "完成";
        byId.set(r.runId, `${r.runId.slice(-8)} · ${stLabel} #${r.attempt}`);
      }
    }
    return [...byId.entries()].map(([runId, label]) => ({ runId, label }));
  }, [scopedBenchmarkVersions, benchmarkVersions, activeArticleContext?.version, adminRuns]);

  async function handleQuickReanalyze() {
    if (!activeAccession || freshSubmitting) return;
    setFreshSubmitting(true);
    setActionStatus({ accession: activeAccession, text: "正在开启新 runId…" });
    try {
      const res = await adminApi<{ jobId?: string }>(`reports/${ticker}/${activeAccession}/regenerate`, {
        method: "POST",
        headers: { "idempotency-key": crypto.randomUUID() },
        body: "{}",
      });
      const newRunId = res.jobId ?? "";
      setActionStatus({ accession: activeAccession, text: newRunId ? `已开启新分析 ${newRunId.slice(-8)}` : "已提交新分析" });
      if (newRunId && active) setTraceRunState({ filingId: active.id, runId: newRunId });
      setRunsNonce(n => n + 1);
    } catch (error) {
      if (error instanceof AdminApiError && (error.status === 401 || error.status === 403)) onUnauthorized?.();
      setActionStatus({ accession: activeAccession, text: error instanceof Error ? error.message : "提交重新分析失败" });
    } finally {
      setFreshSubmitting(false);
    }
  }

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

  function prefetchStory(item: Story) {
    if (item.event?.insider) return;
    prefetchPublicFeed(publicationUrl(ticker, `/filings/${item.id}?includeImpact=0`, true));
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

  function handleInspectorTabChange(next: InspectorPanel) {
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

  const historicalEditionHash = (selectedD1Summary?.hash ?? routeState.ah ?? "").slice(0, 7);
  const historicalEditionPublishedAt = selectedD1Summary?.publishedAt ?? historicalDetail?.data?.artifact?.publishedAt ?? null;
  const historicalEditionModel = selectedD1Summary?.model?.trim() || null;
  const tickerBenchmarks = useMemo(() => findBenchmarksForTicker(ticker, benchmarkDataset), [ticker, benchmarkDataset]);
  const showStandaloneBenchmarkFallback = !active
    && routeState.autoBenchmark
    && !dismissedAutoBenchmark
    && Boolean(filings?.data)
    && tickerBenchmarks.length > 0;

  const streamSources = useMemo<SplitWorkspaceSourceItem[]>(
    () => scopedDataSources.map((src, idx) => {
      const href = safeLink(src.edgarUrl ?? src.url);
      const kindLabel = DISCLOSURE_KIND_LABELS[src.disclosureKind] ?? src.disclosureKind;
      const host = href ? formatSourceHost(href) : null;
      const metaParts = [src.accessionNumber, host].filter((v): v is string => Boolean(v));
      return {
        key: src.sourceId ?? src.accessionNumber ?? `${src.form}-${src.filingDate}-${idx}`,
        form: src.form,
        kindLabel,
        date: src.filingDate,
        title: src.title,
        meta: metaParts.length > 0 ? metaParts.join(" · ") : null,
        href,
      };
    }),
    [scopedDataSources],
  );

  const renderTriggerLabel = (v: { version: number; publishedAt: string; hash: string; isCurrent: boolean; model?: string | null }) => {
    const vendor = resolveModelVendor(v.model);
    return (
      <span className="stream-trigger-option">
        <span className="stream-trigger-ver">{v.hash.slice(0, 7)}</span>
        <span className="stream-trigger-time">{fmtDateTime(v.publishedAt)}</span>
        <span className="stream-trigger-sep" aria-hidden="true">·</span>
        <span className="stream-trigger-model" data-vendor={vendor.id}>
          <span className="stream-vendor-dot" aria-hidden="true">
            <ModelVendorIcon vendor={vendor.id} size={13} />
          </span>
          <span className="stream-model-label">
            {vendor.namespace && <span className="stream-model-ns">{vendor.namespace}/</span>}
            <span className="stream-model-name">{vendor.name}</span>
          </span>
        </span>
        {v.isCurrent && <span className="stream-live-badge">当前线上</span>}
      </span>
    );
  };

  const renderMenuOption = (v: { version: number; publishedAt: string; hash: string; isCurrent: boolean; model?: string | null }) => {
    const vendor = resolveModelVendor(v.model);
    return (
      <span className="stream-version-card">
        <span className="stream-version-rail" data-live={v.isCurrent ? "true" : undefined}>
          {v.hash.slice(0, 7)}
        </span>
        <span className="stream-version-body">
          <span className="stream-version-top">
            <span className="stream-version-time">{fmtDateTime(v.publishedAt)}</span>
            {v.isCurrent && <span className="stream-live-badge">当前线上</span>}
          </span>
          <span className="stream-version-model-row" data-vendor={vendor.id}>
            <span className="stream-vendor-chip" aria-hidden="true">
              <ModelVendorIcon vendor={vendor.id} size={12} />
            </span>
            <span className="stream-model-label">
              {vendor.namespace && <span className="stream-model-ns">{vendor.namespace}/</span>}
              <span className="stream-model-name">{vendor.name}</span>
            </span>
          </span>
        </span>
      </span>
    );
  };

  const selectedTriggerSummary = activeEditionSummary
    ?? artifactVersions.find(v => d1OptionKey(v) === selectValue)
    ?? artifactVersions[0]
    ?? null;

  const streamVersionControl = !isInsider ? (
    artifactVersions.length > 1 ? (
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
              <SelectValue>
                {selectedTriggerSummary ? renderTriggerLabel(selectedTriggerSummary) : null}
              </SelectValue>
            </SelectTrigger>
            <SelectContent align="start" className="stream-version-menu">
              {artifactVersions.map(v => {
                const key = d1OptionKey(v);
                return (
                  <SelectItem key={key} value={key} className="stream-version-item">
                    {renderMenuOption(v)}
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        </div>
      </div>
    ) : artifactVersions.length === 1 ? (
      <span className="stream-edition-stamp">
        {renderTriggerLabel(artifactVersions[0]!)}
      </span>
    ) : null
  ) : null;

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
    {!active && mode === "statements" && statements ? statements : active ? (
      <ReportSplitWorkspace
        ariaLabel={`${ticker} 动态详情`}
        backLabel="返回动态"
        onBack={closeStory}
        contextText={`${ticker} · ${active.date} · ${active.isEarnings ? [active.form, active.periodLabel, active.filing?.sharedReport ? "同季共用研读" : "财报研读"].filter(Boolean).join(" · ") : active.form}`}
        versionControl={streamVersionControl}
        extraControls={activeAccession ? (
          <div className="flex flex-wrap items-center gap-2">
            {actionStatus?.accession === activeAccession && (
              <span className="text-xs text-muted-foreground" role="status">{actionStatus.text}</span>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setRunControlOpen({ open: true, mode: "resume" })}
            >
              断点续跑
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={freshSubmitting}
              onClick={() => { void handleQuickReanalyze(); }}
            >
              {freshSubmitting ? "提交中…" : "重新分析"}
            </Button>
          </div>
        ) : undefined}
        historyNotice={isD1Historical ? {
          label: `正在查看历史文章${historicalEditionHash ? ` ${historicalEditionHash}` : ""}${historicalEditionPublishedAt ? ` · ${fmtDateTime(historicalEditionPublishedAt)}` : ""}${historicalEditionModel ? ` · ${historicalEditionModel}` : ""}`,
          onReturn: returnToLive,
        } : null}
        inspectorOpen={showInspector}
        onToggleInspector={!isInsider ? () => setInspectorPanelState({ filingId: active.id, open: !showInspector }) : undefined}
        inspectorTab={inspectorTab}
        onInspectorTabChange={handleInspectorTabChange}
        benchmarkContent={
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
              onInspectTrace={runId => {
                setTraceRunState({ filingId: active.id, runId });
                handleInspectorTabChange("trace");
              }}
              embedded
            />
          </Suspense>
        }
        traceContent={
          detail ? (
            <ArticleTracePanel
              kind="filing-report"
              ticker={ticker}
              articleKey={traceArticleKey}
              version={traceArticleVersion}
              accession={detail.data?.filing?.accessionNumber ?? active.id}
              runId={activeTraceRunId}
              runOptions={failedTraceRunOptions}
              onSelectRunId={runId => setTraceRunState({ filingId: active.id, runId })}
              title={active.title}
              onUnauthorized={onUnauthorized}
            />
          ) : (
            <p className={muted} role="status">正在加载 Agent 分析数据…</p>
          )
        }
        sourcesLoading={!detail}
        sources={streamSources}
        sourcesEmptyText="当前文章版本暂无可追溯的数据来源记录。"
      >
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

        {!displayedArtifact && (
          <div className="stream-fallback-head">
            <h2 className="stream-fallback-title">{active.title}</h2>
            {active.overallSignal && <StreamOverallSignal signal={active.overallSignal} />}
          </div>
        )}
        {displayedArtifact ? (
          <div className="stream-viewport-stage">
            <ArtifactDocumentFrame artifact={displayedArtifact} hostTitle={active.title} />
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
      </ReportSplitWorkspace>
    ) : <>
      {(filings?.failure || events?.failure) && status(filings?.failure ? filings : events, "")}
      {(!filings || !events) && !entries.length && !filings?.failure && !events?.failure && <AdminPageLoading label="正在加载动态" />}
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
                  onMouseEnter={() => prefetchStory(item)}
                  onFocus={() => prefetchStory(item)}
                >
                  <StreamItemIcon iconKind={item.iconKind} />
                  <div className="stream-row-body">
                    <div className="stream-row-title-row">
                      {item.form && item.form !== "EARNINGS" && <span className="stream-filing-form">{item.form}</span>}
                      <span className="stream-row-title stream-row-title-earnings">{item.form && item.title.endsWith(" · "+item.form) ? item.title.slice(0,-item.form.length-3) : item.title}</span>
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
                onMouseEnter={() => prefetchStory(item)}
                onFocus={() => prefetchStory(item)}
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
    {runControlOpen.open && active && activeAccession && (
      <FilingRunControlDialog
        open
        onClose={() => setRunControlOpen(prev => ({ ...prev, open: false }))}
        ticker={ticker}
        accession={activeAccession}
        formLabel={`${active.form} ${active.date}`}
        initialMode={runControlOpen.mode}
        initialRunId={activeTraceRunId ?? adminRuns.find(r => r.canResume)?.runId ?? adminRuns[0]?.runId ?? null}
        onUnauthorized={onUnauthorized}
        onSubmitted={({ mode: submittedMode, runId }) => {
          setActionStatus({
            accession: activeAccession,
            text: `${submittedMode === "resume" ? "已提交续跑" : "已开启新分析"} ${runId.slice(-8)}`,
          });
          setTraceRunState({ filingId: active.id, runId });
          handleInspectorTabChange("trace");
          setRunsNonce(n => n + 1);
        }}
      />
    )}
  </div>;
}
