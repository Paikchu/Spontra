export type VetoRule = { id: string; name: string; description: string };
export type DimensionDef = { id: string; name: string; max: number };
export type SubItemDef = { id: string; dimension: string; name: string; max: number };
export type RubricDef = {
  vetoRules: VetoRule[];
  dimensions: DimensionDef[];
  subItems: SubItemDef[];
};

export type VetoCheck = { pass: boolean; note?: string };
export type SubItemScore = {
  id: string;
  name?: string;
  score: number;
  max?: number;
  delta?: number | null;
  rootCause?: string | null;
  evidence?: string;
};
export type VisualSubItemScore = SubItemScore & {
  viewport?: string | null;
};
export type NegativeFeedbackItem = {
  priority: number;
  rootCause: string;
  targetSubItems?: string[];
  suggestion: string;
  targetFiles?: string[];
};
export type PairwiseOutcome = {
  outcome: "WIN" | "TIE" | "LOSS" | string;
  summary?: string;
};
export type VisualScreenshot = {
  id: string;
  label: string;
  viewport: string;
  theme?: "light" | "dark" | string;
  surface?: "web" | "ios" | string;
  src: string;
  caption?: string;
};
export type BenchmarkRunStatus = "published" | "failed";
export type BenchmarkRunTelemetry = {
  turns: number;
  maxTurns: number;
  toolCalls?: number;
  toolErrors?: number;
  compactions?: number;
  durationMs?: number;
  inputTokens?: number;
  cachedTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  cacheHitRatePct?: number;
};

export type ContentReview = {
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
};

export type VisualReview = {
  judgeModel?: string;
  evaluatedAt?: string;
  viewports?: string[];
  veto: {
    triggered: boolean;
    vv1?: VetoCheck;
    vv2?: VetoCheck;
    vv3?: VetoCheck;
    [key: string]: boolean | VetoCheck | undefined;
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

export type BenchmarkJudgeReview = {
  reviewId: string;
  judgeName: string;
  judgeModel: string;
  judgeRole?: string;
  evaluatedAt: string;
  overallComment?: string;
  contentReview?: ContentReview | null;
  visualReview?: VisualReview | null;
};

export type BenchmarkVersion = {
  versionId: string;
  versionNumber: number;
  isBaseline?: boolean;
  createdAt: string;
  goal: string;
  gitCommit?: string;
  generatorModel?: string;
  artifactVersion?: number;
  artifactHash?: string;
  evalRound?: number;
  runStatus?: BenchmarkRunStatus;
  runId?: string;
  failureStage?: string;
  failureReason?: string;
  telemetry?: BenchmarkRunTelemetry;
  rawArticle: { format: "markdown" | "html" | "text"; content: string };
  screenshots?: VisualScreenshot[];
  reviews?: BenchmarkJudgeReview[];
  // Legacy v2 fields kept optional for backward compatibility.
  judgeModel?: string;
  veto?: ContentReview["veto"];
  totalScore?: number;
  grade?: ContentReview["grade"];
  deltaFromPrev?: number | null;
  dimensions?: Record<string, { score: number; max: number }>;
  subItems?: SubItemScore[];
  negativeFeedback?: NegativeFeedbackItem[];
  pairwiseVsPrev?: PairwiseOutcome | string | null;
  visualReview?: VisualReview | null;
};

export type BenchmarkEntry = {
  benchmarkKey: string;
  ticker: string;
  form: string;
  periodEnd: string;
  title?: string;
  accessionNumber?: string;
  topicId?: string;
  versions: BenchmarkVersion[];
};

export type BenchmarkDataset = {
  schemaVersion: string;
  rubricVersion: string;
  rubric: RubricDef;
  visualRubricVersion?: string;
  visualRubric?: RubricDef;
  benchmarks: BenchmarkEntry[];
};

export type TrackReviewEntry<T extends ContentReview | VisualReview> = {
  review: BenchmarkJudgeReview;
  data: T;
};

export type TrackSummary<T extends ContentReview | VisualReview> = {
  count: number;
  meanScore: number;
  minScore: number;
  maxScore: number;
  spread: number;
  anyVetoTriggered: boolean;
  vetoCount: number;
  grade: "S" | "A" | "B" | "C";
  entries: TrackReviewEntry<T>[];
};

export type DimensionConsensus = {
  mean: number;
  min: number;
  max: number;
  spread: number;
  perJudge: Array<{ reviewId: string; judgeName: string; score: number }>;
};

export type SubItemConsensus = {
  mean: number;
  min: number;
  max: number;
  spread: number;
  isDisagreement: boolean;
  perJudge: Array<{
    reviewId: string;
    judgeName: string;
    judgeModel: string;
    score: number;
    delta: number | null;
    rootCause: string | null;
    evidence: string;
    viewport?: string | null;
  }>;
};

let cachedDataset: BenchmarkDataset | null = null;
let datasetPromise: Promise<BenchmarkDataset> | null = null;

export function getLoadedBenchmarkDataset(): BenchmarkDataset | null {
  return cachedDataset;
}

export function loadBenchmarkDataset(): Promise<BenchmarkDataset> {
  if (cachedDataset) return Promise.resolve(cachedDataset);
  if (!datasetPromise) {
    datasetPromise = import("@/benchmarks/filing-analysis-benchmark.json").then(mod => {
      cachedDataset = (mod.default ?? mod) as unknown as BenchmarkDataset;
      return cachedDataset;
    });
  }
  return datasetPromise;
}

const EARNINGS_COMPATIBLE_FORMS = new Set(["10-Q", "10-K", "20-F", "40-F", "8-K", "6-K", "EARNINGS"]);

function baseForm(form: string | null | undefined): string {
  return (form ?? "").trim().toUpperCase().replace(/\/A$/i, "");
}

export function scoreGrade(score: number, vetoTriggered: boolean): "S" | "A" | "B" | "C" {
  if (vetoTriggered || score < 70) return "C";
  if (score >= 90) return "S";
  if (score >= 80) return "A";
  return "B";
}

export function benchmarkTrackResult(rawScore: number, vetoTriggered: boolean) {
  const totalScore = vetoTriggered ? Math.min(rawScore, 59) : rawScore;
  return { totalScore, grade: scoreGrade(totalScore, vetoTriggered) };
}

export function hasArticleAttachment(version: BenchmarkVersion): version is BenchmarkVersion & {
  artifactVersion: number; artifactHash: string; evalRound: number;
} {
  return Number.isInteger(version.artifactVersion) && (version.artifactVersion ?? 0) > 0
    && typeof version.artifactHash === "string" && /^[a-f0-9]{64}$/.test(version.artifactHash)
    && Number.isInteger(version.evalRound) && (version.evalRound ?? 0) > 0;
}

export function formatScore(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function screenshotMatchKey(shot: VisualScreenshot): string {
  return shot.id || `${shot.viewport}::${shot.theme ?? ""}::${shot.surface ?? ""}`;
}

export function getVersionReviews(version: BenchmarkVersion): BenchmarkJudgeReview[] {
  if (Array.isArray(version.reviews) && version.reviews.length > 0) {
    return version.reviews.map(review => {
      if (review.visualReview && (!review.visualReview.screenshots || review.visualReview.screenshots.length === 0) && version.screenshots?.length) {
        return {
          ...review,
          visualReview: { ...review.visualReview, screenshots: version.screenshots },
        };
      }
      return review;
    });
  }
  const synthesized: BenchmarkJudgeReview[] = [];
  const hasLegacyContent = version.totalScore != null && version.veto != null && Array.isArray(version.subItems);
  const contentReview: ContentReview | null = hasLegacyContent
    ? {
        veto: version.veto!,
        totalScore: version.totalScore!,
        grade: version.grade ?? scoreGrade(version.totalScore!, version.veto!.triggered),
        deltaFromPrev: version.deltaFromPrev,
        dimensions: version.dimensions,
        subItems: version.subItems!,
        negativeFeedback: version.negativeFeedback,
        pairwiseVsPrev: version.pairwiseVsPrev,
      }
    : null;
  const legacyVisual = version.visualReview ?? null;
  const contentModel = version.judgeModel || "content-judge";
  const visualModel = legacyVisual?.judgeModel || contentModel;

  if (contentReview && legacyVisual && visualModel === contentModel) {
    synthesized.push({
      reviewId: `${version.versionId}:legacy-dual`,
      judgeName: contentModel,
      judgeModel: contentModel,
      evaluatedAt: legacyVisual.evaluatedAt ?? version.createdAt,
      contentReview,
      visualReview: legacyVisual,
    });
  } else {
    if (contentReview) {
      synthesized.push({
        reviewId: `${version.versionId}:legacy-content`,
        judgeName: contentModel,
        judgeModel: contentModel,
        evaluatedAt: version.createdAt,
        contentReview,
        visualReview: null,
      });
    }
    if (legacyVisual) {
      synthesized.push({
        reviewId: `${version.versionId}:legacy-visual`,
        judgeName: visualModel,
        judgeModel: visualModel,
        evaluatedAt: legacyVisual.evaluatedAt ?? version.createdAt,
        contentReview: null,
        visualReview: legacyVisual,
      });
    }
  }
  return synthesized;
}

export function getVersionScreenshots(
  version: BenchmarkVersion,
  selectedReviews?: readonly BenchmarkJudgeReview[],
): VisualScreenshot[] {
  const byKey = new Map<string, VisualScreenshot>();
  const add = (shot: VisualScreenshot) => {
    const key = screenshotMatchKey(shot);
    if (!byKey.has(key)) byKey.set(key, shot);
  };
  for (const shot of version.screenshots ?? []) add(shot);
  const pool = selectedReviews && selectedReviews.length > 0 ? selectedReviews : getVersionReviews(version);
  for (const review of pool) {
    for (const shot of review.visualReview?.screenshots ?? []) add(shot);
  }
  return [...byKey.values()];
}

export function summarizeTrack(
  reviews: readonly BenchmarkJudgeReview[],
  track: "content",
): TrackSummary<ContentReview> | null;
export function summarizeTrack(
  reviews: readonly BenchmarkJudgeReview[],
  track: "visual",
): TrackSummary<VisualReview> | null;
export function summarizeTrack(
  reviews: readonly BenchmarkJudgeReview[],
  track: "content" | "visual",
): TrackSummary<ContentReview> | TrackSummary<VisualReview> | null {
  if (track === "content") {
    const entries: TrackReviewEntry<ContentReview>[] = [];
    for (const review of reviews) {
      if (review.contentReview) entries.push({ review, data: review.contentReview });
    }
    if (!entries.length) return null;
    const scores = entries.map(e => e.data.totalScore);
    const minScore = Math.min(...scores);
    const maxScore = Math.max(...scores);
    const meanScore = scores.reduce((sum, s) => sum + s, 0) / scores.length;
    const vetoCount = entries.filter(e => e.data.veto.triggered).length;
    const anyVetoTriggered = vetoCount > 0;
    const grade = entries.length === 1
      ? (entries[0]!.data.grade as "S" | "A" | "B" | "C")
      : scoreGrade(meanScore, anyVetoTriggered);
    return { count: entries.length, meanScore, minScore, maxScore, spread: maxScore - minScore, anyVetoTriggered, vetoCount, grade, entries };
  }
  const entries: TrackReviewEntry<VisualReview>[] = [];
  for (const review of reviews) {
    if (review.visualReview) entries.push({ review, data: review.visualReview });
  }
  if (!entries.length) return null;
  const scores = entries.map(e => e.data.totalScore);
  const minScore = Math.min(...scores);
  const maxScore = Math.max(...scores);
  const meanScore = scores.reduce((sum, s) => sum + s, 0) / scores.length;
  const vetoCount = entries.filter(e => e.data.veto.triggered).length;
  const anyVetoTriggered = vetoCount > 0;
  const grade = entries.length === 1
    ? (entries[0]!.data.grade as "S" | "A" | "B" | "C")
    : scoreGrade(meanScore, anyVetoTriggered);
  return { count: entries.length, meanScore, minScore, maxScore, spread: maxScore - minScore, anyVetoTriggered, vetoCount, grade, entries };
}

export function computeSingleDimensionScore(
  rubricDef: RubricDef,
  dimId: string,
  review: ContentReview | VisualReview,
): number {
  if (review.dimensions?.[dimId]) return review.dimensions[dimId]!.score;
  const targetIds = new Set(rubricDef.subItems.filter(s => s.dimension === dimId).map(s => s.id));
  return review.subItems.filter(s => targetIds.has(s.id)).reduce((sum, s) => sum + s.score, 0);
}

export function computeDimensionConsensus(
  rubricDef: RubricDef,
  entries: ReadonlyArray<TrackReviewEntry<ContentReview> | TrackReviewEntry<VisualReview>>,
  dimId: string,
): DimensionConsensus | null {
  if (!entries.length) return null;
  const perJudge = entries.map(entry => ({
    reviewId: entry.review.reviewId,
    judgeName: entry.review.judgeName,
    score: computeSingleDimensionScore(rubricDef, dimId, entry.data),
  }));
  const scores = perJudge.map(p => p.score);
  const min = Math.min(...scores);
  const max = Math.max(...scores);
  const mean = scores.reduce((sum, s) => sum + s, 0) / scores.length;
  return { mean, min, max, spread: max - min, perJudge };
}

export function computeSubItemConsensus(
  entries: ReadonlyArray<TrackReviewEntry<ContentReview> | TrackReviewEntry<VisualReview>>,
  subItemId: string,
  track: "content" | "visual",
): SubItemConsensus | null {
  const perJudge: SubItemConsensus["perJudge"] = [];
  for (const entry of entries) {
    const item = entry.data.subItems.find(s => s.id === subItemId);
    if (!item) continue;
    const viewport = "viewport" in item && typeof item.viewport === "string" ? item.viewport : null;
    perJudge.push({
      reviewId: entry.review.reviewId,
      judgeName: entry.review.judgeName,
      judgeModel: entry.review.judgeModel,
      score: item.score,
      delta: item.delta ?? null,
      rootCause: item.rootCause ?? null,
      evidence: item.evidence ?? "",
      ...(viewport !== null ? { viewport } : {}),
    });
  }
  if (!perJudge.length) return null;
  const scores = perJudge.map(p => p.score);
  const min = Math.min(...scores);
  const max = Math.max(...scores);
  const spread = max - min;
  const mean = scores.reduce((sum, s) => sum + s, 0) / scores.length;
  const isDisagreement = perJudge.length >= 2 && (track === "content" ? spread >= 2 : spread >= 3);
  return { mean, min, max, spread, isDisagreement, perJudge };
}

export function findBenchmarksForTicker(ticker: string, dataset: BenchmarkDataset | null = cachedDataset): BenchmarkEntry[] {
  const norm = ticker.trim().toUpperCase();
  if (!norm || !dataset) return [];
  return dataset.benchmarks.filter(b => b.ticker.trim().toUpperCase() === norm);
}

export function findBenchmarkForFiling(target: {
  ticker: string;
  accessionNumber?: string | null;
  topicId?: string | null;
  form?: string | null;
  periodEnd?: string | null;
  reportDate?: string | null;
  isEarningsReport?: boolean;
  bundleSources?: ReadonlyArray<{ form?: string | null; accessionNumber?: string | null }>;
}, dataset: BenchmarkDataset | null = cachedDataset): BenchmarkEntry | null {
  const candidates = findBenchmarksForTicker(target.ticker, dataset);
  if (!candidates.length) return null;

  const targetAccessions = new Set(
    [target.accessionNumber, ...(target.bundleSources ?? []).map(s => s.accessionNumber)]
      .filter((x): x is string => Boolean(x)),
  );
  for (const entry of candidates) {
    if (entry.accessionNumber && targetAccessions.has(entry.accessionNumber)) return entry;
  }

  if (target.topicId) {
    for (const entry of candidates) {
      if (entry.topicId && entry.topicId === target.topicId) return entry;
    }
  }

  const targetPeriod = (target.periodEnd || target.reportDate || "").slice(0, 10);
  if (!targetPeriod) return null;

  const targetBaseForm = baseForm(target.form);
  const sourceBaseForms = new Set((target.bundleSources ?? []).map(s => baseForm(s.form)).filter(Boolean));
  for (const entry of candidates) {
    if (entry.periodEnd !== targetPeriod) continue;
    const entryBaseForm = baseForm(entry.form);
    if (entryBaseForm === targetBaseForm || sourceBaseForms.has(entryBaseForm)) return entry;
    if (target.isEarningsReport && EARNINGS_COMPATIBLE_FORMS.has(entryBaseForm)) return entry;
  }
  return null;
}

export type ArticleEditionRef = {
  version?: number | null;
  hash?: string | null;
  sourceHash?: string | null;
  publishedAt?: string | null;
};

const SHANGHAI_DATE_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function shanghaiDayKey(ms: number): string {
  return SHANGHAI_DATE_FMT.format(new Date(ms));
}

function sameArticleRef(a: ArticleEditionRef, b: ArticleEditionRef): boolean {
  if (a.hash && b.hash) return a.hash === b.hash;
  if (a.sourceHash && b.sourceHash) return a.sourceHash === b.sourceHash;
  return a.version === b.version && a.publishedAt === b.publishedAt;
}

export function compareBenchmarkVersions(a: BenchmarkVersion, b: BenchmarkVersion): number {
  return (
    a.versionNumber - b.versionNumber
    || (a.evalRound ?? 0) - (b.evalRound ?? 0)
    || a.createdAt.localeCompare(b.createdAt)
  );
}

/**
 * Formats a benchmark version mounted to its target article edition (`v{artifactVersion}.{evalRound}`),
 * falling back to `v{versionNumber}` for legacy unmounted archive snapshots.
 */
export function formatBenchmarkVersionLabel(
  version: BenchmarkVersion,
  siblings?: readonly BenchmarkVersion[],
  articleVersionFallback?: number | null,
): string {
  if (version.runStatus === "failed") {
    return `失败 #${version.versionNumber + 1}`;
  }
  const mountedArticleVersion = version.artifactVersion ?? articleVersionFallback ?? null;
  if (mountedArticleVersion == null) {
    return `v${version.versionNumber}`;
  }
  const explicitRound = version.evalRound != null && Number.isInteger(version.evalRound) && version.evalRound > 0
    ? version.evalRound
    : null;
  if (explicitRound != null) {
    return `v${mountedArticleVersion}.${explicitRound}`;
  }

  const normalizedHash = version.artifactHash?.trim() || null;
  const pool = siblings && siblings.length > 0
    ? [...siblings]
      .filter(candidate => {
        if (normalizedHash) return (candidate.artifactHash?.trim() || null) === normalizedHash;
        if (version.artifactVersion != null) return candidate.artifactVersion === version.artifactVersion;
        return candidate.artifactVersion == null || candidate.artifactVersion === mountedArticleVersion;
      })
      .sort(compareBenchmarkVersions)
    : [];

  const idx = pool.findIndex(candidate => candidate.versionId === version.versionId);
  const round = idx >= 0 ? idx + 1 : 1;
  return `v${mountedArticleVersion}.${round}`;
}

/**
 * Strictly scopes benchmark versions to the currently selected generated article edition.
 * Matches by exact hash first, then artifactVersion (disambiguated by publishedAt if multiple
 * editions share the version number), and finally strict temporal fallback for unlinked records.
 */
export function filterBenchmarkVersionsForArticle(
  versions: readonly BenchmarkVersion[],
  article: ArticleEditionRef | null | undefined,
  allArticles: readonly ArticleEditionRef[] = [],
): BenchmarkVersion[] {
  const sorted = [...versions].sort(compareBenchmarkVersions);
  if (!article) return sorted;

  const editionPool = [...allArticles];
  if (!editionPool.some(item => sameArticleRef(item, article))) {
    editionPool.push(article);
  }
  const datedEditions = editionPool
    .map(item => ({ item, ms: item.publishedAt ? Date.parse(item.publishedAt) : Number.NaN }))
    .filter(entry => Number.isFinite(entry.ms))
    .sort((a, b) => a.ms - b.ms);

  const CLOCK_SKEW_MS = 5 * 60_000;
  const MAX_GAP_MS = 24 * 60 * 60 * 1000;

  return sorted.filter(v => {
    if (v.runStatus === "failed") {
      const latestEdition = datedEditions.at(-1);
      return !latestEdition || sameArticleRef(article, latestEdition.item);
    }
    const bmHash = v.artifactHash?.trim() || null;
    if (bmHash) {
      return bmHash === article.hash || Boolean(article.sourceHash && bmHash === article.sourceHash);
    }

    if (v.artifactVersion != null) {
      if (article.version !== v.artifactVersion) return false;
      const sameVerEditions = datedEditions.filter(e => e.item.version === v.artifactVersion);
      if (sameVerEditions.length <= 1) return true;
      const bmMs = Date.parse(v.createdAt);
      if (!Number.isFinite(bmMs)) return true;
      const preceding = sameVerEditions.filter(e => e.ms <= bmMs + CLOCK_SKEW_MS);
      const winner = preceding.at(-1) ?? sameVerEditions[0]!;
      return sameArticleRef(winner.item, article);
    }

    const articleMs = article.publishedAt ? Date.parse(article.publishedAt) : Number.NaN;
    const bmMs = Date.parse(v.createdAt);
    if (!Number.isFinite(articleMs) || !Number.isFinite(bmMs) || bmMs < articleMs - CLOCK_SKEW_MS) {
      return false;
    }

    const preceding = datedEditions.filter(e => e.ms <= bmMs + CLOCK_SKEW_MS);
    const owner = preceding.at(-1);
    if (!owner || !sameArticleRef(owner.item, article)) return false;

    const ownerIdx = datedEditions.indexOf(owner);
    const nextEdition = ownerIdx >= 0 && ownerIdx + 1 < datedEditions.length ? datedEditions[ownerIdx + 1]! : null;
    if (nextEdition && bmMs >= nextEdition.ms) return false;

    return shanghaiDayKey(bmMs) === shanghaiDayKey(articleMs) || bmMs - articleMs <= MAX_GAP_MS;
  });
}

export function partitionBenchmarkVersionsForArticle(
  versions: readonly BenchmarkVersion[],
  article: { version?: number | null; hash?: string | null; sourceHash?: string | null } | null | undefined,
): { matched: BenchmarkVersion[]; others: BenchmarkVersion[] } {
  const matched: BenchmarkVersion[] = [];
  const others: BenchmarkVersion[] = [];
  const sorted = [...versions].sort((a, b) => b.versionNumber - a.versionNumber);

  for (const v of sorted) {
    let isMatch = false;
    if (article) {
      const bmHash = v.artifactHash?.trim() || null;
      if (bmHash) {
        isMatch = bmHash === article.hash || Boolean(article.sourceHash && bmHash === article.sourceHash);
      } else if (v.artifactVersion != null && article.version != null) {
        isMatch = v.artifactVersion === article.version;
      }
    }
    if (isMatch) matched.push(v);
    else others.push(v);
  }

  return { matched, others };
}

export function latestBenchmarkSummary(entry: BenchmarkEntry) {
  const sorted = [...entry.versions].sort(compareBenchmarkVersions);
  const latest = sorted.at(-1) ?? null;
  if (!latest) return null;
  const reviews = getVersionReviews(latest);
  const content = summarizeTrack(reviews, "content");
  const visual = summarizeTrack(reviews, "visual");
  return {
    versionNumber: latest.versionNumber,
    versionId: latest.versionId,
    contentMean: content?.meanScore ?? null,
    contentCount: content?.count ?? 0,
    visualMean: visual?.meanScore ?? null,
    visualCount: visual?.count ?? 0,
    judgeCount: reviews.length,
  };
}
