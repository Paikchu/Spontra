import type { BrowserWorker } from "@cloudflare/puppeteer";
import { judgeConfigured, JudgeUnavailable, judge, type JudgeEnv } from "../publishing/artifact/openai.ts";
import { issueKey, type TrackedIssue } from "../publishing/artifact/document.ts";
import { probeRenderedArtifact, qaErrorMessage } from "./browser-probe.ts";
import {
  DEFAULT_ARTIFACT_RUBRIC,
  DEFAULT_VIEWPORTS,
  FILING_REPORT_RUBRIC,
  type QaResult,
  type QaViewport,
  type RenderingReviewOptions,
  type VisualRubric,
} from "./types.ts";

export function visualReviewSchema(blocks: readonly string[], viewports: readonly QaViewport[] = DEFAULT_VIEWPORTS) {
  const keys = ["layout", "hierarchy", "density", "consistency", "readability"];
  return {
    type: "object",
    additionalProperties: false,
    required: ["scores", "issues"],
    properties: {
      scores: {
        type: "object",
        additionalProperties: false,
        required: keys,
        properties: Object.fromEntries(keys.map(k => [k, { type: "number" }])),
      },
      issues: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["block", "severity", "viewport", "problem", "suggestion"],
          properties: {
            block: { type: "string", enum: [...blocks] },
            severity: { type: "string", enum: ["major", "minor"] },
            viewport: { type: "string", enum: viewports.map(v => v.name) },
            problem: { type: "string" },
            suggestion: { type: "string" },
          },
        },
      },
    },
  };
}

/** Initial pass mark: weighted >= rubric.minWeighted and every dimension >= rubric.minDimension. */
export function visualPasses(scores: Record<string, number> | null, rubric: VisualRubric = FILING_REPORT_RUBRIC): boolean {
  if (!scores) return false;
  const weighted = Object.entries(rubric.weights).reduce((sum, [k, w]) => sum + (scores[k] ?? 0) * 10 * w, 0);
  return weighted >= rubric.minWeighted && Object.keys(rubric.weights).every(k => (scores[k] ?? 0) >= rubric.minDimension);
}

/**
 * Sector-agnostic visual rendering review (L1 headless browser measurements + L2 multimodal design review).
 */
export async function reviewRendering(
  env: JudgeEnv & { BROWSER?: BrowserWorker },
  url: string,
  blocks: readonly string[],
  ledger: { ticker: string; runId?: string },
  options: RenderingReviewOptions = {},
): Promise<QaResult> {
  const viewports = options.viewports?.length ? [...options.viewports] : DEFAULT_VIEWPORTS;
  const rubric = options.rubric ?? (new URL(url).searchParams.has("report") ? FILING_REPORT_RUBRIC : DEFAULT_ARTIFACT_RUBRIC);
  const probe = await probeRenderedArtifact(env.BROWSER, url, blocks, {
    viewports,
    expectedHash: options.expectedHash,
    strict: options.strict,
    rubric,
    focusBlocks: options.focusBlocks,
  });
  if (probe.unavailable) return { issues: [], scores: null, unavailable: probe.unavailable, shots: 0 };

  const known = new Set(blocks);
  const errors = [...probe.errors];
  const requireVisual = options.strict || options.requireVisual;
  if (options.strict) {
    for (const viewport of viewports) {
      if (!probe.metrics[viewport.name] || !Number.isFinite(probe.metrics[viewport.name]!.stageWidth) || probe.metrics[viewport.name]!.stageWidth <= 0) {
        errors.push(`${viewport.name}: no valid browser measurements`);
      }
      for (const id of blocks) {
        if (!probe.measured[viewport.name]?.includes(id)) errors.push(`${viewport.name}: block "${id}" has no valid browser geometry`);
        if (!probe.covered[viewport.name]?.includes(id)) errors.push(`${viewport.name}: block "${id}" was not captured for the visual reviewer`);
      }
    }
  }
  const coverage = { shots: probe.shots.length, covered: probe.covered, measured: probe.measured, metrics: probe.metrics };
  if (options.strict && errors.length) {
    return { issues: probe.issues, scores: null, unavailable: errors.join("; ").slice(0, 2000), ...coverage, visualReviewed: false, errors };
  }

  const issues: TrackedIssue[] = [...probe.issues];
  let scores: Record<string, number> | null = null;
  let visualReviewed = false;
  let visualUnavailable: string | null = null;
  let visualVerdict: unknown;
  let visualIdentifiersValid: boolean | undefined;
  const invalidVisualIdentifiers: NonNullable<QaResult["invalidVisualIdentifiers"]> = [];

  if (requireVisual && (options.visual === false || !judgeConfigured(env, "artifact-visual") || !probe.shots.length)) {
    visualUnavailable = options.visual === false
      ? "the required visual review is disabled"
      : !judgeConfigured(env, "artifact-visual")
        ? "the required visual provider is not configured"
        : "no screenshots reached the required visual review";
  }

  if (options.visual !== false && judgeConfigured(env, "artifact-visual") && probe.shots.length) {
    const map = probe.shots.map((s, i) => ({ screenshot: i + 1, viewport: s.viewport, block: s.block, part: s.part, height: Math.round(s.height) }));
    const extraPrompt = rubric.extraPrompt ? `\n${rubric.extraPrompt}` : "";
    try {
      const verdict = await judge<{
        scores: Record<string, number>;
        issues: Array<{ block: string; severity: "major" | "minor"; viewport: string; problem: string; suggestion: string }>;
      }>(env, {
        tool: "artifact-visual",
        stage: "artifact-visual",
        system: `${rubric.systemPrompt}${extraPrompt}\nEvery issue.block must be exactly one of ${JSON.stringify([...blocks])}. Every issue.viewport must be exactly one of ${JSON.stringify(viewports.map(v => v.name))}. Use only those exact identifiers; never use all, *, aliases or combined identifiers. If a problem affects multiple blocks or widths, report separate issues with one valid block and one valid viewport each.`,
        schema: visualReviewSchema(blocks, viewports),
        effort: "medium",
        images: probe.shots.map(s => s.image),
        ...(options.strict ? { maxRetries: 0 } : {}),
        text: JSON.stringify({ blockMap: map, measuredProblems: issues.slice(0, 20).map(i => ({ block: i.block, problem: i.problem })) }),
        ledger: { kind: "artifact-visual", ticker: ledger.ticker, ...(ledger.runId ? { runId: ledger.runId } : {}) },
      });
      visualVerdict = verdict;
      if (!verdict || typeof verdict !== "object") { visualIdentifiersValid = false; throw new JudgeUnavailable("the required visual review returned an invalid verdict"); }
      scores = verdict.scores ?? null;
      if (!Array.isArray(verdict.issues)) { visualIdentifiersValid = false; throw new JudgeUnavailable("the required visual review returned an invalid issues result"); }
      for (const [index, issue] of verdict.issues.entries()) {
        const value = issue && typeof issue === "object" ? issue as Record<string, unknown> : {};
        const unknownBlock = typeof value.block !== "string" || !known.has(value.block);
        const unknownViewport = typeof value.viewport !== "string" || !viewports.some(v => v.name === value.viewport);
        if (unknownBlock || unknownViewport) {
          invalidVisualIdentifiers.push({ issue: index, block: value.block ?? null, viewport: value.viewport ?? null, unknownBlock, unknownViewport });
        }
      }
      visualIdentifiersValid = invalidVisualIdentifiers.length === 0;
      if (requireVisual && (!scores || Object.keys(rubric.weights).some(key => !Number.isFinite(scores![key]) || scores![key]! < 0 || scores![key]! > 10))) {
        throw new JudgeUnavailable("the required visual review returned incomplete or invalid design scores");
      }
      if (options.strict && !visualIdentifiersValid) throw new JudgeUnavailable("the required visual review named an unknown block or viewport");
      for (const v of options.strict ? verdict.issues : verdict.issues.slice(0, 16)) {
        const block = known.has(v.block) ? v.block : null;
        if (!block) continue;
        issues.push({
          block,
          kind: "visual",
          severity: v.severity,
          problem: v.problem,
          suggestion: v.suggestion,
          viewport: v.viewport,
          key: issueKey(block, `visual ${v.problem}`),
        });
      }
      visualReviewed = true;
    } catch (error) {
      if (!(error instanceof JudgeUnavailable)) throw error;
      if (requireVisual) visualUnavailable = `the required visual review was unavailable: ${qaErrorMessage(error)}`;
    }
  }

  const screenshots = options.captureScreenshots
    ? probe.shots.map((s) => ({
        viewport: s.viewport,
        block: s.block,
        part: s.part,
        mimeType: s.image.mediaType,
        base64: s.image.base64.replace(/^data:[^;]+;base64,/, ""),
      }))
    : undefined;

  return {
    issues,
    scores,
    unavailable: visualUnavailable,
    ...coverage,
    visualReviewed,
    ...(visualVerdict !== undefined ? { visualVerdict, visualIdentifiersValid, invalidVisualIdentifiers } : {}),
    ...(errors.length ? { errors } : {}),
    ...(screenshots ? { screenshots } : {}),
  };
}
