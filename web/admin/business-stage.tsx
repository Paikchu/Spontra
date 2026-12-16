import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { AlertTriangle, ArrowUpRightCircle, BoltCircle, ChartBar, ChevronRight, InfoCircle, Target } from "reicon-react";
import { Button } from "@/web/shared/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/web/shared/ui/select";
import { BusinessResearchControl } from "./business-research-control";
import { AdminPageLoading } from "./admin-loading";
import { syncUrlSearchParams, usePopState } from "./admin-utils";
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
  type Scoped,
} from "./stage-format";
import "./business-stage.css";
import "./stream-stage.css";

const SEGMENT_PALETTE = ["var(--bm-seg-0)", "var(--bm-seg-1)", "var(--bm-seg-2)", "var(--bm-seg-3)"] as const;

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
    body { margin: 0 auto; max-width: 760px; padding: 16px 4px 48px; font: 15px/1.65 "Geist", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; }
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
  syncUrlSearchParams({ version: next.version, doc: next.doc, panel: next.panel }, push);
}

export function AppBusiness({ ticker, refreshKey = 0, onUnauthorized }: Omit<Scoped, "children">) {
  const versionSelectId = useId();
  const segmentSelectId = useId();
  const dark = useAdminDarkTheme();
  const [routeState, setRouteState] = useState<BusinessRouteState>(readBusinessRouteFromUrl);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [metricMode, setMetricMode] = useState<"revenue" | "operatingIncome">("revenue");
  const [retryNonce, setRetryNonce] = useState(0);
  const pendingBusinessIdRef = useRef<string | null>(null);

  const refreshStudy = useCallback(() => setRetryNonce(n => n + 1), []);
  const versionsFeed = usePublication<BusinessMapVersionsResponse>(ticker, "/business-map/versions", false, refreshKey + retryNonce);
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

  usePopState(() => {
    pendingBusinessIdRef.current = null;
    setRouteState(readBusinessRouteFromUrl());
  });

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

  const singleCompany = businesses.length === 1 && businesses[0]?.businessId === "company";
  const activeDocId = singleCompany ? businesses[0]!.documentId : routeState.doc && businesses.some(b => b.documentId === routeState.doc)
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

  const picker = mapVersions.length > 1 ? (
    <div className="stream-article-picker">
      <label htmlFor={versionSelectId} className="stream-control-label">版本</label>
      <div className="stream-version-select">
        <Select
          value={directory?.publicationVersion ?? requestedVersion ?? mapVersions[0]!.publicationVersion}
          onValueChange={selectBusinessVersion}
        >
          <SelectTrigger id={versionSelectId} aria-label="切换公司业务版本" className="h-8 w-full text-[13px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {mapVersions.map(v => (
              <SelectItem key={v.publicationVersion} value={v.publicationVersion}>
                {v.isCurrent ? "当前线上 · " : ""}
                {v.periodEnd ? `${v.periodEnd} · ` : ""}
                {v.publicationVersion.slice(0, 7)}
                {v.businessCount > 1 ? ` · ${v.businessCount} 板块` : ""}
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

  const researchControl = isHistoricalVersion ? null : (
    <BusinessResearchControl key={ticker} ticker={ticker} onPublished={refreshStudy} onUnauthorized={onUnauthorized}/>
  );
  const versionControl = <>{picker}{researchControl}</>;

  if (isHistoricalVersion && dirFeed?.failure) {
    return (
      <ReportSplitWorkspace
        ariaLabel={`${ticker} 历史公司业务`}
        backLabel="回到当前线上"
        onBack={returnToCurrentVersion}
        contextText={`${ticker} · 公司业务 · 历史版本`}
        versionControl={versionControl}
        inspectorOpen={inspectorOpen}
        onToggleInspector={() => setInspectorOpen(v => !v)}
        inspectorTab={inspectorTab}
        onInspectorTabChange={next => updateRoute({ ...routeState, panel: next }, false)}
        benchmarkContent={<BenchmarkPlaceholder scopeLabel="公司业务" />}
        traceContent={
          <ArticleTracePanel
            kind="business-guide-overview"
            ticker={ticker}
            articleKey={requestedVersion ?? ""}
            version={requestedVersion}
            title={`${ticker} 公司业务完整分析`}
            onUnauthorized={onUnauthorized}
          />
        }
        sources={[]}
        sourcesEmptyText="当前公司业务版本读取失败，暂无可追溯的数据来源记录。"
      >
        <div className="val-banner flex flex-wrap items-center justify-between gap-2" data-tone="warn" role="alert">
          <span>读取所选历史公司业务版本失败。</span>
          <div className="flex gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => setRetryNonce(n => n + 1)}>重试</Button>
            <Button type="button" size="sm" variant="outline" onClick={returnToCurrentVersion}>回到当前线上</Button>
          </div>
        </div>
      </ReportSplitWorkspace>
    );
  }

  if (!dirFeed) {
    return <AdminPageLoading workspace label="正在加载公司业务" />;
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
      label: `正在查看历史公司业务 · 截至 ${directory.periodEnd} · ${directory.publicationVersion.slice(0, 7)}`,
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
          meta: [[...new Set(src.locator.split(" / ").map(name => name.split(" · ")[0]))].join(" · "), host].filter((v): v is string => Boolean(v)).join(" · ") || null,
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
          backLabel={singleCompany ? undefined : "返回公司业务"}
          onBack={() => openBusinessDoc(null)}
          contextText={`${ticker} · ${activeEntry.title} · 财季截至 ${directory.periodEnd}`}
          versionControl={versionControl}
          extraControls={segmentControl}
          historyNotice={historyNotice}
          inspectorOpen={inspectorOpen}
          onToggleInspector={() => setInspectorOpen(v => !v)}
          inspectorTab={inspectorTab}
          onInspectorTabChange={next => updateRoute({ ...routeState, panel: next }, false)}
          benchmarkContent={<BenchmarkPlaceholder scopeLabel="公司业务" />}
          traceContent={
            <ArticleTracePanel
              kind="business-guide-overview"
              ticker={ticker}
              articleKey={directory.publicationVersion}
              version={directory.publicationVersion}
              title={`${ticker} 公司业务完整分析`}
              onUnauthorized={onUnauthorized}
            />
          }
          sourcesLoading={!docFeed}
          sources={detailSources}
          sourcesEmptyText="当前研究暂无可追溯的数据来源记录。"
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
        ariaLabel={`${ticker} 公司业务总览`}
        contextText={`${ticker} · 公司业务 · 截至 ${directory.periodEnd}`}
        versionControl={versionControl}
        historyNotice={historyNotice}
        inspectorOpen={inspectorOpen}
        onToggleInspector={() => setInspectorOpen(v => !v)}
        inspectorTab={inspectorTab}
        onInspectorTabChange={next => updateRoute({ ...routeState, panel: next }, false)}
        benchmarkContent={<BenchmarkPlaceholder scopeLabel="公司业务" />}
        traceContent={
          <ArticleTracePanel
            kind="business-guide-overview"
            ticker={ticker}
            articleKey={directory.publicationVersion}
            version={directory.publicationVersion}
            title={`${ticker} 公司业务完整分析`}
            onUnauthorized={onUnauthorized}
          />
        }
        sources={overviewSources}
        sourcesEmptyText="当前公司业务暂无分部数据来源索引。"
      >
        <div className="bm-guide">
          <section className="bm-overview" aria-label="公司业务总览">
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
        </div>
      </ReportSplitWorkspace>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      {dirFeed?.failure && !versionsFeed?.data
        ? status(dirFeed, "暂无已发布公司业务报告")
        : <p className={muted}>暂无已发布公司业务报告</p>}
      <div className="flex items-center">{researchControl}</div>
    </div>
  );
}
