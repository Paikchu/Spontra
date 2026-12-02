/// <reference types="vite/client" />
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/web/shared/ui/select";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";

import rawDataset from "@/benchmarks/filing-analysis-benchmark.json";
import "./report-benchmark.css";

type VetoRule = { id: string; name: string; description: string };
type DimensionDef = { id: string; name: string; max: number };
type SubItemDef = { id: string; dimension: string; name: string; max: number };
type RubricDef = {
  vetoRules: VetoRule[];
  dimensions: DimensionDef[];
  subItems: SubItemDef[];
};

type VetoCheck = { pass: boolean; note?: string };
type VisualVetoCheck = VetoCheck;
type SubItemScore = {
  id: string;
  name?: string;
  score: number;
  max?: number;
  delta?: number | null;
  rootCause?: string | null;
  evidence?: string;
};
type VisualSubItemScore = SubItemScore & {
  viewport?: string | null;
};
type NegativeFeedbackItem = {
  priority: number;
  rootCause: string;
  targetSubItems?: string[];
  suggestion: string;
  targetFiles?: string[];
};
type PairwiseOutcome = {
  outcome: "WIN" | "TIE" | "LOSS" | string;
  summary?: string;
};
type VisualScreenshot = {
  id: string;
  label: string;
  viewport: string;
  theme?: "light" | "dark" | string;
  surface?: "web" | "ios" | string;
  src: string;
  caption?: string;
};
type VisualReview = {
  judgeModel?: string;
  evaluatedAt?: string;
  viewports?: string[];
  veto: {
    triggered: boolean;
    vv1?: VisualVetoCheck;
    vv2?: VisualVetoCheck;
    vv3?: VisualVetoCheck;
    [key: string]: boolean | VisualVetoCheck | undefined;
  };
  totalScore: number;
  grade: "S" | "A" | "B" | "C" | string;
  deltaFromPrev?: number | null;
  dimensions?: Record<string, { score: number; max: number }>;
  subItems: VisualSubItemScore[];
  screenshots?: VisualScreenshot[];
  negativeFeedback?: NegativeFeedbackItem[];
  pairwiseVsPrev?: PairwiseOutcome | string | null;
};
type BenchmarkVersion = {
  versionId: string;
  versionNumber: number;
  isBaseline?: boolean;
  createdAt: string;
  goal: string;
  gitCommit?: string;
  generatorModel?: string;
  judgeModel?: string;
  rawArticle: { format: "markdown" | "html" | "text"; content: string };
  veto: {
    triggered: boolean;
    v1?: VetoCheck;
    v2?: VetoCheck;
    v3?: VetoCheck;
    [key: string]: boolean | VetoCheck | undefined;
  };
  totalScore: number;
  grade: "S" | "A" | "B" | "C" | string;
  deltaFromPrev?: number | null;
  dimensions?: Record<string, { score: number; max: number }>;
  subItems: SubItemScore[];
  negativeFeedback?: NegativeFeedbackItem[];
  pairwiseVsPrev?: PairwiseOutcome | string | null;
  visualReview?: VisualReview | null;
};
type BenchmarkEntry = {
  benchmarkKey: string;
  ticker: string;
  form: string;
  periodEnd: string;
  title?: string;
  versions: BenchmarkVersion[];
};
type BenchmarkDataset = {
  schemaVersion: string;
  rubricVersion: string;
  rubric: RubricDef;
  visualRubricVersion?: string;
  visualRubric?: RubricDef;
  benchmarks: BenchmarkEntry[];
};

type TabKey = "subitems" | "visual" | "history" | "article" | "feedback";
type EmptyRubricTrack = "content" | "visual";
type FeedbackTrackFilter = "all" | "content" | "visual";
type PreviewWidth = "auto" | "1024" | "390";
type LightboxTarget = {
  shot: VisualScreenshot;
  resolvedSrc: string;
  versionLabel: string;
};

const DATASET = rawDataset as unknown as BenchmarkDataset;

const SCREENSHOT_MODULES = import.meta.glob<string>(
  "@/benchmarks/screenshots/**/*.{png,jpg,jpeg,webp}",
  { eager: true, import: "default" },
);

const SCREENSHOT_BY_RELATIVE_PATH = (() => {
  const map = new Map<string, string>();
  for (const [key, url] of Object.entries(SCREENSHOT_MODULES)) {
    const normalized = key
      .replace(/^.*?benchmarks\/screenshots\//, "")
      .replace(/^\/+/, "");
    map.set(normalized, url);
    map.set(`benchmarks/screenshots/${normalized}`, url);
    map.set(`screenshots/${normalized}`, url);
  }
  return map;
})();

function resolveScreenshotSrc(rawSrc: string): string | null {
  const trimmed = rawSrc.trim();
  if (!trimmed) return null;
  if (/^https:\/\//i.test(trimmed) || /^data:image\//i.test(trimmed) || trimmed.startsWith("/assets/")) {
    return trimmed;
  }
  const normalized = trimmed.replace(/^\.\//, "").replace(/^\/+/, "");
  return (
    SCREENSHOT_BY_RELATIVE_PATH.get(normalized)
    ?? SCREENSHOT_BY_RELATIVE_PATH.get(normalized.replace(/^benchmarks\/screenshots\//, ""))
    ?? SCREENSHOT_BY_RELATIVE_PATH.get(normalized.replace(/^screenshots\//, ""))
    ?? null
  );
}

function formatDelta(delta: number | null | undefined): { text: string; cls: "up" | "down" | "flat" } {
  if (delta == null || Number.isNaN(delta)) return { text: "—", cls: "flat" };
  if (delta > 0) return { text: `+${delta}`, cls: "up" };
  if (delta < 0) return { text: `${delta}`, cls: "down" };
  return { text: "0", cls: "flat" };
}

function gradeStatus(grade: string, vetoTriggered: boolean): string {
  if (vetoTriggered || grade === "C") return "failed";
  if (grade === "S" || grade === "A") return "reviewed";
  return "caution";
}

function normalizePairwise(value: PairwiseOutcome | string | null | undefined): PairwiseOutcome | null {
  if (!value) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? { outcome: trimmed } : null;
  }
  if (!value.outcome) return null;
  return value;
}

function pairwiseStatus(outcome: string): string {
  if (outcome === "WIN") return "reviewed";
  if (outcome === "LOSS") return "failed";
  return "caution";
}

function computeDimensionScore(
  rubricDef: RubricDef,
  dimId: string,
  map: Map<string, SubItemScore>,
): number {
  return rubricDef.subItems
    .filter(s => s.dimension === dimId)
    .reduce((acc, s) => acc + (map.get(s.id)?.score ?? 0), 0);
}

function screenshotMatchKey(shot: VisualScreenshot): string {
  return shot.id || `${shot.viewport}::${shot.theme ?? ""}::${shot.surface ?? ""}`;
}

function screenshotAlt(shot: VisualScreenshot, versionNumber: number): string {
  const details = [shot.viewport, shot.theme === "dark" ? "深色" : shot.theme === "light" ? "浅色" : "", shot.surface]
    .filter(Boolean)
    .join(" · ");
  return details ? `v${versionNumber} ${shot.label}（${details}）` : `v${versionNumber} ${shot.label}`;
}

function RubricTables({
  rubricDef,
  rubricVersion,
  vetoTitle,
  vetoHint,
  itemsTitle,
  ariaPrefix,
}: {
  rubricDef: RubricDef;
  rubricVersion: string;
  vetoTitle: string;
  vetoHint: string;
  itemsTitle: string;
  ariaPrefix: string;
}) {
  return (
    <div className="rb-rubric-stack">
      <div>
        <div className="rb-title-row">
          <h2>{vetoTitle}</h2>
          <span className="rb-meta">{vetoHint}</span>
        </div>
        <div className="min-w-0 overflow-x-auto" role="region" aria-label={`${ariaPrefix}评分红线`} tabIndex={0}>
          <Table className="min-w-[36rem] [&_td]:whitespace-normal [&_td]:align-top">
            <TableHeader>
              <TableRow>
                <TableHead>编号</TableHead>
                <TableHead>红线名称</TableHead>
                <TableHead>判定标准</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rubricDef.vetoRules.map(rule => (
                <TableRow key={rule.id}>
                  <TableCell className="ra-mono">{rule.id}</TableCell>
                  <TableCell style={{ whiteSpace: "nowrap", fontWeight: 500 }}>{rule.name}</TableCell>
                  <TableCell className="rb-evidence">{rule.description}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>

      <div>
        <div className="rb-title-row">
          <h2>{itemsTitle}</h2>
          <span className="rb-meta">{rubricDef.subItems.length} 项 · 满分 100 分 · {rubricVersion}</span>
        </div>
        <div className="min-w-0 overflow-x-auto" role="region" aria-label={`${ariaPrefix}评分项目`} tabIndex={0}>
          <Table className="min-w-[36rem] [&_td]:whitespace-normal [&_td]:align-top">
            <TableHeader>
              <TableRow>
                <TableHead>编号</TableHead>
                <TableHead>小项名称</TableHead>
                <TableHead style={{ textAlign: "right" }}>满分</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rubricDef.dimensions.map(dim => (
                <Fragment key={dim.id}>
                  <TableRow className="bg-muted/40 font-semibold">
                    <TableCell colSpan={2}>{dim.id} · {dim.name}</TableCell>
                    <TableCell className="text-right tabular-nums">{dim.max} 分</TableCell>
                  </TableRow>
                  {rubricDef.subItems.filter(s => s.dimension === dim.id).map(sub => (
                    <TableRow key={sub.id}>
                      <TableCell className="ra-mono">{sub.id}</TableCell>
                      <TableCell>{sub.name}</TableCell>
                      <TableCell className="text-right tabular-nums">{sub.max}</TableCell>
                    </TableRow>
                  ))}
                </Fragment>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>
    </div>
  );
}

function ArticleView({ version, previewWidth }: { version: BenchmarkVersion; previewWidth: PreviewWidth }) {
  if (version.rawArticle.format === "html") {
    return (
      <div className="rb-article-frame-wrap">
        <iframe
          className="rb-article-frame"
          style={previewWidth === "auto" ? undefined : { width: `${previewWidth}px`, maxWidth: "100%" }}
          sandbox=""
          title={`${version.versionId} 原始文章`}
          srcDoc={version.rawArticle.content}
        />
      </div>
    );
  }
  return <pre className="rb-article-pre">{version.rawArticle.content || "（该版本未附带原始文章正文）"}</pre>;
}

/**
 * SEC filing analysis benchmark & history version viewer.
 * Reads directly from `benchmarks/filing-analysis-benchmark.json` so agents can append
 * new baseline & optimization versions with dual-track content + visual friendliness ratings.
 */
export function ReportBenchmark({ ticker }: { ticker: string }) {
  const { rubric, visualRubric } = DATASET;
  const visualRubricVersion = DATASET.visualRubricVersion ?? "10-subitems.v1";
  const benchmarks = useMemo(() => DATASET.benchmarks.filter(b => b.ticker === ticker), [ticker]);
  const [selectedKey, setSelectedKey] = useState<string>(() => benchmarks[0]?.benchmarkKey ?? "");
  const [selectedVersionId, setSelectedVersionId] = useState<string>("");
  const [compareVersionId, setCompareVersionId] = useState<string>("auto");
  const [tab, setTab] = useState<TabKey>("subitems");
  const [emptyTrack, setEmptyTrack] = useState<EmptyRubricTrack>("content");
  const [splitArticle, setSplitArticle] = useState(false);
  const [previewWidth, setPreviewWidth] = useState<PreviewWidth>("auto");
  const [splitShots, setSplitShots] = useState(false);
  const [feedbackFilter, setFeedbackFilter] = useState<FeedbackTrackFilter>("all");
  const [lightboxShot, setLightboxShot] = useState<LightboxTarget | null>(null);
  const lightboxRef = useRef<HTMLDialogElement>(null);

  const activeEntry = benchmarks.find(b => b.benchmarkKey === selectedKey) ?? benchmarks[0] ?? null;

  const versions = useMemo(
    () => activeEntry ? [...activeEntry.versions].sort((a, b) => a.versionNumber - b.versionNumber) : [],
    [activeEntry],
  );

  const activeVersion = useMemo(() => {
    if (!versions.length) return null;
    return versions.find(v => v.versionId === selectedVersionId) ?? versions[versions.length - 1];
  }, [versions, selectedVersionId]);

  const compareVersion = useMemo(() => {
    if (!activeVersion || versions.length < 2) return null;
    if (compareVersionId === "none") return null;
    if (compareVersionId !== "auto") {
      return versions.find(v => v.versionId === compareVersionId && v.versionId !== activeVersion.versionId) ?? null;
    }
    const idx = versions.findIndex(v => v.versionId === activeVersion.versionId);
    return idx > 0 ? versions[idx - 1] : null;
  }, [activeVersion, compareVersionId, versions]);

  const activeVisual = activeVersion?.visualReview ?? null;
  const compareVisual = compareVersion?.visualReview ?? null;

  const subItemMap = useMemo(() => {
    const map = new Map<string, SubItemScore>();
    for (const item of activeVersion?.subItems ?? []) map.set(item.id, item);
    return map;
  }, [activeVersion]);

  const compareSubItemMap = useMemo(() => {
    const map = new Map<string, SubItemScore>();
    for (const item of compareVersion?.subItems ?? []) map.set(item.id, item);
    return map;
  }, [compareVersion]);

  const visualSubItemMap = useMemo(() => {
    const map = new Map<string, VisualSubItemScore>();
    for (const item of activeVisual?.subItems ?? []) map.set(item.id, item);
    return map;
  }, [activeVisual]);

  const compareVisualSubItemMap = useMemo(() => {
    const map = new Map<string, VisualSubItemScore>();
    for (const item of compareVisual?.subItems ?? []) map.set(item.id, item);
    return map;
  }, [compareVisual]);

  const contentFeedback = useMemo(
    () => (activeVersion?.negativeFeedback ?? []).map(fb => ({ ...fb, track: "content" as const })),
    [activeVersion],
  );
  const visualFeedback = useMemo(
    () => (activeVisual?.negativeFeedback ?? []).map(fb => ({ ...fb, track: "visual" as const })),
    [activeVisual],
  );
  const mergedFeedback = useMemo(
    () => [...contentFeedback, ...visualFeedback],
    [contentFeedback, visualFeedback],
  );
  const visibleFeedback = useMemo(() => {
    if (feedbackFilter === "content") return contentFeedback;
    if (feedbackFilter === "visual") return visualFeedback;
    return mergedFeedback;
  }, [contentFeedback, visualFeedback, mergedFeedback, feedbackFilter]);

  const pairedScreenshots = useMemo(() => {
    const curShots = activeVisual?.screenshots ?? [];
    const prevShots = compareVisual?.screenshots ?? [];
    const prevByKey = new Map<string, VisualScreenshot>();
    for (const shot of prevShots) prevByKey.set(screenshotMatchKey(shot), shot);
    const seen = new Set<string>();
    const pairs: Array<{ key: string; current?: VisualScreenshot; prev?: VisualScreenshot }> = [];
    for (const shot of curShots) {
      const k = screenshotMatchKey(shot);
      seen.add(k);
      pairs.push({ key: k, current: shot, prev: prevByKey.get(k) });
    }
    for (const shot of prevShots) {
      const k = screenshotMatchKey(shot);
      if (!seen.has(k)) pairs.push({ key: k, prev: shot });
    }
    return pairs;
  }, [activeVisual, compareVisual]);

  useEffect(() => {
    const dialog = lightboxRef.current;
    if (!dialog) return;
    if (lightboxShot && !dialog.open) {
      dialog.showModal();
    } else if (!lightboxShot && dialog.open) {
      dialog.close();
    }
  }, [lightboxShot]);

  useEffect(() => {
    const dialog = lightboxRef.current;
    if (!dialog) return;
    const onClose = () => {
      dialog.returnValue = "";
      setLightboxShot(null);
    };
    dialog.addEventListener("close", onClose);

    if (!("closedBy" in HTMLDialogElement.prototype)) {
      const outside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      const onPointerDown = (e: PointerEvent) => {
        pressedOutside = outside(e);
      };
      const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && outside(e)) dialog.close();
        pressedOutside = false;
      };
      dialog.addEventListener("pointerdown", onPointerDown);
      dialog.addEventListener("pointerup", onPointerUp);
      return () => {
        dialog.removeEventListener("close", onClose);
        dialog.removeEventListener("pointerdown", onPointerDown);
        dialog.removeEventListener("pointerup", onPointerUp);
      };
    }
    return () => {
      dialog.removeEventListener("close", onClose);
    };
  }, []);

  function selectEntry(key: string) {
    setSelectedKey(key);
    setSelectedVersionId("");
    setCompareVersionId("auto");
    setSplitShots(false);
    setLightboxShot(null);
  }

  function renderVetoBadges(
    rules: VetoRule[],
    veto: Record<string, boolean | VetoCheck | undefined> | undefined,
  ) {
    return rules.map(rule => {
      const key = rule.id.toLowerCase();
      const raw = veto?.[key];
      const check = raw && typeof raw === "object" ? raw : undefined;
      const pass = check ? check.pass : true;
      return (
        <span
          key={rule.id}
          className="ra-badge"
          data-status={pass ? "reviewed" : "failed"}
          title={check?.note || rule.description}
        >
          {rule.id} {rule.name}: {pass ? "通过" : `触发${check?.note ? ` (${check.note})` : ""}`}
        </span>
      );
    });
  }

  function renderScreenshotFigure(shot: VisualScreenshot, versionNumber: number, prefixLabel?: string) {
    const resolvedSrc = resolveScreenshotSrc(shot.src);
    const metaText = [shot.viewport, shot.theme === "dark" ? "深色" : shot.theme === "light" ? "浅色" : "", shot.surface]
      .filter(Boolean)
      .join(" · ");
    const alt = screenshotAlt(shot, versionNumber);
    return (
      <figure key={`${versionNumber}-${shot.id}`} className="rb-shot-card">
        <div className="rb-shot-head">
          <span className="rb-shot-title">{prefixLabel ? `${prefixLabel} · ` : ""}{shot.label}</span>
          {metaText && <span className="ra-badge">{metaText}</span>}
        </div>
        {resolvedSrc ? (
          <button
            type="button"
            className="rb-shot-trigger"
            aria-label={`放大查看 ${alt}`}
            onClick={() => setLightboxShot({ shot, resolvedSrc, versionLabel: `v${versionNumber}` })}
          >
            <img src={resolvedSrc} alt={alt} loading="lazy" />
          </button>
        ) : (
          <div className="rb-shot-missing">
            <span>截图资源未就绪</span>
            <code className="ra-mono">{shot.src}</code>
          </div>
        )}
        {shot.caption && <figcaption className="rb-shot-caption">{shot.caption}</figcaption>}
      </figure>
    );
  }

  const contentPairwise = normalizePairwise(activeVersion?.pairwiseVsPrev);
  const visualPairwise = normalizePairwise(activeVisual?.pairwiseVsPrev);
  const visualDelta = activeVisual
    ? (compareVisual ? activeVisual.totalScore - compareVisual.totalScore : activeVisual.deltaFromPrev ?? null)
    : null;
  const hasHtmlArticle = Boolean(
    activeVersion?.rawArticle.format === "html"
    || (splitArticle && compareVersion?.rawArticle.format === "html"),
  );

  return (
    <div className="flex min-w-0 flex-col gap-6">
      {benchmarks.length > 0 && activeEntry && (
        <div className="max-w-xs">
          <Select value={activeEntry.benchmarkKey} onValueChange={selectEntry}>
            <SelectTrigger aria-label="选择评测报告" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              {benchmarks.map(entry => (
                <SelectItem key={entry.benchmarkKey} value={entry.benchmarkKey}>{entry.form} · {entry.periodEnd}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      <section className="ra-detail" aria-label="报告评测详情">
        {!activeEntry || !activeVersion ? (
          <div className="rb-empty-guide">
            <header className="rb-empty-intro">
              <h1>暂无评测记录</h1>
              <p>完成内容与视觉友好度双轨质检后，将基线和迭代版本写入 <code>benchmarks/filing-analysis-benchmark.json</code>。</p>
              <details>
                <summary>记录字段与双轨评分指引</summary>
                <p><code>docs/filing-analysis-eval-guide.md</code> 说明如何录入原文、内容 18 小项得分、视觉 10 小项得分、多视口截图与负反馈。</p>
              </details>
            </header>

            {visualRubric && (
              <div className="ra-tabbar">
                <div className="ra-segmented" role="group" aria-label="切换评分标准轨道">
                  <button type="button" aria-pressed={emptyTrack === "content"} onClick={() => setEmptyTrack("content")}>
                    内容评分标准 · {rubric.subItems.length} 项
                  </button>
                  <button type="button" aria-pressed={emptyTrack === "visual"} onClick={() => setEmptyTrack("visual")}>
                    视觉友好度标准 · {visualRubric.subItems.length} 项
                  </button>
                </div>
              </div>
            )}

            {emptyTrack === "visual" && visualRubric ? (
              <RubricTables
                rubricDef={visualRubric}
                rubricVersion={visualRubricVersion}
                vetoTitle="视觉评分红线"
                vetoHint="触发任一项时视觉总分上限为 59 分"
                itemsTitle="视觉友好度评分项目"
                ariaPrefix="视觉"
              />
            ) : (
              <RubricTables
                rubricDef={rubric}
                rubricVersion={DATASET.rubricVersion}
                vetoTitle="内容评分红线"
                vetoHint="触发任一项时内容总分上限为 59 分"
                itemsTitle="内容评分项目"
                ariaPrefix="内容"
              />
            )}
          </div>
        ) : (
          <>
            <header className="rb-head">
              <div className="rb-title-group">
                <div className="rb-title-row">
                  <h1>{activeEntry.ticker} · {activeEntry.form} · {activeEntry.periodEnd}</h1>
                  <span className="ra-badge" data-status={gradeStatus(activeVersion.grade, activeVersion.veto.triggered)}>
                    {activeVersion.veto.triggered ? "内容红线 · FAIL" : `内容 ${activeVersion.grade}`}
                  </span>
                  {activeVisual ? (
                    <span className="ra-badge" data-status={gradeStatus(activeVisual.grade, activeVisual.veto.triggered)}>
                      {activeVisual.veto.triggered ? "视觉红线 · FAIL" : `视觉 ${activeVisual.grade}`}
                    </span>
                  ) : (
                    <span className="ra-badge">视觉未评</span>
                  )}
                  {activeVersion.isBaseline && <span className="ra-badge">基线</span>}
                </div>
                <div className="rb-meta">
                  <span>版本 <code className="ra-mono">v{activeVersion.versionNumber}</code></span>
                  {activeVersion.gitCommit && <span>Commit <code className="ra-mono">{activeVersion.gitCommit}</code></span>}
                  {activeVersion.generatorModel && <span>生成模型 {activeVersion.generatorModel}</span>}
                  {activeVersion.judgeModel && <span>内容评委 {activeVersion.judgeModel}</span>}
                  {activeVisual?.judgeModel && <span>视觉评委 {activeVisual.judgeModel}</span>}
                  <span>{activeVersion.createdAt}</span>
                </div>
              </div>

              <dl className="rb-score-pair" aria-label="双轨总分">
                <div className="rb-score">
                  <dt>内容分析</dt>
                  <dd>
                    <strong>{activeVersion.totalScore}</strong>
                    <span className="rb-score-max">/ 100</span>
                    {compareVersion && (() => {
                      const d = formatDelta(activeVersion.totalScore - compareVersion.totalScore);
                      return <span className={`rb-delta ${d.cls}`}>较 v{compareVersion.versionNumber} {d.text}</span>;
                    })()}
                  </dd>
                </div>
                <div className="rb-score">
                  <dt>视觉友好度</dt>
                  <dd>
                    {activeVisual ? (
                      <>
                        <strong>{activeVisual.totalScore}</strong>
                        <span className="rb-score-max">/ 100</span>
                        {visualDelta != null && (() => {
                          const d = formatDelta(visualDelta);
                          const refLabel = compareVisual && compareVersion ? `较 v${compareVersion.versionNumber}` : "较上版";
                          return <span className={`rb-delta ${d.cls}`}>{refLabel} {d.text}</span>;
                        })()}
                      </>
                    ) : (
                      <span className="rb-score-unrated">未评</span>
                    )}
                  </dd>
                </div>
              </dl>
            </header>

            <div className="rb-version-bar">
              <div className="rb-version-pills" role="group" aria-label="切换历史版本">
                {versions.map(v => (
                  <button
                    key={v.versionId}
                    type="button"
                    className="rb-version-pill"
                    aria-pressed={v.versionId === activeVersion.versionId}
                    onClick={() => setSelectedVersionId(v.versionId)}
                  >
                    <span className="ra-mono">v{v.versionNumber}</span>
                    {v.isBaseline && <span>基线</span>}
                    {v.visualReview ? (
                      <>
                        <span className="ra-mono">内 {v.totalScore}</span>
                        <span className="ra-mono">视 {v.visualReview.totalScore}</span>
                      </>
                    ) : (
                      <span className="ra-mono">{v.totalScore}</span>
                    )}
                  </button>
                ))}
              </div>
              {versions.length > 1 && (
                <div className="rb-compare-control">
                  <span>对照版本</span>
                  <Select value={compareVersionId} onValueChange={setCompareVersionId}>
                    <SelectTrigger aria-label="对照版本" className="min-w-48 max-w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="auto">上一版本（自动）</SelectItem>
                      <SelectItem value="none">不对照</SelectItem>
                      {versions
                        .filter(v => v.versionId !== activeVersion.versionId)
                        .map(v => (
                          <SelectItem key={v.versionId} value={v.versionId}>
                            v{v.versionNumber}{v.isBaseline ? " (Baseline)" : ""} · 内容 {v.totalScore} 分{v.visualReview ? ` · 视觉 ${v.visualReview.totalScore} 分` : ""}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>

            <div className="rb-goal-strip">
              <div><strong>本次修改目标</strong>{activeVersion.goal}</div>
              {(contentPairwise || visualPairwise) && (
                <div className="rb-pairwise-group">
                  {contentPairwise && (
                    <span
                      className="ra-badge"
                      data-status={pairwiseStatus(contentPairwise.outcome)}
                      title={contentPairwise.summary}
                    >
                      内容 A/B: {contentPairwise.outcome}
                    </span>
                  )}
                  {visualPairwise && (
                    <span
                      className="ra-badge"
                      data-status={pairwiseStatus(visualPairwise.outcome)}
                      title={visualPairwise.summary}
                    >
                      视觉 A/B: {visualPairwise.outcome}
                    </span>
                  )}
                </div>
              )}
            </div>

            <div className="rb-track-section">
              <div className="rb-track-head">
                <span className="rb-track-title">内容维度</span>
                <div className="rb-veto-row">
                  {renderVetoBadges(rubric.vetoRules, activeVersion.veto)}
                </div>
              </div>
              <dl className="rb-dim-grid">
                {rubric.dimensions.map(dim => {
                  const score = activeVersion.dimensions?.[dim.id]?.score ?? computeDimensionScore(rubric, dim.id, subItemMap);
                  const prevScore = compareVersion
                    ? (compareVersion.dimensions?.[dim.id]?.score ?? computeDimensionScore(rubric, dim.id, compareSubItemMap))
                    : null;
                  const d = formatDelta(prevScore != null ? score - prevScore : null);
                  return (
                    <div key={dim.id} className="rb-dim-cell">
                      <dt className="rb-dim-label">{dim.name}</dt>
                      <dd className="rb-dim-value">
                        <span>{score}</span>
                        <small>/ {dim.max}</small>
                        {prevScore != null && <span className={`rb-delta ${d.cls}`}>{d.text}</span>}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </div>

            <div className="rb-track-section">
              {activeVisual && visualRubric ? (
                <>
                  <div className="rb-track-head">
                    <span className="rb-track-title">视觉友好度维度</span>
                    <div className="rb-veto-row">
                      {renderVetoBadges(visualRubric.vetoRules, activeVisual.veto)}
                      {(activeVisual.viewports ?? []).map(vp => (
                        <span key={vp} className="ra-badge ra-mono">{vp}</span>
                      ))}
                    </div>
                  </div>
                  <dl className="rb-dim-grid">
                    {visualRubric.dimensions.map(dim => {
                      const score = activeVisual.dimensions?.[dim.id]?.score ?? computeDimensionScore(visualRubric, dim.id, visualSubItemMap);
                      const prevScore = compareVisual
                        ? (compareVisual.dimensions?.[dim.id]?.score ?? computeDimensionScore(visualRubric, dim.id, compareVisualSubItemMap))
                        : null;
                      const d = formatDelta(prevScore != null ? score - prevScore : null);
                      return (
                        <div key={dim.id} className="rb-dim-cell">
                          <dt className="rb-dim-label">{dim.name}</dt>
                          <dd className="rb-dim-value">
                            <span>{score}</span>
                            <small>/ {dim.max}</small>
                            {prevScore != null && <span className={`rb-delta ${d.cls}`}>{d.text}</span>}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                </>
              ) : (
                <p className="rb-visual-unrated">
                  视觉友好度：该历史版本尚未录入视觉评分，可切至「视觉明细」查看 10 项视觉基准。
                </p>
              )}
            </div>

            <div className="ra-tabbar rb-views">
              <div className="ra-segmented" role="group" aria-label="评测视图">
                <button type="button" aria-pressed={tab === "subitems"} onClick={() => setTab("subitems")}>内容明细</button>
                <button type="button" aria-pressed={tab === "visual"} onClick={() => setTab("visual")}>
                  视觉明细{activeVisual ? ` · ${activeVisual.totalScore}` : ""}
                </button>
                <button type="button" aria-pressed={tab === "history"} onClick={() => setTab("history")}>历史版本</button>
                <button type="button" aria-pressed={tab === "article"} onClick={() => setTab("article")}>原文对照</button>
                <button type="button" aria-pressed={tab === "feedback"} onClick={() => setTab("feedback")}>
                  负反馈{mergedFeedback.length ? ` (${mergedFeedback.length})` : ""}
                </button>
              </div>
            </div>

            {tab === "subitems" && (
              <div className="min-w-0 overflow-x-auto" role="region" aria-label="内容分项评分" tabIndex={0}>
                <Table className="min-w-[36rem] [&_td]:whitespace-normal [&_td]:align-top">
                  <TableHeader>
                    <TableRow>
                      <TableHead>编号</TableHead>
                      <TableHead>小项名称</TableHead>
                      <TableHead style={{ textAlign: "right" }}>得分</TableHead>
                      <TableHead style={{ textAlign: "right" }}>较对照 Δ</TableHead>
                      <TableHead>根因</TableHead>
                      <TableHead>证据与扣分说明</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rubric.dimensions.map(dim => (
                      <Fragment key={dim.id}>
                        <TableRow className="bg-muted/40 font-semibold">
                          <TableCell colSpan={6}>{dim.id} · {dim.name}（满分 {dim.max}）</TableCell>
                        </TableRow>
                        {rubric.subItems.filter(s => s.dimension === dim.id).map(sub => {
                          const cur = subItemMap.get(sub.id);
                          const prev = compareSubItemMap.get(sub.id);
                          const delta = cur && prev ? cur.score - prev.score : cur?.delta ?? null;
                          const d = formatDelta(delta);
                          return (
                            <TableRow key={sub.id}>
                              <TableCell className="ra-mono">{sub.id}</TableCell>
                              <TableCell style={{ whiteSpace: "nowrap" }}>{sub.name}</TableCell>
                              <TableCell className="text-right tabular-nums">{cur ? `${cur.score} / ${sub.max}` : `— / ${sub.max}`}</TableCell>
                              <TableCell className="text-right tabular-nums"><span className={`rb-delta ${d.cls}`}>{d.text}</span></TableCell>
                              <TableCell>{cur?.rootCause ? <span className="ra-badge" data-status="caution">{cur.rootCause}</span> : <span style={{ color: "var(--ink-muted)" }}>—</span>}</TableCell>
                              <TableCell className="rb-evidence">{cur?.evidence || "—"}</TableCell>
                            </TableRow>
                          );
                        })}
                      </Fragment>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}

            {tab === "visual" && (
              <div className="rb-visual-panel">
                {activeVisual && visualRubric ? (
                  <>
                    <div className="rb-visual-meta">
                      {activeVisual.judgeModel && <span>视觉评委 {activeVisual.judgeModel}</span>}
                      {activeVisual.evaluatedAt && <span>评测时间 {activeVisual.evaluatedAt}</span>}
                      {(activeVisual.viewports ?? []).length > 0 && (
                        <span>覆盖视口 {(activeVisual.viewports ?? []).join("、")}</span>
                      )}
                      {visualPairwise?.summary && <span>视觉盲评：{visualPairwise.summary}</span>}
                    </div>

                    {pairedScreenshots.length > 0 && (
                      <div className="rb-shots-section">
                        <div className="rb-shots-toolbar">
                          <h2>渲染截图预览</h2>
                          {compareVisual && (compareVisual.screenshots?.length ?? 0) > 0 && compareVersion && (
                            <button
                              type="button"
                              className="fm-button"
                              aria-pressed={splitShots}
                              onClick={() => setSplitShots(s => !s)}
                            >
                              {splitShots ? "切回单版截图" : `与 v${compareVersion.versionNumber} 截图对照`}
                            </button>
                          )}
                        </div>

                        {splitShots && compareVisual && compareVersion ? (
                          <div className="rb-shot-compare-list">
                            {pairedScreenshots.map(pair => (
                              <div key={pair.key} className="rb-shot-compare-row">
                                <div className="rb-shot-compare-cell">
                                  {pair.prev ? (
                                    renderScreenshotFigure(pair.prev, compareVersion.versionNumber, `对照 v${compareVersion.versionNumber}`)
                                  ) : (
                                    <div className="rb-shot-empty">v{compareVersion.versionNumber} 无对应截图</div>
                                  )}
                                </div>
                                <div className="rb-shot-compare-cell">
                                  {pair.current ? (
                                    renderScreenshotFigure(pair.current, activeVersion.versionNumber, `当前 v${activeVersion.versionNumber}`)
                                  ) : (
                                    <div className="rb-shot-empty">v{activeVersion.versionNumber} 无对应截图</div>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="rb-shot-grid">
                            {(activeVisual.screenshots ?? []).map(shot =>
                              renderScreenshotFigure(shot, activeVersion.versionNumber),
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    <div className="min-w-0 overflow-x-auto" role="region" aria-label="视觉分项评分" tabIndex={0}>
                      <Table className="min-w-[42rem] [&_td]:whitespace-normal [&_td]:align-top">
                        <TableHeader>
                          <TableRow>
                            <TableHead>编号</TableHead>
                            <TableHead>小项名称</TableHead>
                            <TableHead style={{ textAlign: "right" }}>得分</TableHead>
                            <TableHead style={{ textAlign: "right" }}>较对照 Δ</TableHead>
                            <TableHead>视口</TableHead>
                            <TableHead>根因</TableHead>
                            <TableHead>视觉证据与扣分说明</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {visualRubric.dimensions.map(dim => (
                            <Fragment key={dim.id}>
                              <TableRow className="bg-muted/40 font-semibold">
                                <TableCell colSpan={7}>{dim.id} · {dim.name}（满分 {dim.max}）</TableCell>
                              </TableRow>
                              {visualRubric.subItems.filter(s => s.dimension === dim.id).map(sub => {
                                const cur = visualSubItemMap.get(sub.id);
                                const prev = compareVisualSubItemMap.get(sub.id);
                                const delta = cur && prev ? cur.score - prev.score : cur?.delta ?? null;
                                const d = formatDelta(delta);
                                return (
                                  <TableRow key={sub.id}>
                                    <TableCell className="ra-mono">{sub.id}</TableCell>
                                    <TableCell style={{ whiteSpace: "nowrap" }}>{sub.name}</TableCell>
                                    <TableCell className="text-right tabular-nums">{cur ? `${cur.score} / ${sub.max}` : `— / ${sub.max}`}</TableCell>
                                    <TableCell className="text-right tabular-nums"><span className={`rb-delta ${d.cls}`}>{d.text}</span></TableCell>
                                    <TableCell>{cur?.viewport ? <span className="ra-badge ra-mono">{cur.viewport}</span> : <span style={{ color: "var(--ink-muted)" }}>—</span>}</TableCell>
                                    <TableCell>{cur?.rootCause ? <span className="ra-badge" data-status="caution">{cur.rootCause}</span> : <span style={{ color: "var(--ink-muted)" }}>—</span>}</TableCell>
                                    <TableCell className="rb-evidence">{cur?.evidence || "—"}</TableCell>
                                  </TableRow>
                                );
                              })}
                            </Fragment>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  </>
                ) : (
                  <div className="rb-visual-fallback">
                    <p className="rb-empty-state">
                      该历史版本仅记录了内容分析评分，尚未执行视觉友好度评分。下方展示视觉评分红线与 10 小项基准，供后续迭代版本采集截图并打分。
                    </p>
                    {visualRubric && (
                      <RubricTables
                        rubricDef={visualRubric}
                        rubricVersion={visualRubricVersion}
                        vetoTitle="视觉评分红线"
                        vetoHint="触发任一项时视觉总分上限为 59 分"
                        itemsTitle="视觉友好度评分项目"
                        ariaPrefix="视觉"
                      />
                    )}
                  </div>
                )}
              </div>
            )}

            {tab === "history" && (
              <div className="min-w-0 overflow-x-auto" role="region" aria-label="版本历史" tabIndex={0}>
                <Table className="min-w-[46rem] [&_td]:whitespace-normal [&_td]:align-top">
                  <TableHeader>
                    <TableRow>
                      <TableHead>版本</TableHead>
                      <TableHead>修改目标</TableHead>
                      <TableHead style={{ textAlign: "right" }}>内容分</TableHead>
                      <TableHead style={{ textAlign: "right" }}>内容 Δ</TableHead>
                      <TableHead style={{ textAlign: "right" }}>视觉分</TableHead>
                      <TableHead style={{ textAlign: "right" }}>视觉 Δ</TableHead>
                      <TableHead>评级 / 红线</TableHead>
                      <TableHead>A/B 盲评</TableHead>
                      <TableHead>Commit / 时间</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {[...versions].reverse().map(v => {
                      const idx = versions.findIndex(x => x.versionId === v.versionId);
                      const prev = idx > 0 ? versions[idx - 1] : null;
                      const contentD = formatDelta(prev ? v.totalScore - prev.totalScore : v.deltaFromPrev ?? null);
                      const vr = v.visualReview ?? null;
                      const prevVr = prev?.visualReview ?? null;
                      const visualD = formatDelta(
                        vr
                          ? (prevVr ? vr.totalScore - prevVr.totalScore : vr.deltaFromPrev ?? null)
                          : null,
                      );
                      const cPair = normalizePairwise(v.pairwiseVsPrev);
                      const vPair = normalizePairwise(vr?.pairwiseVsPrev);
                      return (
                        <TableRow
                          key={v.versionId}
                          className="cursor-pointer" data-state={v.versionId === activeVersion.versionId ? "selected" : undefined}
                          onClick={() => setSelectedVersionId(v.versionId)}
                        >
                          <TableCell>
                            <button type="button" className="rb-history-select ra-mono" aria-pressed={v.versionId === activeVersion.versionId}>
                              v{v.versionNumber}{v.isBaseline ? "（基线）" : ""}
                            </button>
                          </TableCell>
                          <TableCell>{v.goal}</TableCell>
                          <TableCell className="text-right tabular-nums">{v.totalScore}</TableCell>
                          <TableCell className="text-right tabular-nums"><span className={`rb-delta ${contentD.cls}`}>{contentD.text}</span></TableCell>
                          <TableCell className="text-right tabular-nums">{vr ? vr.totalScore : "未评"}</TableCell>
                          <TableCell className="text-right tabular-nums"><span className={`rb-delta ${visualD.cls}`}>{visualD.text}</span></TableCell>
                          <TableCell>
                            <div className="rb-history-badges">
                              <span className="ra-badge" data-status={gradeStatus(v.grade, v.veto.triggered)}>
                                {v.veto.triggered ? "内容红线" : `内 ${v.grade}`}
                              </span>
                              {vr && (
                                <span className="ra-badge" data-status={gradeStatus(vr.grade, vr.veto.triggered)}>
                                  {vr.veto.triggered ? "视觉红线" : `视 ${vr.grade}`}
                                </span>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="rb-evidence">
                            {cPair || vPair ? (
                              <div className="rb-history-badges">
                                {cPair && <span className="ra-badge" data-status={pairwiseStatus(cPair.outcome)}>内 {cPair.outcome}</span>}
                                {vPair && <span className="ra-badge" data-status={pairwiseStatus(vPair.outcome)}>视 {vPair.outcome}</span>}
                              </div>
                            ) : "—"}
                          </TableCell>
                          <TableCell className="rb-evidence">
                            {v.gitCommit && <code className="ra-mono" style={{ marginRight: 8 }}>{v.gitCommit}</code>}
                            {v.createdAt}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}

            {tab === "article" && (
              <div>
                {(compareVersion || hasHtmlArticle) && (
                  <div className="rb-article-toolbar">
                    {compareVersion && (
                      <button
                        type="button"
                        className="fm-button"
                        aria-pressed={splitArticle}
                        onClick={() => setSplitArticle(s => !s)}
                      >
                        {splitArticle ? "切回单栏阅读" : `与 v${compareVersion.versionNumber} 并排对照`}
                      </button>
                    )}
                    {hasHtmlArticle && (
                      <div className="rb-width-switch" role="group" aria-label="HTML 预览宽度">
                        <button type="button" className="fm-button" aria-pressed={previewWidth === "auto"} onClick={() => setPreviewWidth("auto")}>
                          自适应
                        </button>
                        <button type="button" className="fm-button" aria-pressed={previewWidth === "1024"} onClick={() => setPreviewWidth("1024")}>
                          桌面 1024px
                        </button>
                        <button type="button" className="fm-button" aria-pressed={previewWidth === "390"} onClick={() => setPreviewWidth("390")}>
                          手机 390px
                        </button>
                      </div>
                    )}
                  </div>
                )}
                <div className={`rb-article-grid${splitArticle && compareVersion ? " split" : ""}`}>
                  {splitArticle && compareVersion && (
                    <div className="rb-article-pane">
                      <div className="rb-article-pane-head">
                        <span>对照版本 v{compareVersion.versionNumber}{compareVersion.isBaseline ? " (Baseline)" : ""}</span>
                        <span className="ra-mono">
                          内容 {compareVersion.totalScore} 分 · {compareVersion.grade}
                          {compareVersion.visualReview ? ` · 视觉 ${compareVersion.visualReview.totalScore} 分 · ${compareVersion.visualReview.grade}` : ""}
                        </span>
                      </div>
                      <ArticleView version={compareVersion} previewWidth={previewWidth} />
                    </div>
                  )}
                  <div className="rb-article-pane">
                    <div className="rb-article-pane-head">
                      <span>当前版本 v{activeVersion.versionNumber}{activeVersion.isBaseline ? " (Baseline)" : ""}</span>
                      <span className="ra-mono">
                        {activeVersion.rawArticle.format} · 内容 {activeVersion.totalScore} 分 · {activeVersion.grade}
                        {activeVisual ? ` · 视觉 ${activeVisual.totalScore} 分 · ${activeVisual.grade}` : ""}
                      </span>
                    </div>
                    <ArticleView version={activeVersion} previewWidth={previewWidth} />
                  </div>
                </div>
              </div>
            )}

            {tab === "feedback" && (
              <div>
                <div className="rb-feedback-toolbar">
                  <div className="ra-segmented" role="group" aria-label="筛选负反馈轨道">
                    <button type="button" aria-pressed={feedbackFilter === "all"} onClick={() => setFeedbackFilter("all")}>
                      全部 ({mergedFeedback.length})
                    </button>
                    <button type="button" aria-pressed={feedbackFilter === "content"} onClick={() => setFeedbackFilter("content")}>
                      内容 ({contentFeedback.length})
                    </button>
                    <button type="button" aria-pressed={feedbackFilter === "visual"} onClick={() => setFeedbackFilter("visual")}>
                      视觉 ({visualFeedback.length})
                    </button>
                  </div>
                </div>
                <div className="rb-feedback-list">
                  {visibleFeedback.length === 0 ? (
                    <p className="rb-empty-state">该视图暂无负反馈</p>
                  ) : (
                    visibleFeedback.map(fb => (
                      <article key={`${fb.track}-${fb.priority}-${fb.rootCause}`} className="rb-feedback-item">
                        <div className="rb-feedback-head">
                          <span className="ra-badge" data-status="caution">
                            {fb.track === "visual" ? "视觉" : "内容"} · P{fb.priority} · {fb.rootCause}
                          </span>
                          {(fb.targetSubItems ?? []).map(id => (
                            <span key={id} className="ra-badge ra-mono">{id}</span>
                          ))}
                        </div>
                        <p>{fb.suggestion}</p>
                        {(fb.targetFiles ?? []).length > 0 && (
                          <div className="rb-feedback-files">
                            {(fb.targetFiles ?? []).map(f => <code key={f}>{f}</code>)}
                          </div>
                        )}
                      </article>
                    ))
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </section>

      <dialog
        ref={lightboxRef}
        className="rb-lightbox"
        aria-labelledby="rb-lightbox-title"
        {...({ closedby: "any" } as Record<string, unknown>)}
      >
        {lightboxShot && (
          <>
            <header className="rb-lightbox-head">
              <h1 id="rb-lightbox-title">{lightboxShot.versionLabel} · {lightboxShot.shot.label}</h1>
              <button
                type="button"
                className="fm-button"
                autoFocus
                onClick={() => lightboxRef.current?.close()}
              >
                关闭
              </button>
            </header>
            <div className="rb-lightbox-meta">
              <span className="ra-mono">{lightboxShot.shot.viewport}</span>
              {lightboxShot.shot.theme && <span>{lightboxShot.shot.theme === "dark" ? "深色主题" : "浅色主题"}</span>}
              {lightboxShot.shot.surface && <span>端别 {lightboxShot.shot.surface}</span>}
            </div>
            <div className="rb-lightbox-body">
              <img
                src={lightboxShot.resolvedSrc}
                alt={screenshotAlt(lightboxShot.shot, Number(lightboxShot.versionLabel.replace(/\D/g, "")) || 0)}
              />
            </div>
            {lightboxShot.shot.caption && <p className="rb-lightbox-caption">{lightboxShot.shot.caption}</p>}
          </>
        )}
      </dialog>
    </div>
  );
}
