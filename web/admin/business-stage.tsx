import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { AlertTriangle, ArrowUpRightCircle, BoltCircle, ChartBar, ChevronRight, InfoCircle, Target } from "reicon-react";
import { Button } from "@/web/shared/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/web/shared/ui/select";
import { AdminDisclosure } from "./admin-disclosure";
import { AdminPageLoading } from "./admin-loading";
import type { BusinessFlowQuarter, FlowSource } from "@/src/foundation/financials/business-flow-contract";
import type { TreeNode, TreeRevenueModel, TreeSource } from "@/src/agents/company/business/tree-contract";
import type {
  BusinessMapDirectory,
  BusinessMapDocument,
  BusinessMapVersionsResponse,
  MomentumSignal,
  OutlookSignal,
} from "@/src/agents/company/business/publication/contract";
import { ArticleTracePanel } from "./article-trace";
import {
  BenchmarkPlaceholder,
  ReportSplitWorkspace,
  formatSourceHost,
  parseInspectorPanel,
  type SplitInspectorPanel,
  type SplitWorkspaceSourceItem,
} from "./report-split-workspace";
import { prefetchPublicFeed } from "./public-feed-cache";
import {
  compactMoney,
  muted,
  publicationUrl,
  safeLink,
  status,
  usePublication,
  type Flow,
  type Scoped,
} from "./stage-format";
import "./business-stage.css";
import "./stream-stage.css";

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
  const quarters: BusinessFlowQuarter[] = [...(publication.flow?.quarters ?? []), ...(publication.reports?.quarters ?? [])];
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
    html, body { background: transparent; color: var(--guide-ink); scrollbar-width: none; }
    html::-webkit-scrollbar, body::-webkit-scrollbar { display: none; width: 0; height: 0; }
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

const BUSINESS_SOURCE_LABELS: Record<NonNullable<BusinessMapDocument["sources"][number]["category"]>, { form: string; kind: string }> = {
  sec: { form: "SEC", kind: "披露文件" },
  transcript: { form: "电话会", kind: "业绩纪要" },
  research: { form: "研报", kind: "外部研究" },
  product: { form: "产品", kind: "官方资料" },
};

type BusinessRouteState = {
  version: string | null;
  doc: string | null;
  panel: SplitInspectorPanel | null;
};

function readBusinessRouteFromUrl(): BusinessRouteState {
  try {
    const params = new URLSearchParams(window.location.search);
    const versionRaw = params.get("version");
    const docRaw = params.get("doc");
    return {
      version: versionRaw && /^[A-Za-z0-9_-]{1,128}$/.test(versionRaw) ? versionRaw : null,
      doc: docRaw || null,
      panel: parseInspectorPanel(params.get("panel")),
    };
  } catch {
    return { version: null, doc: null, panel: null };
  }
}

function syncBusinessRouteUrl(next: BusinessRouteState, push = true) {
  try {
    const url = new URL(window.location.href);
    const setOrDel = (key: string, val: string | null) => {
      if (val) url.searchParams.set(key, val);
      else url.searchParams.delete(key);
    };
    setOrDel("version", next.version);
    setOrDel("doc", next.doc);
    setOrDel("panel", next.panel);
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
  const versionSelectId = useId();
  const segmentSelectId = useId();
  const dark = useAdminDarkTheme();
  const [routeState, setRouteState] = useState<BusinessRouteState>(readBusinessRouteFromUrl);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [metricMode, setMetricMode] = useState<"revenue" | "operatingIncome">("revenue");
  const [legacyNodeId, setLegacyNodeId] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const pendingBusinessIdRef = useRef<string | null>(null);

  const versionsFeed = usePublication<BusinessMapVersionsResponse>(ticker, "/business-map/versions", false, refreshKey);
  const currentMapVersion = versionsFeed?.data?.currentVersion ?? null;
  const requestedVersion = routeState.version && routeState.version !== currentMapVersion ? routeState.version : null;

  const dirFeed = usePublication<BusinessMapDirectory>(
    ticker,
    requestedVersion ? `/business-map?version=${encodeURIComponent(requestedVersion)}` : "/business-map",
    false,
    refreshKey + retryNonce,
  );
  const directory = dirFeed?.data;
  const businesses = useMemo(() => directory?.businesses ?? [], [directory?.businesses]);

  // Only fetch the heavy legacy flow/tree bundle when the modern directory is unavailable or incomplete.
  const needLegacy = Boolean(
    !isValidModernDirectory(dirFeed) && (dirFeed?.failure || dirFeed?.data),
  );
  const result = usePublication<Flow>(ticker, needLegacy ? "" : null, true, refreshKey);

  useEffect(() => {
    const onPopState = () => {
      pendingBusinessIdRef.current = null;
      setRouteState(readBusinessRouteFromUrl());
      setLegacyNodeId(null);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  function updateRoute(next: BusinessRouteState, push = true) {
    setRouteState(next);
    syncBusinessRouteUrl(next, push);
  }

  function openBusinessDoc(docId: string | null, nextPanel?: SplitInspectorPanel) {
    pendingBusinessIdRef.current = null;
    updateRoute({
      version: routeState.version,
      doc: docId,
      panel: nextPanel ?? routeState.panel,
    });
    window.scrollTo(0, 0);
  }

  function prefetchDoc(documentId: string) {
    if (!directory) return;
    prefetchPublicFeed(publicationUrl(ticker, `/business-map/${encodeURIComponent(directory.publicationVersion)}/${encodeURIComponent(documentId)}`, false));
  }

  useEffect(() => {
    const pendingBizId = pendingBusinessIdRef.current;
    if (!pendingBizId || !directory) return;
    if (requestedVersion && directory.publicationVersion !== requestedVersion) return;
    pendingBusinessIdRef.current = null;
    const matched = businesses.find(b => b.businessId === pendingBizId);
    if (matched) {
      updateRoute({
        version: requestedVersion,
        doc: matched.documentId,
        panel: routeState.panel,
      }, false);
    }
  }, [directory, businesses, requestedVersion, routeState.panel]);

  const activeDocId = routeState.doc && businesses.some(b => b.documentId === routeState.doc)
    ? routeState.doc
    : null;

  useEffect(() => {
    if (!directory || activeDocId || !businesses[0]) return;
    prefetchPublicFeed(publicationUrl(ticker, `/business-map/${encodeURIComponent(directory.publicationVersion)}/${encodeURIComponent(businesses[0].documentId)}`, false));
  }, [ticker, directory, activeDocId, businesses]);

  const docFeed = usePublication<BusinessMapDocument>(
    ticker,
    directory && activeDocId ? `/business-map/${encodeURIComponent(directory.publicationVersion)}/${encodeURIComponent(activeDocId)}` : null,
    false,
    refreshKey + retryNonce,
  );
  const activeEntry = activeDocId ? businesses.find(b => b.documentId === activeDocId) ?? null : null;
  const legacyMap = useMemo(() => buildLegacyMap(result?.data), [result?.data]);

  const mapVersions = useMemo(() => {
    const list = versionsFeed?.data?.versions ?? [];
    if (list.length > 0) return list;
    if (directory) {
      return [{
        publicationVersion: directory.publicationVersion,
        periodEnd: directory.periodEnd,
        businessCount: directory.businesses.length,
        isCurrent: true,
      }];
    }
    return [];
  }, [versionsFeed?.data?.versions, directory]);

  const inspectorTab: SplitInspectorPanel = routeState.panel ?? "trace";
  const isHistoricalVersion = Boolean(requestedVersion);

  function selectBusinessVersion(nextVer: string) {
    pendingBusinessIdRef.current = activeEntry?.businessId ?? null;
    const isHead = Boolean(currentMapVersion && nextVer === currentMapVersion);
    updateRoute({
      version: isHead ? null : nextVer,
      doc: null,
      panel: routeState.panel,
    });
  }

  function returnToCurrentVersion() {
    pendingBusinessIdRef.current = activeEntry?.businessId ?? null;
    updateRoute({
      version: null,
      doc: null,
      panel: routeState.panel,
    });
  }

  const versionControl = mapVersions.length > 1 ? (
    <div className="stream-article-picker">
      <label htmlFor={versionSelectId} className="stream-control-label">版本</label>
      <div className="stream-version-select">
        <Select
          value={directory?.publicationVersion ?? requestedVersion ?? mapVersions[0]!.publicationVersion}
          onValueChange={selectBusinessVersion}
        >
          <SelectTrigger id={versionSelectId} aria-label="切换业务地图版本" className="h-8 w-full text-[13px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {mapVersions.map(v => (
              <SelectItem key={v.publicationVersion} value={v.publicationVersion}>
                {v.isCurrent ? "当前线上 · " : ""}
                {v.periodEnd ? `${v.periodEnd} · ` : ""}
                {v.publicationVersion.slice(0, 7)}
                {v.businessCount > 0 ? ` · ${v.businessCount} 板块` : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  ) : mapVersions.length === 1 ? (
    <span className="stream-edition-stamp">
      当前线上 · {mapVersions[0]!.publicationVersion.slice(0, 7)}
    </span>
  ) : null;

  if (isHistoricalVersion && dirFeed?.failure) {
    return (
      <ReportSplitWorkspace
        ariaLabel={`${ticker} 历史业务地图`}
        backLabel="回到当前线上"
        onBack={returnToCurrentVersion}
        contextText={`${ticker} · 业务地图 · 历史版本`}
        versionControl={versionControl}
        inspectorOpen={inspectorOpen}
        onToggleInspector={() => setInspectorOpen(v => !v)}
        inspectorTab={inspectorTab}
        onInspectorTabChange={next => updateRoute({ ...routeState, panel: next }, false)}
        benchmarkContent={<BenchmarkPlaceholder scopeLabel="业务地图" />}
        traceContent={
          <ArticleTracePanel
            embedded
            kind="business-guide-overview"
            ticker={ticker}
            articleKey={requestedVersion ?? ""}
            version={requestedVersion}
            title={`${ticker} 业务地图总览`}
            onUnauthorized={onUnauthorized}
          />
        }
        sources={[]}
        sourcesEmptyText="当前业务地图版本读取失败，暂无可追溯的数据来源记录。"
      >
        <div className="val-banner flex flex-wrap items-center justify-between gap-2" data-tone="warn" role="alert">
          <span>读取所选历史业务地图版本失败。</span>
          <div className="flex gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => setRetryNonce(n => n + 1)}>重试</Button>
            <Button type="button" size="sm" variant="outline" onClick={returnToCurrentVersion}>回到当前线上</Button>
          </div>
        </div>
      </ReportSplitWorkspace>
    );
  }

  if (!dirFeed || (needLegacy && !result)) {
    return <AdminPageLoading workspace label="正在加载业务地图" />;
  }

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

    const historyNotice = isHistoricalVersion ? {
      label: `正在查看历史业务地图 · 截至 ${directory.periodEnd} · ${directory.publicationVersion.slice(0, 7)}`,
      onReturn: returnToCurrentVersion,
    } : null;

    if (activeEntry) {
      const detailSources: SplitWorkspaceSourceItem[] = (doc?.sources ?? []).map(src => {
        const href = safeLink(src.url);
        const host = href ? formatSourceHost(href) : null;
        const catMeta = src.category ? BUSINESS_SOURCE_LABELS[src.category] : undefined;
        return {
          key: src.id,
          form: catMeta?.form ?? "来源",
          kindLabel: catMeta?.kind ?? null,
          date: src.date || null,
          title: src.title,
          meta: [src.locator, host].filter((v): v is string => Boolean(v)).join(" · ") || null,
          href,
        };
      });

      const segmentControl = businesses.length > 1 ? (
        <div className="stream-article-picker">
          <label htmlFor={segmentSelectId} className="stream-control-label">板块</label>
          <div className="bm-segment-picker-wrap">
            <Select value={activeEntry.documentId} onValueChange={id => openBusinessDoc(id)}>
              <SelectTrigger id={segmentSelectId} aria-label="切换业务板块" className="h-8 w-full text-[13px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {businesses.map(biz => (
                  <SelectItem key={biz.businessId} value={biz.documentId}>{biz.title}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      ) : null;

      return (
        <ReportSplitWorkspace
          ariaLabel={`${ticker} ${activeEntry.title} 业务研报`}
          articlePaneClassName={doc ? "bm-doc-pane" : undefined}
          backLabel="返回业务地图"
          onBack={() => openBusinessDoc(null)}
          contextText={`${ticker} · ${activeEntry.title} · 截至 ${directory.periodEnd}`}
          versionControl={versionControl}
          extraControls={segmentControl}
          historyNotice={historyNotice}
          inspectorOpen={inspectorOpen}
          onToggleInspector={() => setInspectorOpen(v => !v)}
          inspectorTab={inspectorTab}
          onInspectorTabChange={next => updateRoute({ ...routeState, panel: next }, false)}
          benchmarkContent={<BenchmarkPlaceholder scopeLabel="业务地图" />}
          traceContent={
            <ArticleTracePanel
              embedded
              kind="business-guide-doc"
              ticker={ticker}
              articleKey={activeEntry.documentId}
              version={activeEntry.documentId}
              title={activeEntry.title}
              onUnauthorized={onUnauthorized}
            />
          }
          sourcesLoading={!docFeed}
          sources={detailSources}
          sourcesEmptyText="当前业务板块暂无可追溯的数据来源记录。"
        >
          {!docFeed && <p className={muted} role="status">正在加载深度研报…</p>}
          {docFeed?.failure && <p className={muted} role="alert">读取业务详情失败，请刷新重试。</p>}
          {doc && (
            <iframe
              sandbox=""
              title={activeEntry.title}
              srcDoc={businessDocSrc(doc, dark)}
              className="bm-doc-frame"
            />
          )}
        </ReportSplitWorkspace>
      );
    }

    const overviewSources: SplitWorkspaceSourceItem[] = businesses.map(biz => ({
      key: biz.businessId,
      form: biz.title,
      kindLabel: biz.investmentRole ?? "分部研报",
      date: biz.bookmarks.length > 0 ? `${biz.bookmarks.length} 节` : null,
      title: biz.outlookHeadline ?? biz.summary,
      meta: "点击打开该分部并查看原始数据来源",
      onInspect: () => openBusinessDoc(biz.documentId, "sources"),
    }));

    return (
      <ReportSplitWorkspace
        ariaLabel={`${ticker} 业务地图总览`}
        contextText={`${ticker} · 业务地图 · 截至 ${directory.periodEnd}`}
        versionControl={versionControl}
        historyNotice={historyNotice}
        inspectorOpen={inspectorOpen}
        onToggleInspector={() => setInspectorOpen(v => !v)}
        inspectorTab={inspectorTab}
        onInspectorTabChange={next => updateRoute({ ...routeState, panel: next }, false)}
        benchmarkContent={<BenchmarkPlaceholder scopeLabel="业务地图" />}
        traceContent={
          <ArticleTracePanel
            embedded
            kind="business-guide-overview"
            ticker={ticker}
            articleKey={directory.publicationVersion}
            version={directory.publicationVersion}
            title={`${ticker} 业务地图总览`}
            onUnauthorized={onUnauthorized}
          />
        }
        sources={overviewSources}
        sourcesEmptyText="当前业务地图暂无分部数据来源索引。"
      >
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
                    onMouseEnter={() => prefetchDoc(biz.documentId)}
                    onFocus={() => prefetchDoc(biz.documentId)}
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

          <AdminDisclosure label="业务地图管理">{children}</AdminDisclosure>
        </div>
      </ReportSplitWorkspace>
    );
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

  if (!legacyMap) {
    return (
      <div className="flex min-w-0 flex-col gap-6">
        {status(result, "暂无已发布业务地图")}
        <AdminDisclosure label="业务地图管理">{children}</AdminDisclosure>
      </div>
    );
  }

  const legacySourcesRaw = legacyNode ? legacyNode.sources : legacyMap.sources;
  const legacySources: SplitWorkspaceSourceItem[] = legacySourcesRaw.map((src, idx) => {
    const href = safeLink(src.url);
    return {
      key: src.url || `${src.title}-${idx}`,
      form: "来源",
      kindLabel: "SEC",
      title: src.title,
      meta: href ? formatSourceHost(href) : null,
      href,
    };
  });

  const showLegacyTrace = Boolean(result?.data?.tree && result.data.layers?.tree !== false);

  return (
    <ReportSplitWorkspace
      ariaLabel={legacyNode ? `${ticker} ${legacyNode.name} 业务详情` : `${ticker} 业务构成`}
      backLabel={legacyNode ? "返回业务构成" : undefined}
      onBack={legacyNode ? () => setLegacyNodeId(null) : undefined}
      contextText={legacyNode ? `${ticker} · ${legacyNode.name} · ${legacyPeriod}` : `${ticker} · 业务地图 · ${legacyPeriod}`}
      inspectorOpen={inspectorOpen}
      onToggleInspector={() => setInspectorOpen(v => !v)}
      inspectorTab={inspectorTab}
      onInspectorTabChange={next => updateRoute({ ...routeState, panel: next }, false)}
      benchmarkContent={<BenchmarkPlaceholder scopeLabel="业务地图" />}
      traceContent={showLegacyTrace && result?.data?.tree ? (
        <ArticleTracePanel
          embedded
          kind="business-tree"
          ticker={ticker}
          articleKey={ticker}
          version={result.data.tree.generatedAt}
          title={`${ticker} 业务脑图`}
          onUnauthorized={onUnauthorized}
        />
      ) : (
        <p className="stream-sources-empty">当前业务构成暂无 Agent 分析链路记录。</p>
      )}
      sources={legacySources}
      sourcesEmptyText="当前业务构成暂无可追溯的数据来源记录。"
    >
      {legacyNode ? (
        <div className="bm-legacy">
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
        </div>
      )}
      <AdminDisclosure label="业务地图管理">{children}</AdminDisclosure>
    </ReportSplitWorkspace>
  );
}

function isValidModernDirectory(dirFeed: { data?: BusinessMapDirectory; failure?: boolean } | undefined): boolean {
  const dir = dirFeed?.data;
  return Boolean(dir && dir.businesses.length > 0 && dir.businesses.some(b => b.businessId === dir.defaultBusinessId));
}
