import {
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { ArrowLeft } from "reicon-react";
import { Button } from "@/web/shared/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/web/shared/ui/tabs";
import "./stream-stage.css";

export type SplitInspectorPanel = "benchmark" | "trace" | "sources";

export type SplitWorkspaceSourceItem = {
  key: string;
  form: string;
  kindLabel?: string | null;
  date?: string | null;
  title?: string | null;
  meta?: string | null;
  href?: string;
  onInspect?: () => void;
};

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

/** Parses `?panel=` URL query values for split workspace right-pane tabs. */
export function parseInspectorPanel(raw: string | null): SplitInspectorPanel | null {
  return raw === "benchmark" || raw === "trace" || raw === "sources" ? raw : null;
}

/** Extracts a clean display hostname for source rows without throwing on malformed URLs. */
export function formatSourceHost(href: string): string | null {
  try {
    return new URL(href).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** Clean benchmark-ready empty state for sections not yet wired to `filing-benchmark.v3`. */
export function BenchmarkPlaceholder({ scopeLabel }: { scopeLabel: string }) {
  return (
    <div className="stream-benchmark-empty" role="status">
      <p className="stream-benchmark-empty-title">当前{scopeLabel}版本暂无评测记录</p>
      <p className="stream-benchmark-empty-desc">后续接入该板块 Benchmark 体系后，将按当前选中版本自动展示评测报告。</p>
    </div>
  );
}

export type ReportSplitWorkspaceProps = {
  className?: string;
  articlePaneClassName?: string;
  ariaLabel: string;
  backLabel?: string;
  onBack?: () => void;
  contextText: string;
  versionControl?: ReactNode;
  extraControls?: ReactNode;
  historyNotice?: { label: string; returnLabel?: string; onReturn: () => void } | null;
  inspectorOpen: boolean;
  onToggleInspector?: () => void;
  inspectorTab: SplitInspectorPanel;
  onInspectorTabChange: (next: SplitInspectorPanel) => void;
  benchmarkContent: ReactNode;
  traceContent: ReactNode;
  sourcesLoading?: boolean;
  sources?: readonly SplitWorkspaceSourceItem[];
  sourcesEmptyText?: string;
  sourcesContent?: ReactNode;
  children: ReactNode;
};

/**
 * Unified compressed-header, draggable-split, hidden-scrollbar workspace used across
 * Filing Stream, Valuation, and Business Map so all three share identical inspection ergonomics.
 */
export function ReportSplitWorkspace({
  className,
  articlePaneClassName,
  ariaLabel,
  backLabel,
  onBack,
  contextText,
  versionControl,
  extraControls,
  historyNotice,
  inspectorOpen,
  onToggleInspector,
  inspectorTab,
  onInspectorTabChange,
  benchmarkContent,
  traceContent,
  sourcesLoading = false,
  sources,
  sourcesEmptyText = "当前版本暂无可追溯的数据来源记录。",
  sourcesContent,
  children,
}: ReportSplitWorkspaceProps) {
  const splitRef = useRef<HTMLDivElement>(null);
  const inspectorPaneRef = useRef<HTMLElement>(null);
  const [splitRatio, setSplitRatio] = useState<number>(readSavedSplitRatio);
  const [isResizing, setIsResizing] = useState(false);
  const latestRatioRef = useRef(splitRatio);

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

  function handleTabChange(nextVal: string) {
    const next: SplitInspectorPanel = nextVal === "trace" ? "trace" : nextVal === "sources" ? "sources" : "benchmark";
    inspectorPaneRef.current?.querySelectorAll<HTMLElement>(".stream-inspector-body").forEach(el => {
      el.scrollTop = 0;
    });
    onInspectorTabChange(next);
  }

  const rootClass = className ? `stream-detail-active flex min-w-0 flex-col ${className}` : "stream-detail-active flex min-w-0 flex-col";
  const leftPaneClass = articlePaneClassName ? `stream-article-pane ${articlePaneClassName}` : "stream-article-pane";

  return (
    <article className={rootClass} aria-label={ariaLabel} data-report-layout>
      <div className="stream-detail-bar">
        <div className="stream-detail-identity">
          {backLabel && onBack && (
            <>
              <Button type="button" variant="ghost" size="sm" className="stream-back-btn" onClick={onBack}>
                <ArrowLeft size={15} strokeWidth={1.75} aria-hidden="true" />
                {backLabel}
              </Button>
              <span className="stream-bar-sep" aria-hidden="true" />
            </>
          )}
          <span className="stream-detail-context">{contextText}</span>
        </div>

        <div className="stream-detail-controls">
          {versionControl}
          {extraControls}
          {onToggleInspector && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="stream-inspector-toggle"
              aria-expanded={inspectorOpen}
              onClick={onToggleInspector}
            >
              {inspectorOpen ? "收起侧栏" : "展开侧栏"}
            </Button>
          )}
        </div>
      </div>

      <div
        ref={splitRef}
        className="stream-split"
        data-split={inspectorOpen ? "true" : undefined}
        data-resizing={isResizing ? "true" : undefined}
        style={inspectorOpen ? ({ "--stream-split-left": `${splitRatio}%` } as CSSProperties) : undefined}
      >
        <div className={leftPaneClass}>
          {historyNotice && (
            <div className="stream-history-notice" role="status">
              <span>{historyNotice.label}</span>
              <button type="button" className="stream-history-return" onClick={historyNotice.onReturn}>
                {historyNotice.returnLabel ?? "回到当前线上"}
              </button>
            </div>
          )}
          {children}
        </div>

        {inspectorOpen && (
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

        {inspectorOpen && (
          <aside ref={inspectorPaneRef} className="stream-inspector-pane" aria-label="右侧分析与评测面板">
            <Tabs value={inspectorTab} onValueChange={handleTabChange} className="stream-inspector-tabs">
              <div className="stream-inspector-head">
                <TabsList className="stream-inspector-tablist" aria-label="右侧栏视图切换">
                  <TabsTrigger value="benchmark">评测报告</TabsTrigger>
                  <TabsTrigger value="trace">Agent 思维链</TabsTrigger>
                  <TabsTrigger value="sources">数据来源</TabsTrigger>
                </TabsList>
              </div>
              <TabsContent value="benchmark" className="stream-inspector-body">
                {benchmarkContent}
              </TabsContent>
              <TabsContent value="trace" className="stream-inspector-body">
                {traceContent}
              </TabsContent>
              <TabsContent value="sources" className="stream-inspector-body">
                {sourcesContent ? sourcesContent : sourcesLoading ? (
                  <p className="text-sm text-muted-foreground" role="status">正在加载数据来源…</p>
                ) : sources && sources.length > 0 ? (
                  <div className="stream-sources-panel">
                    <ol className="stream-sources-list">
                      {sources.map(src => {
                        const isLinked = Boolean(src.href);
                        const isInspectable = !isLinked && Boolean(src.onInspect);
                        const inner = (
                          <>
                            <div className="stream-source-top">
                              <div className="stream-source-id">
                                <span className="stream-source-form">{src.form}</span>
                                {src.kindLabel && <span className="stream-source-kind">{src.kindLabel}</span>}
                              </div>
                              {(src.date || isLinked || isInspectable) && (
                                <div className="stream-source-dates">
                                  {src.date && <span>{src.date}</span>}
                                  {(isLinked || isInspectable) && (
                                    <span className="stream-source-ext" aria-hidden="true">{isLinked ? "↗" : "›"}</span>
                                  )}
                                </div>
                              )}
                            </div>
                            {src.title && <p className="stream-source-title">{src.title}</p>}
                            {src.meta && <p className="stream-source-meta">{src.meta}</p>}
                          </>
                        );
                        return (
                          <li key={src.key}>
                            {isLinked ? (
                              <a className="stream-source-row" href={src.href} target="_blank" rel="noreferrer">
                                {inner}
                              </a>
                            ) : isInspectable ? (
                              <button type="button" className="stream-source-row" onClick={src.onInspect}>
                                {inner}
                              </button>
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
                  <p className="stream-sources-empty">{sourcesEmptyText}</p>
                )}
              </TabsContent>
            </Tabs>
          </aside>
        )}
      </div>
    </article>
  );
}
