/// <reference types="vite/client" />
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/web/shared/ui/select";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  BENCHMARK_DATASET,
  computeDimensionConsensus,
  computeSingleDimensionScore,
  computeSubItemConsensus,
  findBenchmarksForTicker,
  formatScore,
  getVersionReviews,
  getVersionScreenshots,
  screenshotMatchKey,
  summarizeTrack,
  type BenchmarkEntry,
  type BenchmarkJudgeReview,
  type BenchmarkVersion,
  type ContentReview,
  type NegativeFeedbackItem,
  type PairwiseOutcome,
  type RubricDef,
  type TrackSummary,
  type VisualReview,
  type VisualScreenshot,
} from "./report-benchmark-model";
import "./report-benchmark.css";

type TabKey = "subitems" | "visual" | "history" | "article" | "feedback";
type EmptyRubricTrack = "content" | "visual";
type FeedbackTrackFilter = "all" | "content" | "visual";
type PreviewWidth = "auto" | "1024" | "390";
type LightboxTarget = {
  shot: VisualScreenshot;
  resolvedSrc: string;
  versionLabel: string;
};

export type ReportBenchmarkProps = {
  ticker: string;
  /** Lock to a specific benchmark entry (undefined = auto-pick for ticker, null = explicitly none). */
  entry?: BenchmarkEntry | null;
  selectedVersionId?: string;
  onSelectVersionId?: (versionId: string) => void;
  compareVersionId?: string;
  onCompareVersionIdChange?: (versionId: string) => void;
  /** True when embedded in the right pane of 动态 split view. */
  embedded?: boolean;
};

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
  const rounded = Math.round(delta * 10) / 10;
  if (rounded > 0) return { text: `+${formatScore(rounded)}`, cls: "up" };
  if (rounded < 0) return { text: formatScore(rounded), cls: "down" };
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

function screenshotAlt(shot: VisualScreenshot, versionNumber: number): string {
  const details = [shot.viewport, shot.theme === "dark" ? "深色" : shot.theme === "light" ? "浅色" : "", shot.surface]
    .filter(Boolean)
    .join(" · ");
  return details ? `v${versionNumber} ${shot.label}（${details}）` : `v${versionNumber} ${shot.label}`;
}

function findMatchingJudgeData<T extends ContentReview | VisualReview>(
  compareReviews: readonly BenchmarkJudgeReview[],
  judgeModel: string,
  track: "content" | "visual",
): T | null {
  for (const r of compareReviews) {
    if (r.judgeModel === judgeModel) {
      const data = track === "content" ? r.contentReview : r.visualReview;
      if (data) return data as T;
    }
  }
  return null;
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
          <Table className="min-w-[34rem] [&_td]:whitespace-normal [&_td]:align-top">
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
          <Table className="min-w-[34rem] [&_td]:whitespace-normal [&_td]:align-top">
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
 * SEC filing analysis benchmark & multi-judge history version viewer.
 * Reads directly from `benchmarks/filing-analysis-benchmark.json` (v3 with multi-judge `reviews[]`,
 * backward-compatible with v2). Embedded into 动态 beside the source article, with standalone fallback.
 */
export function ReportBenchmark({
  ticker,
  entry: forcedEntry,
  selectedVersionId: controlledVersionId,
  onSelectVersionId,
  compareVersionId: controlledCompareId,
  onCompareVersionIdChange,
  embedded = false,
}: ReportBenchmarkProps) {
  const { rubric, visualRubric } = BENCHMARK_DATASET;
  const visualRubricVersion = BENCHMARK_DATASET.visualRubricVersion ?? "10-subitems.v1";
  const benchmarks = useMemo(() => findBenchmarksForTicker(ticker), [ticker]);

  const [entryState, setEntryState] = useState<{ ticker: string; key: string }>({
    ticker,
    key: benchmarks[0]?.benchmarkKey ?? "",
  });
  const selectedKey = entryState.ticker === ticker ? entryState.key : (benchmarks[0]?.benchmarkKey ?? "");
  const activeEntry = forcedEntry !== undefined
    ? forcedEntry
    : (benchmarks.find(b => b.benchmarkKey === selectedKey) ?? benchmarks[0] ?? null);
  const entryKey = activeEntry?.benchmarkKey ?? "";

  const [versionState, setVersionState] = useState<{ entryKey: string; versionId: string }>({
    entryKey: "",
    versionId: "",
  });
  const [compareState, setCompareState] = useState<{ entryKey: string; versionId: string }>({
    entryKey: "",
    versionId: "auto",
  });
  const [judgeState, setJudgeState] = useState<{ versionKey: string; reviewId: string }>({
    versionKey: "",
    reviewId: "all",
  });

  const [tab, setTab] = useState<TabKey>("subitems");
  const [emptyTrack, setEmptyTrack] = useState<EmptyRubricTrack>("content");
  const [splitArticle, setSplitArticle] = useState(false);
  const [previewWidth, setPreviewWidth] = useState<PreviewWidth>("auto");
  const [splitShots, setSplitShots] = useState(false);
  const [feedbackFilter, setFeedbackFilter] = useState<FeedbackTrackFilter>("all");
  const [lightboxShot, setLightboxShot] = useState<LightboxTarget | null>(null);
  const lightboxRef = useRef<HTMLDialogElement>(null);

  const versions = useMemo(
    () => (activeEntry ? [...activeEntry.versions].sort((a, b) => a.versionNumber - b.versionNumber) : []),
    [activeEntry],
  );

  const selectedVersionId = controlledVersionId !== undefined
    ? controlledVersionId
    : (versionState.entryKey === entryKey ? versionState.versionId : "");

  const activeVersion = useMemo(() => {
    if (!versions.length) return null;
    return versions.find(v => v.versionId === selectedVersionId) ?? versions[versions.length - 1];
  }, [versions, selectedVersionId]);

  const compareVersionId = controlledCompareId !== undefined
    ? controlledCompareId
    : (compareState.entryKey === entryKey ? compareState.versionId : "auto");

  const compareVersion = useMemo(() => {
    if (!activeVersion || versions.length < 2) return null;
    if (compareVersionId === "none") return null;
    if (compareVersionId !== "auto") {
      return versions.find(v => v.versionId === compareVersionId && v.versionId !== activeVersion.versionId) ?? null;
    }
    const idx = versions.findIndex(v => v.versionId === activeVersion.versionId);
    return idx > 0 ? versions[idx - 1] : null;
  }, [activeVersion, compareVersionId, versions]);

  const allReviews = useMemo(
    () => (activeVersion ? getVersionReviews(activeVersion) : []),
    [activeVersion],
  );
  const compareAllReviews = useMemo(
    () => (compareVersion ? getVersionReviews(compareVersion) : []),
    [compareVersion],
  );

  const versionKey = activeVersion?.versionId ?? "";
  const rawJudgeId = judgeState.versionKey === versionKey ? judgeState.reviewId : "all";
  const activeJudgeId = rawJudgeId !== "all" && allReviews.some(r => r.reviewId === rawJudgeId) ? rawJudgeId : "all";

  const visibleReviews = useMemo(
    () => (activeJudgeId === "all" ? allReviews : allReviews.filter(r => r.reviewId === activeJudgeId)),
    [allReviews, activeJudgeId],
  );

  const contentSummary = useMemo(() => summarizeTrack(visibleReviews, "content"), [visibleReviews]);
  const visualSummary = useMemo(() => summarizeTrack(visibleReviews, "visual"), [visibleReviews]);

  const compareContentSummary = useMemo(() => summarizeTrack(compareAllReviews, "content"), [compareAllReviews]);
  const compareVisualSummary = useMemo(() => summarizeTrack(compareAllReviews, "visual"), [compareAllReviews]);

  const activeScreenshots = useMemo(
    () => (activeVersion ? getVersionScreenshots(activeVersion, visibleReviews) : []),
    [activeVersion, visibleReviews],
  );
  const compareScreenshots = useMemo(
    () => (compareVersion ? getVersionScreenshots(compareVersion, compareAllReviews) : []),
    [compareVersion, compareAllReviews],
  );

  const pairedScreenshots = useMemo(() => {
    const prevByKey = new Map<string, VisualScreenshot>();
    for (const shot of compareScreenshots) prevByKey.set(screenshotMatchKey(shot), shot);
    const seen = new Set<string>();
    const pairs: Array<{ key: string; current?: VisualScreenshot; prev?: VisualScreenshot }> = [];
    for (const shot of activeScreenshots) {
      const k = screenshotMatchKey(shot);
      seen.add(k);
      pairs.push({ key: k, current: shot, prev: prevByKey.get(k) });
    }
    for (const shot of compareScreenshots) {
      const k = screenshotMatchKey(shot);
      if (!seen.has(k)) pairs.push({ key: k, prev: shot });
    }
    return pairs;
  }, [activeScreenshots, compareScreenshots]);

  type AttributedFeedback = NegativeFeedbackItem & {
    track: "content" | "visual";
    reviewId: string;
    judgeName: string;
    judgeModel: string;
  };

  const { contentFeedback, visualFeedback, mergedFeedback } = useMemo(() => {
    const cList: AttributedFeedback[] = [];
    const vList: AttributedFeedback[] = [];
    for (const review of visibleReviews) {
      for (const fb of review.contentReview?.negativeFeedback ?? []) {
        cList.push({
          ...fb,
          track: "content",
          reviewId: review.reviewId,
          judgeName: review.judgeName,
          judgeModel: review.judgeModel,
        });
      }
      for (const fb of review.visualReview?.negativeFeedback ?? []) {
        vList.push({
          ...fb,
          track: "visual",
          reviewId: review.reviewId,
          judgeName: review.judgeName,
          judgeModel: review.judgeModel,
        });
      }
    }
    cList.sort((a, b) => a.priority - b.priority);
    vList.sort((a, b) => a.priority - b.priority);
    return {
      contentFeedback: cList,
      visualFeedback: vList,
      mergedFeedback: [...cList, ...vList].sort((a, b) => a.priority - b.priority),
    };
  }, [visibleReviews]);

  const visibleFeedback = useMemo(() => {
    if (feedbackFilter === "content") return contentFeedback;
    if (feedbackFilter === "visual") return visualFeedback;
    return mergedFeedback;
  }, [contentFeedback, visualFeedback, mergedFeedback, feedbackFilter]);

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
    setEntryState({ ticker, key });
    setVersionState({ entryKey: key, versionId: "" });
    if (onCompareVersionIdChange) onCompareVersionIdChange("auto");
    else setCompareState({ entryKey: key, versionId: "auto" });
    setSplitShots(false);
    setLightboxShot(null);
  }

  function handleSelectVersion(versionId: string) {
    if (onSelectVersionId) onSelectVersionId(versionId);
    else setVersionState({ entryKey, versionId });
  }

  function handleCompareChange(nextId: string) {
    if (onCompareVersionIdChange) onCompareVersionIdChange(nextId);
    else setCompareState({ entryKey, versionId: nextId });
  }

  function handleSelectJudge(reviewId: string) {
    setJudgeState({ versionKey, reviewId });
  }

  function renderAggregatedVetoBadges(
    rules: RubricDef["vetoRules"],
    entries: ReadonlyArray<{ review: BenchmarkJudgeReview; data: ContentReview | VisualReview }>,
  ) {
    return rules.map(rule => {
      const key = rule.id.toLowerCase();
      const checks = entries.map(e => {
        const raw = e.data.veto?.[key];
        const check = raw && typeof raw === "object" ? raw : undefined;
        return {
          judgeName: e.review.judgeName,
          pass: check ? check.pass : true,
          note: check?.note || "",
        };
      });
      const failed = checks.filter(c => !c.pass);
      const pass = failed.length === 0;
      const tooltip = checks
        .map(c => `${c.judgeName}: ${c.pass ? "通过" : "触发"}${c.note ? ` (${c.note})` : ""}`)
        .join("\n") || rule.description;
      return (
        <span
          key={rule.id}
          className="ra-badge"
          data-status={pass ? "reviewed" : "failed"}
          title={tooltip}
        >
          {rule.id} {rule.name}: {pass
            ? "通过"
            : entries.length > 1
              ? `触发 ${failed.length}/${entries.length}`
              : `触发${failed[0]?.note ? ` (${failed[0].note})` : ""}`}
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

  const contentDelta = useMemo(() => {
    if (!contentSummary) return null;
    if (contentSummary.count === 1) {
      const single = contentSummary.entries[0]!;
      const matchedPrev = compareVersion
        ? (findMatchingJudgeData<ContentReview>(compareAllReviews, single.review.judgeModel, "content")?.totalScore
          ?? compareContentSummary?.meanScore
          ?? null)
        : null;
      return matchedPrev != null
        ? single.data.totalScore - matchedPrev
        : single.data.deltaFromPrev ?? null;
    }
    if (!compareContentSummary) return null;
    return contentSummary.meanScore - compareContentSummary.meanScore;
  }, [contentSummary, compareVersion, compareAllReviews, compareContentSummary]);

  const visualDelta = useMemo(() => {
    if (!visualSummary) return null;
    if (visualSummary.count === 1) {
      const single = visualSummary.entries[0]!;
      const matchedPrev = compareVersion
        ? (findMatchingJudgeData<VisualReview>(compareAllReviews, single.review.judgeModel, "visual")?.totalScore
          ?? compareVisualSummary?.meanScore
          ?? null)
        : null;
      return matchedPrev != null
        ? single.data.totalScore - matchedPrev
        : single.data.deltaFromPrev ?? null;
    }
    if (!compareVisualSummary) return null;
    return visualSummary.meanScore - compareVisualSummary.meanScore;
  }, [visualSummary, compareVersion, compareAllReviews, compareVisualSummary]);

  const activeContentPairwise = contentSummary?.count === 1
    ? normalizePairwise(contentSummary.entries[0]!.data.pairwiseVsPrev)
    : null;
  const activeVisualPairwise = visualSummary?.count === 1
    ? normalizePairwise(visualSummary.entries[0]!.data.pairwiseVsPrev)
    : null;

  const hasHtmlArticle = Boolean(
    activeVersion?.rawArticle.format === "html"
    || (splitArticle && compareVersion?.rawArticle.format === "html"),
  );

  const effectiveTab: TabKey = embedded && tab === "article" ? "subitems" : tab;

  return (
    <div className="rb-root flex min-w-0 flex-col gap-5" data-embedded={embedded ? "true" : undefined}>
      {forcedEntry === undefined && benchmarks.length > 1 && activeEntry && (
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

      <section className={embedded ? "rb-detail-embedded" : "ra-detail"} aria-label="报告评测详情">
        {!activeEntry || !activeVersion ? (
          <div className="rb-empty-guide">
            <header className="rb-empty-intro">
              <h1>当前报告暂无评测记录</h1>
              <p>
                完成内容与视觉友好度双轨质检后，将基线与多评委评审结果写入{" "}
                <code>benchmarks/filing-analysis-benchmark.json</code>（<code>filing-benchmark.v3</code>）。
              </p>
              {benchmarks.length > 0 && (
                <p className="mt-1">
                  当前公司已有其他报告期评测：{benchmarks.map(b => `${b.form} · ${b.periodEnd}`).join("、")}。
                </p>
              )}
              <details>
                <summary>记录字段与多评委双轨评分指引</summary>
                <p>
                  <code>docs/filing-analysis-eval-guide.md</code> 说明如何写入原文、多评委 <code>reviews[]</code>、
                  内容 18 小项、视觉 10 小项、多视口截图与分歧处理规则。
                </p>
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
                rubricVersion={BENCHMARK_DATASET.rubricVersion}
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
                  {contentSummary ? (
                    <span className="ra-badge" data-status={gradeStatus(contentSummary.grade, contentSummary.anyVetoTriggered)}>
                      {contentSummary.anyVetoTriggered
                        ? contentSummary.count > 1
                          ? `内容红线 (${contentSummary.vetoCount}/${contentSummary.count})`
                          : "内容红线 · FAIL"
                        : `内容 ${contentSummary.grade}`}
                    </span>
                  ) : (
                    <span className="ra-badge">内容未评</span>
                  )}
                  {visualSummary ? (
                    <span className="ra-badge" data-status={gradeStatus(visualSummary.grade, visualSummary.anyVetoTriggered)}>
                      {visualSummary.anyVetoTriggered
                        ? visualSummary.count > 1
                          ? `视觉红线 (${visualSummary.vetoCount}/${visualSummary.count})`
                          : "视觉红线 · FAIL"
                        : `视觉 ${visualSummary.grade}`}
                    </span>
                  ) : (
                    <span className="ra-badge">视觉未评</span>
                  )}
                  {activeVersion.isBaseline && <span className="ra-badge">基线</span>}
                </div>
                <div className="rb-meta">
                  <span>版本 <code className="ra-mono">v{activeVersion.versionNumber}</code></span>
                  <span>{allReviews.length} 位评委</span>
                  {activeVersion.gitCommit && <span>Commit <code className="ra-mono">{activeVersion.gitCommit}</code></span>}
                  {activeVersion.generatorModel && <span>生成 {activeVersion.generatorModel}</span>}
                  <span>{activeVersion.createdAt}</span>
                </div>
              </div>

              <dl className="rb-score-pair" aria-label="双轨总分">
                <div className="rb-score">
                  <dt>内容分析{contentSummary && contentSummary.count > 1 ? "均值" : ""}</dt>
                  <dd>
                    {contentSummary ? (
                      <>
                        <strong>{formatScore(contentSummary.meanScore)}</strong>
                        <span className="rb-score-max">/ 100</span>
                        {contentSummary.count > 1 && (
                          <span className="rb-score-range ra-mono">
                            {contentSummary.minScore}–{contentSummary.maxScore} · {contentSummary.count} 评
                          </span>
                        )}
                        {contentDelta != null && (() => {
                          const d = formatDelta(contentDelta);
                          const refLabel = compareVersion ? `较 v${compareVersion.versionNumber}` : "较上版";
                          return <span className={`rb-delta ${d.cls}`}>{refLabel} {d.text}</span>;
                        })()}
                      </>
                    ) : (
                      <span className="rb-score-unrated">未评</span>
                    )}
                  </dd>
                </div>
                <div className="rb-score">
                  <dt>视觉友好度{visualSummary && visualSummary.count > 1 ? "均值" : ""}</dt>
                  <dd>
                    {visualSummary ? (
                      <>
                        <strong>{formatScore(visualSummary.meanScore)}</strong>
                        <span className="rb-score-max">/ 100</span>
                        {visualSummary.count > 1 && (
                          <span className="rb-score-range ra-mono">
                            {visualSummary.minScore}–{visualSummary.maxScore} · {visualSummary.count} 评
                          </span>
                        )}
                        {visualDelta != null && (() => {
                          const d = formatDelta(visualDelta);
                          const refLabel = compareVisualSummary && compareVersion ? `较 v${compareVersion.versionNumber}` : "较上版";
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
              <div className="rb-version-pills" role="group" aria-label="切换评测版本">
                {versions.map(v => {
                  const vReviews = getVersionReviews(v);
                  const vContent = summarizeTrack(vReviews, "content");
                  const vVisual = summarizeTrack(vReviews, "visual");
                  return (
                    <button
                      key={v.versionId}
                      type="button"
                      className="rb-version-pill"
                      aria-pressed={v.versionId === activeVersion.versionId}
                      onClick={() => handleSelectVersion(v.versionId)}
                    >
                      <span className="ra-mono">v{v.versionNumber}</span>
                      {v.isBaseline && <span>基线</span>}
                      {vContent && <span className="ra-mono">内 {formatScore(vContent.meanScore)}</span>}
                      {vVisual && <span className="ra-mono">视 {formatScore(vVisual.meanScore)}</span>}
                      {vReviews.length > 1 && <span className="rb-pill-sub">{vReviews.length}评</span>}
                    </button>
                  );
                })}
              </div>
              {versions.length > 1 && (
                <div className="rb-compare-control">
                  <span>对照版本</span>
                  <Select value={compareVersionId} onValueChange={handleCompareChange}>
                    <SelectTrigger aria-label="对照版本" className="min-w-44 max-w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="auto">上一版本（自动）</SelectItem>
                      <SelectItem value="none">不对照</SelectItem>
                      {versions
                        .filter(v => v.versionId !== activeVersion.versionId)
                        .map(v => {
                          const vReviews = getVersionReviews(v);
                          const vc = summarizeTrack(vReviews, "content");
                          const vv = summarizeTrack(vReviews, "visual");
                          return (
                            <SelectItem key={v.versionId} value={v.versionId}>
                              v{v.versionNumber}{v.isBaseline ? " (基线)" : ""}
                              {vc ? ` · 内 ${formatScore(vc.meanScore)}` : ""}
                              {vv ? ` · 视 ${formatScore(vv.meanScore)}` : ""}
                            </SelectItem>
                          );
                        })}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>

            {allReviews.length > 0 && (
              <div className="rb-judge-bar" role="region" aria-label="切换评委视角">
                <span className="rb-track-title">评委视角</span>
                <div className="rb-version-pills" role="group" aria-label="评委筛选">
                  {allReviews.length > 1 && (
                    <button
                      type="button"
                      className="rb-version-pill"
                      aria-pressed={activeJudgeId === "all"}
                      onClick={() => handleSelectJudge("all")}
                    >
                      全部评委 ({allReviews.length})
                    </button>
                  )}
                  {allReviews.map(review => (
                    <button
                      key={review.reviewId}
                      type="button"
                      className="rb-version-pill"
                      aria-pressed={activeJudgeId === review.reviewId}
                      onClick={() => handleSelectJudge(review.reviewId)}
                      title={`${review.judgeName} (${review.judgeModel})`}
                    >
                      <span>{review.judgeName}</span>
                      {review.contentReview && <span className="ra-mono">内 {review.contentReview.totalScore}</span>}
                      {review.visualReview && <span className="ra-mono">视 {review.visualReview.totalScore}</span>}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {visibleReviews.length > 0 && (
              <div className="rb-judge-comments" aria-label="评委总评">
                {visibleReviews.map(review => {
                  const cPair = normalizePairwise(review.contentReview?.pairwiseVsPrev);
                  const vPair = normalizePairwise(review.visualReview?.pairwiseVsPrev);
                  return (
                    <div key={review.reviewId} className="rb-judge-row">
                      <div className="rb-judge-row-head">
                        <button
                          type="button"
                          className="rb-judge-name"
                          onClick={() => handleSelectJudge(activeJudgeId === review.reviewId && allReviews.length > 1 ? "all" : review.reviewId)}
                        >
                          {review.judgeName}
                        </button>
                        <code className="ra-mono text-xs text-muted-foreground">{review.judgeModel}</code>
                        {review.contentReview && (
                          <span className="ra-badge" data-status={gradeStatus(review.contentReview.grade, review.contentReview.veto.triggered)}>
                            内容 {review.contentReview.totalScore} · {review.contentReview.grade}
                          </span>
                        )}
                        {review.visualReview && (
                          <span className="ra-badge" data-status={gradeStatus(review.visualReview.grade, review.visualReview.veto.triggered)}>
                            视觉 {review.visualReview.totalScore} · {review.visualReview.grade}
                          </span>
                        )}
                        {cPair && (
                          <span className="ra-badge" data-status={pairwiseStatus(cPair.outcome)} title={cPair.summary}>
                            内容 A/B: {cPair.outcome}
                          </span>
                        )}
                        {vPair && (
                          <span className="ra-badge" data-status={pairwiseStatus(vPair.outcome)} title={vPair.summary}>
                            视觉 A/B: {vPair.outcome}
                          </span>
                        )}
                        <span className="rb-judge-time">{review.evaluatedAt}</span>
                      </div>
                      {review.overallComment && <p className="rb-judge-comment-text">{review.overallComment}</p>}
                    </div>
                  );
                })}
              </div>
            )}

            <div className="rb-goal-strip">
              <div><strong>本次修改目标</strong>{activeVersion.goal}</div>
              {(activeContentPairwise?.summary || activeVisualPairwise?.summary) && (
                <div className="rb-pairwise-note">
                  {activeContentPairwise?.summary && <span>内容盲评：{activeContentPairwise.summary}</span>}
                  {activeVisualPairwise?.summary && <span>视觉盲评：{activeVisualPairwise.summary}</span>}
                </div>
              )}
            </div>

            {contentSummary && (
              <div className="rb-track-section">
                <div className="rb-track-head">
                  <span className="rb-track-title">
                    内容维度{contentSummary.count > 1 ? `（${contentSummary.count} 位评委均值）` : ""}
                  </span>
                  <div className="rb-veto-row">
                    {renderAggregatedVetoBadges(rubric.vetoRules, contentSummary.entries)}
                  </div>
                </div>
                <dl className="rb-dim-grid">
                  {rubric.dimensions.map(dim => {
                    const cur = computeDimensionConsensus(rubric, contentSummary.entries, dim.id);
                    const prev = compareContentSummary
                      ? computeDimensionConsensus(rubric, compareContentSummary.entries, dim.id)
                      : null;
                    const singleCompare = contentSummary.count === 1 && compareVersion
                      ? findMatchingJudgeData<ContentReview>(compareAllReviews, contentSummary.entries[0]!.review.judgeModel, "content")
                      : null;
                    const prevScore = singleCompare
                      ? computeSingleDimensionScore(rubric, dim.id, singleCompare)
                      : (prev?.mean ?? null);
                    const d = formatDelta(cur && prevScore != null ? cur.mean - prevScore : null);
                    return (
                      <div key={dim.id} className="rb-dim-cell">
                        <dt className="rb-dim-label">{dim.name}</dt>
                        <dd className="rb-dim-value">
                          <span>{cur ? formatScore(cur.mean) : "—"}</span>
                          <small>/ {dim.max}</small>
                          {cur && cur.perJudge.length > 1 && cur.spread > 0 && (
                            <small className="ra-mono">({cur.min}–{cur.max})</small>
                          )}
                          {prevScore != null && <span className={`rb-delta ${d.cls}`}>{d.text}</span>}
                        </dd>
                      </div>
                    );
                  })}
                </dl>
              </div>
            )}

            <div className="rb-track-section">
              {visualSummary && visualRubric ? (
                <>
                  <div className="rb-track-head">
                    <span className="rb-track-title">
                      视觉友好度维度{visualSummary.count > 1 ? `（${visualSummary.count} 位评委均值）` : ""}
                    </span>
                    <div className="rb-veto-row">
                      {renderAggregatedVetoBadges(visualRubric.vetoRules, visualSummary.entries)}
                      {[...new Set(visualSummary.entries.flatMap(e => e.data.viewports ?? []))].map(vp => (
                        <span key={vp} className="ra-badge ra-mono">{vp}</span>
                      ))}
                    </div>
                  </div>
                  <dl className="rb-dim-grid">
                    {visualRubric.dimensions.map(dim => {
                      const cur = computeDimensionConsensus(visualRubric, visualSummary.entries, dim.id);
                      const prev = compareVisualSummary
                        ? computeDimensionConsensus(visualRubric, compareVisualSummary.entries, dim.id)
                        : null;
                      const singleCompare = visualSummary.count === 1 && compareVersion
                        ? findMatchingJudgeData<VisualReview>(compareAllReviews, visualSummary.entries[0]!.review.judgeModel, "visual")
                        : null;
                      const prevScore = singleCompare
                        ? computeSingleDimensionScore(visualRubric, dim.id, singleCompare)
                        : (prev?.mean ?? null);
                      const d = formatDelta(cur && prevScore != null ? cur.mean - prevScore : null);
                      return (
                        <div key={dim.id} className="rb-dim-cell">
                          <dt className="rb-dim-label">{dim.name}</dt>
                          <dd className="rb-dim-value">
                            <span>{cur ? formatScore(cur.mean) : "—"}</span>
                            <small>/ {dim.max}</small>
                            {cur && cur.perJudge.length > 1 && cur.spread > 0 && (
                              <small className="ra-mono">({cur.min}–{cur.max})</small>
                            )}
                            {prevScore != null && <span className={`rb-delta ${d.cls}`}>{d.text}</span>}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                </>
              ) : (
                <p className="rb-visual-unrated">
                  视觉友好度：{activeJudgeId !== "all" ? "该评委未提交视觉评分" : "该版本尚未录入视觉评分"}，可切至「视觉明细」查看 10 项视觉基准。
                </p>
              )}
            </div>

            <div className="ra-tabbar rb-views">
              <div className="ra-segmented" role="group" aria-label="评测视图">
                <button type="button" aria-pressed={effectiveTab === "subitems"} onClick={() => setTab("subitems")}>
                  内容明细{contentSummary && contentSummary.count > 1 ? ` · ${contentSummary.count}评` : ""}
                </button>
                <button type="button" aria-pressed={effectiveTab === "visual"} onClick={() => setTab("visual")}>
                  视觉明细{visualSummary ? ` · ${formatScore(visualSummary.meanScore)}` : ""}
                </button>
                <button type="button" aria-pressed={effectiveTab === "history"} onClick={() => setTab("history")}>
                  历史版本 ({versions.length})
                </button>
                {!embedded && (
                  <button type="button" aria-pressed={effectiveTab === "article"} onClick={() => setTab("article")}>
                    原文对照
                  </button>
                )}
                <button type="button" aria-pressed={effectiveTab === "feedback"} onClick={() => setTab("feedback")}>
                  负反馈{mergedFeedback.length ? ` (${mergedFeedback.length})` : ""}
                </button>
              </div>
            </div>

            {effectiveTab === "subitems" && (
              !contentSummary ? (
                <p className="rb-empty-state">当前所选评委视角未包含内容评分明细。</p>
              ) : contentSummary.count === 1 ? (
                <SubItemsSingleTable
                  rubric={rubric}
                  entry={contentSummary.entries[0]!}
                  compareVersion={compareVersion}
                  compareAllReviews={compareAllReviews}
                  compareSummary={compareContentSummary}
                />
              ) : (
                <SubItemsMultiTable
                  rubric={rubric}
                  entries={contentSummary.entries}
                  track="content"
                  ariaLabel="多评委内容分项评分对照"
                />
              )
            )}

            {effectiveTab === "visual" && (
              <div className="rb-visual-panel">
                {pairedScreenshots.length > 0 && (
                  <div className="rb-shots-section">
                    <div className="rb-shots-toolbar">
                      <h2>渲染截图预览</h2>
                      {compareScreenshots.length > 0 && compareVersion && (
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

                    {splitShots && compareVersion && compareScreenshots.length > 0 ? (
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
                        {activeScreenshots.map(shot => renderScreenshotFigure(shot, activeVersion.versionNumber))}
                      </div>
                    )}
                  </div>
                )}

                {visualSummary && visualRubric ? (
                  visualSummary.count === 1 ? (
                    <VisualSingleTable
                      rubric={visualRubric}
                      entry={visualSummary.entries[0]!}
                      compareVersion={compareVersion}
                      compareAllReviews={compareAllReviews}
                      compareSummary={compareVisualSummary}
                    />
                  ) : (
                    <SubItemsMultiTable
                      rubric={visualRubric}
                      entries={visualSummary.entries}
                      track="visual"
                      ariaLabel="多评委视觉分项评分对照"
                    />
                  )
                ) : (
                  <div className="rb-visual-fallback">
                    <p className="rb-empty-state">
                      {activeJudgeId !== "all"
                        ? "当前选中的评委未提交视觉友好度评分；可切换「全部评委」查看其他视觉评委。"
                        : "该历史版本仅记录了内容分析评分，尚未执行视觉友好度评分。下方展示视觉评分红线与 10 小项基准。"}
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

            {effectiveTab === "history" && (
              <div className="min-w-0 overflow-x-auto" role="region" aria-label="版本历史" tabIndex={0}>
                <Table className="min-w-[44rem] [&_td]:whitespace-normal [&_td]:align-top">
                  <TableHeader>
                    <TableRow>
                      <TableHead>版本</TableHead>
                      <TableHead>修改目标</TableHead>
                      <TableHead style={{ textAlign: "right" }}>内容均分</TableHead>
                      <TableHead style={{ textAlign: "right" }}>内容 Δ</TableHead>
                      <TableHead style={{ textAlign: "right" }}>视觉均分</TableHead>
                      <TableHead style={{ textAlign: "right" }}>视觉 Δ</TableHead>
                      <TableHead>评级 / 评委</TableHead>
                      <TableHead>Commit / 时间</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {[...versions].reverse().map(v => {
                      const idx = versions.findIndex(x => x.versionId === v.versionId);
                      const prev = idx > 0 ? versions[idx - 1] : null;
                      const vReviews = getVersionReviews(v);
                      const prevReviews = prev ? getVersionReviews(prev) : [];
                      const vc = summarizeTrack(vReviews, "content");
                      const prevVc = summarizeTrack(prevReviews, "content");
                      const vv = summarizeTrack(vReviews, "visual");
                      const prevVv = summarizeTrack(prevReviews, "visual");
                      const contentD = formatDelta(
                        vc ? (prevVc ? vc.meanScore - prevVc.meanScore : (vc.count === 1 ? vc.entries[0]!.data.deltaFromPrev ?? null : null)) : null,
                      );
                      const visualD = formatDelta(
                        vv ? (prevVv ? vv.meanScore - prevVv.meanScore : (vv.count === 1 ? vv.entries[0]!.data.deltaFromPrev ?? null : null)) : null,
                      );
                      return (
                        <TableRow
                          key={v.versionId}
                          className="cursor-pointer"
                          data-state={v.versionId === activeVersion.versionId ? "selected" : undefined}
                          onClick={() => handleSelectVersion(v.versionId)}
                        >
                          <TableCell>
                            <button type="button" className="rb-history-select ra-mono" aria-pressed={v.versionId === activeVersion.versionId}>
                              v{v.versionNumber}{v.isBaseline ? "（基线）" : ""}
                            </button>
                          </TableCell>
                          <TableCell>{v.goal}</TableCell>
                          <TableCell className="text-right tabular-nums">
                            {vc ? (
                              <>
                                {formatScore(vc.meanScore)}
                                {vc.count > 1 && <small className="ml-1 text-muted-foreground">({vc.count})</small>}
                              </>
                            ) : "未评"}
                          </TableCell>
                          <TableCell className="text-right tabular-nums"><span className={`rb-delta ${contentD.cls}`}>{contentD.text}</span></TableCell>
                          <TableCell className="text-right tabular-nums">
                            {vv ? (
                              <>
                                {formatScore(vv.meanScore)}
                                {vv.count > 1 && <small className="ml-1 text-muted-foreground">({vv.count})</small>}
                              </>
                            ) : "未评"}
                          </TableCell>
                          <TableCell className="text-right tabular-nums"><span className={`rb-delta ${visualD.cls}`}>{visualD.text}</span></TableCell>
                          <TableCell>
                            <div className="rb-history-badges">
                              {vc && (
                                <span className="ra-badge" data-status={gradeStatus(vc.grade, vc.anyVetoTriggered)}>
                                  {vc.anyVetoTriggered ? "内容红线" : `内 ${vc.grade}`}
                                </span>
                              )}
                              {vv && (
                                <span className="ra-badge" data-status={gradeStatus(vv.grade, vv.anyVetoTriggered)}>
                                  {vv.anyVetoTriggered ? "视觉红线" : `视 ${vv.grade}`}
                                </span>
                              )}
                              <span className="ra-badge">{vReviews.length} 评</span>
                            </div>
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

            {!embedded && effectiveTab === "article" && (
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
                          {compareContentSummary ? `内容 ${formatScore(compareContentSummary.meanScore)} 分` : ""}
                          {compareVisualSummary ? ` · 视觉 ${formatScore(compareVisualSummary.meanScore)} 分` : ""}
                        </span>
                      </div>
                      <ArticleView version={compareVersion} previewWidth={previewWidth} />
                    </div>
                  )}
                  <div className="rb-article-pane">
                    <div className="rb-article-pane-head">
                      <span>当前版本 v{activeVersion.versionNumber}{activeVersion.isBaseline ? " (Baseline)" : ""}</span>
                      <span className="ra-mono">
                        {activeVersion.rawArticle.format}
                        {contentSummary ? ` · 内容 ${formatScore(contentSummary.meanScore)} 分` : ""}
                        {visualSummary ? ` · 视觉 ${formatScore(visualSummary.meanScore)} 分` : ""}
                      </span>
                    </div>
                    <ArticleView version={activeVersion} previewWidth={previewWidth} />
                  </div>
                </div>
              </div>
            )}

            {effectiveTab === "feedback" && (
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
                    visibleFeedback.map((fb, idx) => (
                      <article key={`${fb.reviewId}-${fb.track}-${fb.priority}-${fb.rootCause}-${idx}`} className="rb-feedback-item">
                        <div className="rb-feedback-head">
                          <span className="ra-badge" data-status="caution">
                            {fb.track === "visual" ? "视觉" : "内容"} · P{fb.priority} · {fb.rootCause}
                          </span>
                          <span className="ra-badge" title={fb.judgeModel}>{fb.judgeName}</span>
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

function SubItemsSingleTable({
  rubric,
  entry,
  compareVersion,
  compareAllReviews,
  compareSummary,
}: {
  rubric: RubricDef;
  entry: { review: BenchmarkJudgeReview; data: ContentReview };
  compareVersion: BenchmarkVersion | null;
  compareAllReviews: readonly BenchmarkJudgeReview[];
  compareSummary: TrackSummary<ContentReview> | null;
}) {
  const curMap = useMemo(() => new Map(entry.data.subItems.map(i => [i.id, i])), [entry.data.subItems]);
  const prevConsensusMap = useMemo(() => {
    if (!compareVersion || !compareSummary) return null;
    const matchedJudge = findMatchingJudgeData<ContentReview>(compareAllReviews, entry.review.judgeModel, "content");
    if (matchedJudge) {
      return new Map(matchedJudge.subItems.map(i => [i.id, i.score]));
    }
    const map = new Map<string, number>();
    for (const sub of rubric.subItems) {
      const c = computeSubItemConsensus(compareSummary.entries, sub.id, "content");
      if (c) map.set(sub.id, c.mean);
    }
    return map;
  }, [compareVersion, compareSummary, compareAllReviews, entry.review.judgeModel, rubric.subItems]);

  return (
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
                const cur = curMap.get(sub.id);
                const prevScore = prevConsensusMap?.get(sub.id);
                const delta = cur && prevScore != null ? cur.score - prevScore : cur?.delta ?? null;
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
  );
}

function VisualSingleTable({
  rubric,
  entry,
  compareVersion,
  compareAllReviews,
  compareSummary,
}: {
  rubric: RubricDef;
  entry: { review: BenchmarkJudgeReview; data: VisualReview };
  compareVersion: BenchmarkVersion | null;
  compareAllReviews: readonly BenchmarkJudgeReview[];
  compareSummary: TrackSummary<VisualReview> | null;
}) {
  const curMap = useMemo(() => new Map(entry.data.subItems.map(i => [i.id, i])), [entry.data.subItems]);
  const prevConsensusMap = useMemo(() => {
    if (!compareVersion || !compareSummary) return null;
    const matchedJudge = findMatchingJudgeData<VisualReview>(compareAllReviews, entry.review.judgeModel, "visual");
    if (matchedJudge) {
      return new Map(matchedJudge.subItems.map(i => [i.id, i.score]));
    }
    const map = new Map<string, number>();
    for (const sub of rubric.subItems) {
      const c = computeSubItemConsensus(compareSummary.entries, sub.id, "visual");
      if (c) map.set(sub.id, c.mean);
    }
    return map;
  }, [compareVersion, compareSummary, compareAllReviews, entry.review.judgeModel, rubric.subItems]);

  return (
    <div className="min-w-0 overflow-x-auto" role="region" aria-label="视觉分项评分" tabIndex={0}>
      <Table className="min-w-[40rem] [&_td]:whitespace-normal [&_td]:align-top">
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
          {rubric.dimensions.map(dim => (
            <Fragment key={dim.id}>
              <TableRow className="bg-muted/40 font-semibold">
                <TableCell colSpan={7}>{dim.id} · {dim.name}（满分 {dim.max}）</TableCell>
              </TableRow>
              {rubric.subItems.filter(s => s.dimension === dim.id).map(sub => {
                const cur = curMap.get(sub.id);
                const prevScore = prevConsensusMap?.get(sub.id);
                const delta = cur && prevScore != null ? cur.score - prevScore : cur?.delta ?? null;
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
  );
}

function SubItemsMultiTable({
  rubric,
  entries,
  track,
  ariaLabel,
}: {
  rubric: RubricDef;
  entries: ReadonlyArray<{ review: BenchmarkJudgeReview; data: ContentReview | VisualReview }>;
  track: "content" | "visual";
  ariaLabel: string;
}) {
  const totalCols = 5 + entries.length;
  return (
    <div className="min-w-0 overflow-x-auto" role="region" aria-label={ariaLabel} tabIndex={0}>
      <Table className="min-w-[46rem] [&_td]:whitespace-normal [&_td]:align-top">
        <TableHeader>
          <TableRow>
            <TableHead>编号</TableHead>
            <TableHead>小项名称</TableHead>
            <TableHead style={{ textAlign: "right" }}>均分</TableHead>
            <TableHead>差值</TableHead>
            {entries.map(e => (
              <TableHead key={e.review.reviewId} style={{ textAlign: "right" }} title={e.review.judgeModel}>
                {e.review.judgeName}
              </TableHead>
            ))}
            <TableHead>各评委依据</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rubric.dimensions.map(dim => (
            <Fragment key={dim.id}>
              <TableRow className="bg-muted/40 font-semibold">
                <TableCell colSpan={totalCols}>{dim.id} · {dim.name}（满分 {dim.max}）</TableCell>
              </TableRow>
              {rubric.subItems.filter(s => s.dimension === dim.id).map(sub => {
                const consensus = computeSubItemConsensus(entries, sub.id, track);
                const byJudge = new Map(consensus?.perJudge.map(p => [p.reviewId, p]) ?? []);
                return (
                  <TableRow key={sub.id}>
                    <TableCell className="ra-mono">{sub.id}</TableCell>
                    <TableCell style={{ whiteSpace: "nowrap" }}>{sub.name}</TableCell>
                    <TableCell className="text-right tabular-nums font-semibold">
                      {consensus ? `${formatScore(consensus.mean)} / ${sub.max}` : `— / ${sub.max}`}
                    </TableCell>
                    <TableCell>
                      {consensus ? (
                        consensus.isDisagreement ? (
                          <span className="ra-badge" data-status="caution">分歧 Δ{formatScore(consensus.spread)}</span>
                        ) : consensus.spread > 0 ? (
                          <span className="ra-mono text-xs text-muted-foreground">Δ{formatScore(consensus.spread)}</span>
                        ) : (
                          <span className="ra-mono text-xs text-muted-foreground">一致</span>
                        )
                      ) : "—"}
                    </TableCell>
                    {entries.map(e => {
                      const p = byJudge.get(e.review.reviewId);
                      return (
                        <TableCell key={e.review.reviewId} className="text-right tabular-nums">
                          {p ? (
                            <div className="inline-flex flex-col items-end gap-0.5">
                              <span>{p.score} / {sub.max}</span>
                              {p.rootCause && <span className="ra-badge" data-status="caution">{p.rootCause}</span>}
                            </div>
                          ) : "—"}
                        </TableCell>
                      );
                    })}
                    <TableCell className="rb-evidence">
                      {consensus?.perJudge.length ? (
                        <div className="rb-multi-evidence">
                          {consensus.perJudge.map(p => (
                            <div key={p.reviewId} className="rb-multi-evidence-item">
                              <strong>{p.judgeName}</strong>
                              {p.viewport && <code className="ra-mono"> [{p.viewport}]</code>}
                              <span>：{p.evidence || "—"}</span>
                            </div>
                          ))}
                        </div>
                      ) : "—"}
                    </TableCell>
                  </TableRow>
                );
              })}
            </Fragment>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
