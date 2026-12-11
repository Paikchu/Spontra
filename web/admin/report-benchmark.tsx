/// <reference types="vite/client" />
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/web/shared/ui/select";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  compareBenchmarkVersions,
  computeDimensionConsensus,
  computeSingleDimensionScore,
  computeSubItemConsensus,
  filterBenchmarkVersionsForArticle,
  findBenchmarksForTicker,
  formatBenchmarkVersionLabel,
  formatScore,
  getLoadedBenchmarkDataset,
  getVersionReviews,
  getVersionScreenshots,
  loadBenchmarkDataset,
  screenshotMatchKey,
  summarizeTrack,
  type ArticleEditionRef,
  type BenchmarkDataset,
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
type LightboxTarget = {
  shot: VisualScreenshot;
  resolvedSrc: string;
  versionLabel: string;
};

export type ReportBenchmarkProps = {
  ticker: string;
  /** Lock to a specific benchmark entry (undefined = auto-pick for ticker, null = explicitly none). */
  entry?: BenchmarkEntry | null;
  /** Active left-pane article metadata used to strictly scope benchmark reports. */
  articleContext?: ArticleEditionRef | null;
  /** Full list of article editions for the active filing to disambiguate version/temporal links. */
  allArticles?: readonly ArticleEditionRef[];
  selectedVersionId?: string;
  onSelectVersionId?: (versionId: string) => void;
  compareVersionId?: string;
  onCompareVersionIdChange?: (versionId: string) => void;
  /** Optional jump handler into Agent 思维链 for a specific runId. */
  onInspectTrace?: (runId: string) => void;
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

function fmtShortDateTime(value: string | null | undefined): string {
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
  return `${get("year")}.${get("month")}.${get("day")} ${get("hour")}:${get("minute")}`;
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

function screenshotAlt(shot: VisualScreenshot, versionLabelText: string): string {
  const details = [shot.viewport, shot.theme === "dark" ? "深色" : shot.theme === "light" ? "浅色" : "", shot.surface]
    .filter(Boolean)
    .join(" · ");
  return details ? `${versionLabelText} ${shot.label}（${details}）` : `${versionLabelText} ${shot.label}`;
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
  itemsTitle,
  ariaPrefix,
}: {
  rubricDef: RubricDef;
  rubricVersion: string;
  vetoTitle: string;
  itemsTitle: string;
  ariaPrefix: string;
}) {
  return (
    <div className="rb-rubric-stack">
      <div>
        <div className="rb-title-row">
          <h2>{vetoTitle}</h2>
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

function ArticleView({ version }: { version: BenchmarkVersion }) {
  if (version.rawArticle.format === "html") {
    return (
      <div className="rb-article-frame-wrap">
        <iframe
          className="rb-article-frame"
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
  articleContext = null,
  allArticles,
  selectedVersionId: controlledVersionId,
  onSelectVersionId,
  compareVersionId: controlledCompareId,
  onCompareVersionIdChange,
  onInspectTrace,
  embedded = false,
}: ReportBenchmarkProps) {
  const [dataset, setDataset] = useState<BenchmarkDataset | null>(() => getLoadedBenchmarkDataset());
  useEffect(() => {
    if (dataset) return;
    let active = true;
    void loadBenchmarkDataset().then(loaded => { if (active) setDataset(loaded); });
    return () => { active = false; };
  }, [dataset]);
  const benchmarks = useMemo(() => findBenchmarksForTicker(ticker, dataset), [ticker, dataset]);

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
  const [splitShots, setSplitShots] = useState(false);
  const [feedbackFilter, setFeedbackFilter] = useState<FeedbackTrackFilter>("all");
  const [lightboxShot, setLightboxShot] = useState<LightboxTarget | null>(null);
  const lightboxRef = useRef<HTMLDialogElement>(null);
  const rubric = dataset?.rubric ?? { vetoRules: [], dimensions: [], subItems: [] };
  const visualRubric = dataset?.visualRubric;
  const visualRubricVersion = dataset?.visualRubricVersion ?? "10-subitems.v1";

  const allEntryVersions = useMemo(
    () => (activeEntry ? [...activeEntry.versions].sort(compareBenchmarkVersions) : []),
    [activeEntry],
  );

  const versions = useMemo(() => {
    return articleContext
      ? filterBenchmarkVersionsForArticle(allEntryVersions, articleContext, allArticles)
      : allEntryVersions;
  }, [allEntryVersions, articleContext, allArticles]);

  const versionLabel = (v: BenchmarkVersion) =>
    formatBenchmarkVersionLabel(v, allEntryVersions, articleContext?.version);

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

  function summarizeVetos(
    rules: RubricDef["vetoRules"],
    entries: ReadonlyArray<{ review: BenchmarkJudgeReview; data: ContentReview | VisualReview }>,
  ) {
    const items = rules.map(rule => {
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
      return {
        rule,
        pass: failed.length === 0,
        failedCount: failed.length,
        totalCount: entries.length,
        checks,
      };
    });
    const failedItems = items.filter(i => !i.pass);
    const tooltip = items
      .map(i => `${i.rule.id} ${i.rule.name}: ${i.pass ? "通过" : `触发 ${i.failedCount}/${i.totalCount}`}`)
      .join("\n");
    return { items, failedItems, allPassed: failedItems.length === 0, tooltip };
  }

  function renderCompactVetoSummary(
    rules: RubricDef["vetoRules"],
    entries: ReadonlyArray<{ review: BenchmarkJudgeReview; data: ContentReview | VisualReview }>,
  ) {
    const { failedItems, allPassed, tooltip } = summarizeVetos(rules, entries);
    if (allPassed) {
      const first = rules[0]?.id ?? "V1";
      const last = rules[rules.length - 1]?.id ?? first;
      const rangeLabel = rules.length > 1 ? `${first}–${last}` : first;
      return (
        <span className="rb-veto-summary is-pass" title={tooltip}>
          {rangeLabel} 全部通过
        </span>
      );
    }
    return (
      <span className="rb-veto-summary is-fail" title={tooltip}>
        触发红线：{failedItems.map(i => `${i.rule.id} ${i.rule.name}${i.totalCount > 1 ? ` (${i.failedCount}/${i.totalCount})` : ""}`).join(" · ")}
      </span>
    );
  }

  function renderScreenshotFigure(shot: VisualScreenshot, versionLabelText: string, prefixLabel?: string) {
    const resolvedSrc = resolveScreenshotSrc(shot.src);
    const metaText = [shot.viewport, shot.theme === "dark" ? "深色" : shot.theme === "light" ? "浅色" : "", shot.surface]
      .filter(Boolean)
      .join(" · ");
    const alt = screenshotAlt(shot, versionLabelText);
    return (
      <figure key={`${versionLabelText}-${shot.id}`} className="rb-shot-card">
        <div className="rb-shot-head">
          <span className="rb-shot-title">{prefixLabel ? `${prefixLabel} · ` : ""}{shot.label}</span>
          {metaText && <span className="ra-badge">{metaText}</span>}
        </div>
        {resolvedSrc ? (
          <button
            type="button"
            className="rb-shot-trigger"
            aria-label={`放大查看 ${alt}`}
            onClick={() => setLightboxShot({ shot, resolvedSrc, versionLabel: versionLabelText })}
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

  const hasArticleRaw = Boolean(activeVersion?.rawArticle.content?.trim().length);

  function renderBenchmarkOption(v: BenchmarkVersion) {
    const vReviews = getVersionReviews(v);
    const vc = summarizeTrack(vReviews, "content");
    const vv = summarizeTrack(vReviews, "visual");
    const scores = [
      vc ? `内 ${formatScore(vc.meanScore)}` : null,
      vv ? `视 ${formatScore(vv.meanScore)}` : null,
    ].filter(Boolean).join(" / ");
    return (
      <SelectItem key={v.versionId} value={v.versionId}>
        {versionLabel(v)}
        {v.runStatus === "failed" ? " · 未发布" : ""}
        {v.isBaseline ? " · 基线" : ""}
        {` · ${fmtShortDateTime(v.createdAt)}`}
        {scores ? ` · ${scores}` : ""}
      </SelectItem>
    );
  }

  const effectiveTab: TabKey = (tab === "article" && !hasArticleRaw) || (tab === "history" && versions.length <= 1)
    ? "subitems"
    : tab;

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
              <h2>{activeEntry && articleContext ? "当前文章版本暂无评测记录" : "当前报告暂无评测记录"}</h2>
              {!articleContext && benchmarks.length > 0 && (
                <p className="mt-1 text-[13px] text-muted-foreground">
                  已评测：{benchmarks.map(b => `${b.form} · ${b.periodEnd}`).join("、")}
                </p>
              )}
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
                itemsTitle="视觉友好度评分项目"
                ariaPrefix="视觉"
              />
            ) : (
              <RubricTables
                rubricDef={rubric}
                rubricVersion={dataset?.rubricVersion ?? ""}
                vetoTitle="内容评分红线"
                itemsTitle="内容评分项目"
                ariaPrefix="内容"
              />
            )}
          </div>
        ) : !dataset ? (
          <p className="text-sm text-muted-foreground" role="status">加载质检数据中…</p>
        ) : (
          <>
            <div className="rb-band-top">
              {!embedded && (
                <header className="rb-head">
                  <div className="rb-title-row">
                    <h1>{activeEntry.ticker} · {activeEntry.form} · {activeEntry.periodEnd}</h1>
                    <div className="rb-head-stamp">
                      <span>{versionLabel(activeVersion)}</span>
                      {activeVersion.isBaseline && <span>基线</span>}
                      <span className="tabular-nums">{fmtShortDateTime(activeVersion.createdAt)}</span>
                    </div>
                  </div>
                </header>
              )}

              <div className="rb-toolbar">
                <div className="rb-toolbar-primary">
                  {versions.length > 1 ? (
                    <Select value={activeVersion.versionId} onValueChange={handleSelectVersion}>
                      <SelectTrigger aria-label="选择评测报告" className="h-8 w-full min-w-0 text-[13px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {[...versions].reverse().map(renderBenchmarkOption)}
                      </SelectContent>
                    </Select>
                  ) : (
                    <span className="rb-single-version tabular-nums">
                      评测 {versionLabel(activeVersion)}
                      {activeVersion.isBaseline ? " · 基线" : ""}
                      {` · ${fmtShortDateTime(activeVersion.createdAt)}`}
                    </span>
                  )}
                </div>
                {versions.length > 1 && (
                  <div className="rb-compare-control">
                    <span>对照</span>
                    <Select value={compareVersionId} onValueChange={handleCompareChange}>
                      <SelectTrigger aria-label="对照版本" className="h-8 w-auto min-w-36 max-w-full text-[13px]"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="auto">上一版本（自动）</SelectItem>
                        <SelectItem value="none">不对照</SelectItem>
                        {[...versions]
                          .reverse()
                          .filter(v => v.versionId !== activeVersion.versionId)
                          .map(v => {
                            const vReviews = getVersionReviews(v);
                            const vc = summarizeTrack(vReviews, "content");
                            const vv = summarizeTrack(vReviews, "visual");
                            return (
                              <SelectItem key={v.versionId} value={v.versionId}>
                                {versionLabel(v)}{v.isBaseline ? " 基线" : ""}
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

              <dl className="rb-score-hero" aria-label="双轨总分">
                {([
                  {
                    key: "content",
                    label: `内容分析${contentSummary && contentSummary.count > 1 ? "均值" : ""}`,
                    summary: contentSummary,
                    delta: contentDelta,
                    compareRef: compareVersion ? `较 ${versionLabel(compareVersion)}` : "较上版",
                    pairwise: activeContentPairwise,
                    veto: contentSummary ? summarizeVetos(rubric.vetoRules, contentSummary.entries) : null,
                    ruleCount: rubric.vetoRules.length,
                  },
                  {
                    key: "visual",
                    label: `视觉友好度${visualSummary && visualSummary.count > 1 ? "均值" : ""}`,
                    summary: visualSummary,
                    delta: visualDelta,
                    compareRef: compareVisualSummary && compareVersion ? `较 ${versionLabel(compareVersion)}` : "较上版",
                    pairwise: activeVisualPairwise,
                    veto: visualSummary && visualRubric ? summarizeVetos(visualRubric.vetoRules, visualSummary.entries) : null,
                    ruleCount: visualRubric?.vetoRules.length ?? 0,
                  },
                ] as const).map(item => (
                  <div key={item.key} className="rb-hero-cell">
                    <dt className="rb-hero-head">
                      <span className="rb-hero-label">{item.label}</span>
                      {item.summary && (
                        <span className="rb-hero-grade" data-status={gradeStatus(item.summary.grade, item.summary.anyVetoTriggered)}>
                          {item.summary.grade}
                        </span>
                      )}
                      {item.pairwise && (
                        <span className="rb-hero-ab" data-status={pairwiseStatus(item.pairwise.outcome)} title={item.pairwise.summary}>
                          A/B {item.pairwise.outcome}
                        </span>
                      )}
                    </dt>
                    <dd className="rb-hero-body">
                      {item.summary ? (
                        <>
                          <div className="rb-hero-num-row">
                            <strong className="rb-hero-num">{formatScore(item.summary.meanScore)}</strong>
                            <span className="rb-score-max">/ 100</span>
                            {item.delta != null && (() => {
                              const d = formatDelta(item.delta);
                              return <span className={`rb-delta ${d.cls}`}>{item.compareRef} {d.text}</span>;
                            })()}
                          </div>
                          <div className="rb-hero-sub" title={item.veto?.tooltip}>
                            {item.veto && (
                              <span className={item.veto.allPassed ? "rb-veto-ok" : "rb-veto-fail"}>
                                {item.veto.allPassed
                                  ? `红线 ${item.ruleCount}/${item.ruleCount} 通过`
                                  : `红线触发：${item.veto.failedItems.map(i => `${i.rule.id} ${i.rule.name}`).join("、")}`}
                              </span>
                            )}
                            {item.summary.count > 1 && (
                              <span className="tabular-nums">
                                区间 {item.summary.minScore}–{item.summary.maxScore} · {item.summary.count} 评
                              </span>
                            )}
                          </div>
                        </>
                      ) : (
                        <span className="rb-score-unrated">未评</span>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>

            <div className="rb-goal-block">
              {activeVersion.runStatus === "failed" && (
                <div className="rb-failed-run-banner" role="status">
                  <div className="rb-failed-run-head">
                    <span className="ra-badge" data-status="failed">未发布 · 失败运行</span>
                    {activeVersion.failureStage && <span className="ra-badge" data-status="caution">{activeVersion.failureStage}</span>}
                    {activeVersion.runId && onInspectTrace && (
                      <button
                        type="button"
                        className="fm-button"
                        onClick={() => onInspectTrace(activeVersion.runId!)}
                      >
                        查看思维链
                      </button>
                    )}
                    {activeVersion.runId && <code className="rb-failed-run-id ra-mono">{activeVersion.runId}</code>}
                  </div>
                  {activeVersion.failureReason && (
                    <p className="rb-failed-run-reason">{activeVersion.failureReason}</p>
                  )}
                  {activeVersion.telemetry && (
                    <div className="rb-failed-run-metrics tabular-nums">
                      <span>轮次 {activeVersion.telemetry.turns}/{activeVersion.telemetry.maxTurns}</span>
                      {activeVersion.telemetry.durationMs != null && (
                        <span>耗时 {(activeVersion.telemetry.durationMs / 60_000).toFixed(1)}m</span>
                      )}
                      {activeVersion.telemetry.inputTokens != null && (
                        <span>
                          输入 {(activeVersion.telemetry.inputTokens / 1_000_000).toFixed(2)}M
                          {activeVersion.telemetry.cacheHitRatePct != null ? ` (缓存 ${activeVersion.telemetry.cacheHitRatePct.toFixed(1)}%)` : ""}
                        </span>
                      )}
                      {activeVersion.telemetry.outputTokens != null && (
                        <span>输出 {Math.round(activeVersion.telemetry.outputTokens / 1000)}K</span>
                      )}
                      {activeVersion.telemetry.compactions != null && (
                        <span>压缩 {activeVersion.telemetry.compactions} 次</span>
                      )}
                    </div>
                  )}
                </div>
              )}
              <p className="rb-goal-text">{activeVersion.goal}</p>
              {(activeVersion.gitCommit || activeVersion.generatorModel || (activeVersion.artifactVersion != null && activeVersion.artifactVersion !== articleContext?.version)) && (
                <div className="rb-goal-provenance">
                  {activeVersion.gitCommit && <span>Commit <code className="ra-mono">{activeVersion.gitCommit}</code></span>}
                  {activeVersion.generatorModel && <span>{activeVersion.generatorModel}</span>}
                  {activeVersion.artifactVersion != null && activeVersion.artifactVersion !== articleContext?.version && (
                    <span>对应文章 v{activeVersion.artifactVersion}</span>
                  )}
                </div>
              )}
            </div>

            <div className="rb-dim-tracks">
              {contentSummary && (() => {
                const contentVeto = summarizeVetos(rubric.vetoRules, contentSummary.entries);
                return (
                  <section className="rb-dim-track" aria-label="内容维度评分">
                    <div className="rb-track-head">
                      <h2 className="rb-track-title">
                        内容维度{contentSummary.count > 1 ? <small>（{contentSummary.count} 评均值）</small> : null}
                      </h2>
                      {!contentVeto.allPassed && (
                        <div className="rb-track-meta">
                          {renderCompactVetoSummary(rubric.vetoRules, contentSummary.entries)}
                        </div>
                      )}
                    </div>
                    <dl className="rb-dim-list">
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
                        const deltaVal = cur && prevScore != null ? cur.mean - prevScore : null;
                        const d = formatDelta(deltaVal);
                        const ratio = cur && dim.max > 0 ? Math.max(0, Math.min(1, cur.mean / dim.max)) : 0;
                        const tone = (deltaVal != null && deltaVal < 0) || ratio < 0.75 ? "warn" : cur && cur.mean >= dim.max ? "full" : "ok";
                        return (
                          <div key={dim.id} className="rb-dim-row">
                            <dt className="rb-dim-key">
                              <span className="rb-dim-id">{dim.id}</span>
                              <span className="rb-dim-name">{dim.name}</span>
                            </dt>
                            <dd className="rb-dim-metrics">
                              <div className="rb-dim-bar" aria-hidden="true">
                                <div className="rb-dim-bar-fill" data-tone={tone} style={{ width: `${ratio * 100}%` }} />
                              </div>
                              <span className="rb-dim-score tabular-nums">
                                <strong>{cur ? formatScore(cur.mean) : "—"}</strong>
                                <small>/ {dim.max}</small>
                              </span>
                              <span className={`rb-dim-delta rb-delta ${d.cls}`}>{prevScore != null ? d.text : ""}</span>
                            </dd>
                          </div>
                        );
                      })}
                    </dl>
                  </section>
                );
              })()}

              <section className="rb-dim-track" aria-label="视觉友好度维度评分">
                {visualSummary && visualRubric ? (() => {
                  const visualVeto = summarizeVetos(visualRubric.vetoRules, visualSummary.entries);
                  const vps = [...new Set(visualSummary.entries.flatMap(e => e.data.viewports ?? []))];
                  return (
                    <>
                      <div className="rb-track-head">
                        <h2 className="rb-track-title">
                          视觉友好度维度{visualSummary.count > 1 ? <small>（{visualSummary.count} 评均值）</small> : null}
                        </h2>
                        {(!visualVeto.allPassed || vps.length > 0) && (
                          <div className="rb-track-meta">
                            {!visualVeto.allPassed && renderCompactVetoSummary(visualRubric.vetoRules, visualSummary.entries)}
                            {vps.length > 0 && (
                              <span className="rb-track-vps" title={vps.join(" · ")}>{vps.length} 视口</span>
                            )}
                          </div>
                        )}
                      </div>
                      <dl className="rb-dim-list">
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
                          const deltaVal = cur && prevScore != null ? cur.mean - prevScore : null;
                          const d = formatDelta(deltaVal);
                          const ratio = cur && dim.max > 0 ? Math.max(0, Math.min(1, cur.mean / dim.max)) : 0;
                          const tone = (deltaVal != null && deltaVal < 0) || ratio < 0.75 ? "warn" : cur && cur.mean >= dim.max ? "full" : "ok";
                          return (
                            <div key={dim.id} className="rb-dim-row">
                              <dt className="rb-dim-key">
                                <span className="rb-dim-id">{dim.id}</span>
                                <span className="rb-dim-name">{dim.name}</span>
                              </dt>
                              <dd className="rb-dim-metrics">
                                <div className="rb-dim-bar" aria-hidden="true">
                                  <div className="rb-dim-bar-fill" data-tone={tone} style={{ width: `${ratio * 100}%` }} />
                                </div>
                                <span className="rb-dim-score tabular-nums">
                                  <strong>{cur ? formatScore(cur.mean) : "—"}</strong>
                                  <small>/ {dim.max}</small>
                                </span>
                                <span className={`rb-dim-delta rb-delta ${d.cls}`}>{prevScore != null ? d.text : ""}</span>
                              </dd>
                            </div>
                          );
                        })}
                      </dl>
                    </>
                  );
                })() : (
                  <p className="rb-visual-unrated">
                    视觉友好度：{activeJudgeId !== "all" ? "该评委未提交视觉评分" : "该版本尚未录入视觉评分"}，可切至「视觉明细」查看 10 项视觉基准。
                  </p>
                )}
              </section>
            </div>

            {allReviews.length > 0 && (
              <section className="rb-judges-section" aria-label="评委评审">
                <div className="rb-section-head">
                  <h2 className="rb-track-title">评委评审</h2>
                  {allReviews.length > 1 && (
                    <div className="rb-judge-filter" role="group" aria-label="切换评委视角">
                      <button
                        type="button"
                        className="rb-filter-chip"
                        aria-pressed={activeJudgeId === "all"}
                        onClick={() => handleSelectJudge("all")}
                      >
                        全部 ({allReviews.length})
                      </button>
                      {allReviews.map(review => (
                        <button
                          key={review.reviewId}
                          type="button"
                          className="rb-filter-chip"
                          aria-pressed={activeJudgeId === review.reviewId}
                          onClick={() => handleSelectJudge(review.reviewId)}
                          title={`${review.judgeName} (${review.judgeModel})`}
                        >
                          {review.judgeName}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rb-judge-comments">
                  {visibleReviews.map(review => {
                    const cPair = normalizePairwise(review.contentReview?.pairwiseVsPrev);
                    const vPair = normalizePairwise(review.visualReview?.pairwiseVsPrev);
                    const cSummaryNote = cPair?.summary?.trim();
                    const vSummaryNote = vPair?.summary?.trim();
                    const commentText = review.overallComment?.trim() ?? "";
                    const isDupOfComment = (note: string | undefined) => {
                      if (!note) return true;
                      if (note === commentText) return true;
                      return commentText.length >= 20 && note.startsWith(commentText.slice(0, 20));
                    };
                    const showCPairNote = !isDupOfComment(cSummaryNote);
                    const showVPairNote = Boolean(vSummaryNote && !isDupOfComment(vSummaryNote) && vSummaryNote !== cSummaryNote);
                    return (
                      <article key={review.reviewId} className="rb-judge-row">
                        <div className="rb-judge-row-head">
                          <button
                            type="button"
                            className="rb-judge-name"
                            title={review.judgeModel}
                            onClick={() => handleSelectJudge(activeJudgeId === review.reviewId && allReviews.length > 1 ? "all" : review.reviewId)}
                          >
                            {review.judgeName}
                          </button>
                          <div className="rb-judge-scores">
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
                              <span className="ra-badge" data-status={pairwiseStatus(cPair.outcome)}>
                                A/B {cPair.outcome}
                              </span>
                            )}
                            {vPair && (
                              <span className="ra-badge" data-status={pairwiseStatus(vPair.outcome)}>
                                视觉 A/B {vPair.outcome}
                              </span>
                            )}
                          </div>
                          <span className="rb-judge-time tabular-nums">{fmtShortDateTime(review.evaluatedAt)}</span>
                        </div>
                        {commentText && <p className="rb-judge-comment-text">{commentText}</p>}
                        {showCPairNote && <p className="rb-judge-pair-note">盲评对比：{cSummaryNote}</p>}
                        {showVPairNote && <p className="rb-judge-pair-note">视觉盲评：{vSummaryNote}</p>}
                      </article>
                    );
                  })}
                </div>
              </section>
            )}

            <div className="rb-deep-dive">
              <div className="ra-tabbar rb-views">
                <div className="ra-segmented" role="group" aria-label="评测视图">
                  <button type="button" aria-pressed={effectiveTab === "subitems"} onClick={() => setTab("subitems")}>
                    内容明细{contentSummary && contentSummary.count > 1 ? ` · ${contentSummary.count}评` : ""}
                  </button>
                  <button type="button" aria-pressed={effectiveTab === "visual"} onClick={() => setTab("visual")}>
                    视觉明细{visualSummary ? ` · ${formatScore(visualSummary.meanScore)}` : ""}
                  </button>
                  <button type="button" aria-pressed={effectiveTab === "feedback"} onClick={() => setTab("feedback")}>
                    负反馈{mergedFeedback.length ? ` (${mergedFeedback.length})` : ""}
                  </button>
                  {versions.length > 1 && (
                    <button type="button" aria-pressed={effectiveTab === "history"} onClick={() => setTab("history")}>
                      历史 ({versions.length})
                    </button>
                  )}
                  {hasArticleRaw && (
                    <button type="button" aria-pressed={effectiveTab === "article"} onClick={() => setTab("article")}>
                      快照原文
                    </button>
                  )}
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
                          {splitShots ? "切回单版截图" : `与 ${versionLabel(compareVersion)} 截图对照`}
                        </button>
                      )}
                    </div>

                    {splitShots && compareVersion && compareScreenshots.length > 0 ? (
                      <div className="rb-shot-compare-list">
                        {pairedScreenshots.map(pair => (
                          <div key={pair.key} className="rb-shot-compare-row">
                            <div className="rb-shot-compare-cell">
                              {pair.prev ? (
                                renderScreenshotFigure(pair.prev, versionLabel(compareVersion), `对照 ${versionLabel(compareVersion)}`)
                              ) : (
                                <div className="rb-shot-empty">{versionLabel(compareVersion)} 无对应截图</div>
                              )}
                            </div>
                            <div className="rb-shot-compare-cell">
                              {pair.current ? (
                                renderScreenshotFigure(pair.current, versionLabel(activeVersion), `当前 ${versionLabel(activeVersion)}`)
                              ) : (
                                <div className="rb-shot-empty">{versionLabel(activeVersion)} 无对应截图</div>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="rb-shot-grid">
                        {activeScreenshots.map(shot => renderScreenshotFigure(shot, versionLabel(activeVersion)))}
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
                    {visualRubric && (
                      <RubricTables
                        rubricDef={visualRubric}
                        rubricVersion={visualRubricVersion}
                        vetoTitle="视觉评分红线"
                        itemsTitle="视觉友好度评分项目"
                        ariaPrefix="视觉"
                      />
                    )}
                  </div>
                )}
              </div>
            )}

            {effectiveTab === "history" && (
              <div className="min-w-0" role="region" aria-label="版本历史">
                <Table className="w-full table-fixed [&_td]:whitespace-normal [&_td]:align-top">
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-[4.75rem]">版本</TableHead>
                      <TableHead>变更目标</TableHead>
                      <TableHead className="w-[8.5rem] text-right">双轨评分</TableHead>
                      <TableHead className="w-[6.75rem] text-right">时间</TableHead>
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
                            <div className="flex flex-col items-start gap-0.5">
                              <button type="button" className="rb-history-select ra-mono" aria-pressed={v.versionId === activeVersion.versionId}>
                                {versionLabel(v)}
                              </button>
                              <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground tabular-nums">
                                {v.runStatus === "failed" && <span className="ra-badge" data-status="failed">未发布</span>}
                                <span>{v.isBaseline ? "基线 · " : ""}{vReviews.length} 评</span>
                              </div>
                            </div>
                          </TableCell>
                          <TableCell>
                            <p className="rb-history-goal" title={v.goal}>{v.goal}</p>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            <div className="rb-history-scores">
                              <div className="rb-history-score-line">
                                <span className="text-muted-foreground">内</span>
                                {vc ? (
                                  <>
                                    <strong>{formatScore(vc.meanScore)}</strong>
                                    <span className="ra-badge" data-status={gradeStatus(vc.grade, vc.anyVetoTriggered)}>{vc.anyVetoTriggered ? "红线" : vc.grade}</span>
                                    {contentD.text !== "—" && <span className={`rb-delta ${contentD.cls}`}>{contentD.text}</span>}
                                  </>
                                ) : <span className="text-muted-foreground">—</span>}
                              </div>
                              <div className="rb-history-score-line">
                                <span className="text-muted-foreground">视</span>
                                {vv ? (
                                  <>
                                    <strong>{formatScore(vv.meanScore)}</strong>
                                    <span className="ra-badge" data-status={gradeStatus(vv.grade, vv.anyVetoTriggered)}>{vv.anyVetoTriggered ? "红线" : vv.grade}</span>
                                    {visualD.text !== "—" && <span className={`rb-delta ${visualD.cls}`}>{visualD.text}</span>}
                                  </>
                                ) : <span className="text-muted-foreground">—</span>}
                              </div>
                            </div>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            <div className="rb-history-time">
                              <span>{fmtShortDateTime(v.createdAt)}</span>
                              {v.gitCommit && <code className="ra-mono text-[11px] text-muted-foreground">{v.gitCommit}</code>}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}

            {effectiveTab === "article" && hasArticleRaw && (
              <div>
                {compareVersion && (
                  <div className="rb-article-toolbar">
                    <button
                      type="button"
                      className="fm-button"
                      aria-pressed={splitArticle}
                      onClick={() => setSplitArticle(s => !s)}
                    >
                      {splitArticle ? "切回单栏阅读" : `与 ${versionLabel(compareVersion)} 并排对照`}
                    </button>
                  </div>
                )}
                <div className={`rb-article-grid${splitArticle && compareVersion ? " split" : ""}`}>
                  {splitArticle && compareVersion && (
                    <div className="rb-article-pane">
                      <div className="rb-article-pane-head">
                        <span>对照 {versionLabel(compareVersion)}{compareVersion.isBaseline ? " · 基线" : ""}</span>
                        <span className="tabular-nums">
                          {compareContentSummary ? `内容 ${formatScore(compareContentSummary.meanScore)}` : ""}
                          {compareVisualSummary ? ` · 视觉 ${formatScore(compareVisualSummary.meanScore)}` : ""}
                        </span>
                      </div>
                      <ArticleView version={compareVersion} />
                    </div>
                  )}
                  <div className="rb-article-pane">
                    <div className="rb-article-pane-head">
                      <span>快照 {versionLabel(activeVersion)}{activeVersion.isBaseline ? " · 基线" : ""}</span>
                      <span className="tabular-nums">
                        {activeVersion.rawArticle.format}
                        {contentSummary ? ` · 内容 ${formatScore(contentSummary.meanScore)}` : ""}
                        {visualSummary ? ` · 视觉 ${formatScore(visualSummary.meanScore)}` : ""}
                      </span>
                    </div>
                    <ArticleView version={activeVersion} />
                  </div>
                </div>
              </div>
            )}

            {effectiveTab === "feedback" && (
              <div>
                <div className="rb-feedback-toolbar">
                  <div className="rb-judge-filter" role="group" aria-label="筛选负反馈轨道">
                    <button type="button" className="rb-filter-chip" aria-pressed={feedbackFilter === "all"} onClick={() => setFeedbackFilter("all")}>
                      全部 ({mergedFeedback.length})
                    </button>
                    <button type="button" className="rb-filter-chip" aria-pressed={feedbackFilter === "content"} onClick={() => setFeedbackFilter("content")}>
                      内容 ({contentFeedback.length})
                    </button>
                    <button type="button" className="rb-filter-chip" aria-pressed={feedbackFilter === "visual"} onClick={() => setFeedbackFilter("visual")}>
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
                          <span className="rb-feedback-priority ra-mono" data-level={fb.priority <= 1 ? "p1" : fb.priority === 2 ? "p2" : "other"}>
                            P{fb.priority}
                          </span>
                          <span className="rb-feedback-track">{fb.track === "visual" ? "视觉" : "内容"}</span>
                          <span className="rb-feedback-rc ra-mono">{fb.rootCause}</span>
                          {(fb.targetSubItems ?? []).length > 0 && (
                            <span className="rb-feedback-targets ra-mono">{(fb.targetSubItems ?? []).join(" · ")}</span>
                          )}
                          <span className="rb-feedback-judge" title={fb.judgeModel}>{fb.judgeName}</span>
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
            </div>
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
                alt={screenshotAlt(lightboxShot.shot, lightboxShot.versionLabel)}
              />
            </div>
            {lightboxShot.shot.caption && <p className="rb-lightbox-caption">{lightboxShot.shot.caption}</p>}
          </>
        )}
      </dialog>
    </div>
  );
}

type SingleSubItemData = ContentReview["subItems"][number] & { viewport?: string | null };

function SingleTrackSubItemsTable<T extends ContentReview | VisualReview>({
  rubric,
  entry,
  track,
  compareVersion,
  compareAllReviews,
  compareSummary,
}: {
  rubric: RubricDef;
  entry: { review: BenchmarkJudgeReview; data: T };
  track: "content" | "visual";
  compareVersion: BenchmarkVersion | null;
  compareAllReviews: readonly BenchmarkJudgeReview[];
  compareSummary: TrackSummary<T> | null;
}) {
  const [onlyDeducted, setOnlyDeducted] = useState(false);

  const curMap = useMemo(
    () => new Map((entry.data.subItems as ReadonlyArray<SingleSubItemData>).map(i => [i.id, i])),
    [entry.data.subItems],
  );

  const deductedCount = useMemo(
    () => rubric.subItems.filter(sub => {
      const cur = curMap.get(sub.id);
      return Boolean(cur && cur.score < sub.max);
    }).length,
    [rubric.subItems, curMap],
  );

  const prevConsensusMap = useMemo(() => {
    if (!compareVersion || !compareSummary) return null;
    const matchedJudge = findMatchingJudgeData<T>(compareAllReviews, entry.review.judgeModel, track);
    if (matchedJudge) {
      return new Map(matchedJudge.subItems.map(i => [i.id, i.score]));
    }
    const map = new Map<string, number>();
    for (const sub of rubric.subItems) {
      const c = computeSubItemConsensus(compareSummary.entries, sub.id, track);
      if (c) map.set(sub.id, c.mean);
    }
    return map;
  }, [compareVersion, compareSummary, compareAllReviews, entry.review.judgeModel, rubric.subItems, track]);

  const showDeductedOnly = onlyDeducted && deductedCount > 0;
  const visibleDimensions = rubric.dimensions
    .map(dim => {
      const dimSubs = rubric.subItems.filter(s => s.dimension === dim.id);
      const shownSubs = showDeductedOnly
        ? dimSubs.filter(s => {
            const cur = curMap.get(s.id);
            return Boolean(cur && cur.score < s.max);
          })
        : dimSubs;
      return { dim, dimSubs, shownSubs };
    })
    .filter(group => group.shownSubs.length > 0);

  return (
    <div className="rb-table-wrap" role="region" aria-label={track === "visual" ? "视觉分项评分" : "内容分项评分"}>
      {deductedCount > 0 && (
        <div className="rb-table-filter">
          <div className="rb-judge-filter" role="group" aria-label="筛选评分项">
            <button type="button" className="rb-filter-chip" aria-pressed={!showDeductedOnly} onClick={() => setOnlyDeducted(false)}>
              全部 ({rubric.subItems.length})
            </button>
            <button type="button" className="rb-filter-chip" aria-pressed={showDeductedOnly} onClick={() => setOnlyDeducted(true)}>
              仅看扣分项 ({deductedCount})
            </button>
          </div>
        </div>
      )}
      <Table className="w-full table-fixed [&_td]:whitespace-normal [&_td]:align-top">
        <TableHeader>
          <TableRow>
            <TableHead className="w-[34%]">评分项</TableHead>
            <TableHead className="w-[5.75rem] text-right">得分</TableHead>
            <TableHead>依据与扣分说明</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {visibleDimensions.map(({ dim, shownSubs }) => {
            const dimScore = computeSingleDimensionScore(rubric, dim.id, entry.data);
            return (
              <Fragment key={dim.id}>
                <TableRow className="bg-muted/35 font-semibold">
                  <TableCell colSpan={2} className="text-xs">
                    {dim.id} · {dim.name}
                  </TableCell>
                  <TableCell className="text-right text-xs tabular-nums text-muted-foreground">
                    {formatScore(dimScore)} / {dim.max}
                  </TableCell>
                </TableRow>
                {shownSubs.map(sub => {
                  const cur = curMap.get(sub.id);
                  const prevScore = prevConsensusMap?.get(sub.id);
                  const delta = cur && prevScore != null ? cur.score - prevScore : cur?.delta ?? null;
                  const d = formatDelta(delta);
                  const deducted = Boolean(cur && cur.score < sub.max);
                  return (
                    <TableRow key={sub.id} className={deducted ? "rb-row-deducted" : undefined}>
                      <TableCell>
                        <div className="rb-subitem-cell">
                          <div className="rb-subitem-name">
                            <span className="rb-subitem-id ra-mono">{sub.id}</span>
                            <span>{sub.name}</span>
                          </div>
                          {cur?.viewport && <span className="rb-subitem-vp ra-mono">{cur.viewport}</span>}
                        </div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        <div className="rb-subitem-score">
                          <span className={deducted ? "font-semibold text-foreground" : "text-muted-foreground"}>
                            {cur ? `${cur.score} / ${sub.max}` : `— / ${sub.max}`}
                          </span>
                          {d.text !== "—" && <span className={`rb-delta ${d.cls}`}>{d.text}</span>}
                        </div>
                      </TableCell>
                      <TableCell className="rb-evidence">
                        {cur?.rootCause && <span className="rb-inline-rc ra-mono">{cur.rootCause}</span>}
                        <span>{cur?.evidence || "—"}</span>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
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
  return (
    <SingleTrackSubItemsTable
      rubric={rubric}
      entry={entry}
      track="content"
      compareVersion={compareVersion}
      compareAllReviews={compareAllReviews}
      compareSummary={compareSummary}
    />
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
  return (
    <SingleTrackSubItemsTable
      rubric={rubric}
      entry={entry}
      track="visual"
      compareVersion={compareVersion}
      compareAllReviews={compareAllReviews}
      compareSummary={compareSummary}
    />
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
  const totalCols = 3 + entries.length;
  return (
    <div className="min-w-0 overflow-x-auto" role="region" aria-label={ariaLabel} tabIndex={0}>
      <Table className="w-full min-w-[32rem] [&_td]:whitespace-normal [&_td]:align-top">
        <TableHeader>
          <TableRow>
            <TableHead className="w-[28%]">评分项</TableHead>
            <TableHead className="w-[5.25rem] text-right">均分</TableHead>
            {entries.map(e => (
              <TableHead key={e.review.reviewId} className="w-[4.5rem] text-right" title={e.review.judgeModel}>
                {e.review.judgeName.split(" ")[0]}
              </TableHead>
            ))}
            <TableHead>各评委依据</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rubric.dimensions.map(dim => (
            <Fragment key={dim.id}>
              <TableRow className="bg-muted/35 font-semibold">
                <TableCell colSpan={totalCols} className="text-xs">{dim.id} · {dim.name}（满分 {dim.max}）</TableCell>
              </TableRow>
              {rubric.subItems.filter(s => s.dimension === dim.id).map(sub => {
                const consensus = computeSubItemConsensus(entries, sub.id, track);
                const byJudge = new Map(consensus?.perJudge.map(p => [p.reviewId, p]) ?? []);
                return (
                  <TableRow key={sub.id}>
                    <TableCell>
                      <div className="rb-subitem-name">
                        <span className="rb-subitem-id ra-mono">{sub.id}</span>
                        <span>{sub.name}</span>
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      <div className="rb-subitem-score">
                        <span className="font-semibold">
                          {consensus ? `${formatScore(consensus.mean)} / ${sub.max}` : `— / ${sub.max}`}
                        </span>
                        {consensus && consensus.spread > 0 && (
                          <span className={consensus.isDisagreement ? "text-[11px] font-medium text-[var(--caution)]" : "text-[11px] text-muted-foreground"}>
                            Δ{formatScore(consensus.spread)}
                          </span>
                        )}
                      </div>
                    </TableCell>
                    {entries.map(e => {
                      const p = byJudge.get(e.review.reviewId);
                      return (
                        <TableCell key={e.review.reviewId} className="text-right tabular-nums">
                          {p ? (
                            <div className="inline-flex flex-col items-end gap-0.5">
                              <span>{p.score}</span>
                              {p.rootCause && <span className="rb-inline-rc ra-mono">{p.rootCause}</span>}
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
