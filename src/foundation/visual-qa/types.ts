import type { TrackedIssue } from "../publishing/artifact/document.ts";

export type ImageInput = { mediaType: "image/jpeg" | "image/png"; base64: string };

/** `parts`: how many screenshots a tall block may take at this width, each `SLICE` pixels at most. */
export type QaViewport = {
  name: string;
  width: number;
  height: number;
  dark: boolean;
  mobile?: boolean;
  parts: number;
};

export const DEFAULT_VIEWPORTS: QaViewport[] = [
  { name: "1440x900 light", width: 1440, height: 900, dark: false, parts: 3 },
  { name: "390x844 light", width: 390, height: 844, dark: false, mobile: true, parts: 3 },
  { name: "1280x800 dark", width: 1280, height: 800, dark: true, parts: 1 },
];

export const MAX_VISUAL_IMAGES = 24;

export type QaMeasuredProblem = {
  block: string;
  severity: "blocker" | "major" | "minor";
  kind: "render" | "interaction";
  problem: string;
};

export type QaMeasured = {
  stageWidth: number;
  blocks: Array<{ id: string; x: number; y: number; width: number; height: number }>;
  problems: QaMeasuredProblem[];
};

export type QaShot = {
  block: string;
  part: number;
  height: number;
  viewport: string;
  image: ImageInput;
};

export type VisualRubric = {
  id: string;
  systemPrompt: string;
  extraPrompt?: string;
  weights: Record<string, number>;
  minWeighted: number;
  minDimension: number;
  /** Optional JS snippet appended inside the browser MEASURE probe to check sector-specific block structure. */
  measureBlockRules?: string;
};

export type QaResult = {
  issues: TrackedIssue[];
  scores: Record<string, number> | null;
  /** The review could not complete; ordinary composition may settle its layout, strict validation must fail. */
  unavailable: string | null;
  shots: number;
  /** The blocks the design review saw, by width. */
  covered?: Record<string, string[]>;
  /** Widths that could not be looked at while others could: the page's fault or the browser's, not a block's. */
  errors?: string[];
  /** Actual browser geometry, kept independently from screenshots selected for the visual provider. */
  measured?: Record<string, string[]>;
  metrics?: Record<string, QaMeasured>;
  /** True only after a configured visual provider returned a complete review. */
  visualReviewed?: boolean;
  /** The complete parsed provider verdict, retained even when its identifiers fail the contract. */
  visualVerdict?: unknown;
  visualIdentifiersValid?: boolean;
  invalidVisualIdentifiers?: Array<{
    issue: number;
    block: unknown;
    viewport: unknown;
    unknownBlock: boolean;
    unknownViewport: boolean;
  }>;
  screenshots?: Array<{
    viewport: string;
    block: string;
    part: number;
    mimeType: string;
    base64: string;
  }>;
};

export type RenderingReviewOptions = {
  visual?: boolean;
  expectedHash?: string;
  /** The operator must inspect every block at every viewport, with no page or viewport errors. */
  strict?: boolean;
  /** A missing, disabled or unavailable visual provider cannot stand in for a completed visual review. */
  requireVisual?: boolean;
  rubric?: VisualRubric;
  viewports?: readonly QaViewport[];
  focusBlocks?: readonly string[];
  /** When true, return sampled rendered screenshots in `QaResult.screenshots` for multimodal repair feedback. */
  captureScreenshots?: boolean;
};

const CORE_SYSTEM_PROMPT = `You are the design reviewer of an equity research platform. You see screenshots of one research report as readers see it, rendered at several widths: each screenshot is one section (block) of the report at one width, or one part of a tall section, and the map names the block and width of every screenshot. Judge the design only, never the investment view or the figures.
The house style: a research report, not a dashboard. Sections are separated by headings, body text, thin rules and space; data is shown with tables, charts, tabs and other components wherever they make the point clearer. Avoid piles of rounded, bordered boxes, decorative badges, gradients and large colour fills; the highlight colour and gain/loss colours are used sparingly.
Score each dimension from 0 to 10: layout (grid, alignment, white space, balance), hierarchy (top verdict, KPI metrics strip, focus-grid Highlights vs Risks, visual middle, and collapsed appendix read in clear priority order without a flat wall of bottom prose), density (neither cramped nor an uncollapsed wall of text), consistency (house style: components serve the content, few bordered boxes, restrained colour), readability (type size, line length, contrast).
List concrete problems, each tied to the block id of the screenshot where it appears, with a fix that can be made with the report's components and classes, such as "show these four figures as one two-column table" or "drop the border around these paragraphs". Do not report a problem you cannot point to.`;

export const DEFAULT_ARTIFACT_RUBRIC: VisualRubric = {
  id: "default-artifact",
  systemPrompt: CORE_SYSTEM_PROMPT,
  weights: { layout: 0.25, hierarchy: 0.25, density: 0.2, consistency: 0.15, readability: 0.15 },
  minWeighted: 80,
  minDimension: 7,
};

export const FILING_REPORT_RUBRIC: VisualRubric = {
  id: "filing-report",
  systemPrompt: CORE_SYSTEM_PROMPT,
  extraPrompt: "In a filing report, investment and valuation implications belong beside the findings they explain. Flag standalone impact panels and company valuation panels as major layout issues.",
  weights: { layout: 0.25, hierarchy: 0.25, density: 0.2, consistency: 0.15, readability: 0.15 },
  minWeighted: 80,
  minDimension: 7,
  measureBlockRules: `
    Array.prototype.slice.call(article.querySelectorAll("section[data-block]")).forEach(function (sec) {
      var bid = sec.getAttribute("data-block");
      if (bid === "summary") {
        var directP = Array.prototype.filter.call(sec.children, function (c) { return c.tagName === "P"; }).length;
        if (directP >= 4 && !sec.querySelector('[data-pattern="metrics"],[data-pattern="focus-grid"]')) {
          push(sec, "major", "render", "summary stacks " + directP + " narrative paragraphs with no metrics strip or focus-grid; open with 1 concise verdict paragraph, <dl data-pattern=\\"metrics\\">, and <div data-pattern=\\"focus-grid\\">");
        }
      }
      if (bid === "overlooked") {
        var hasInteractive = !!sec.querySelector('[data-slot="accordion"],[data-slot="collapsible"],[data-slot="tabs"],table,figure[data-chart],figure[data-diagram]');
        var directItems = Array.prototype.filter.call(sec.querySelectorAll("p, li"), function (el) { return !el.closest('[data-slot="accordion-content"],[data-slot="collapsible-content"]'); });
        if (!hasInteractive && directItems.length >= 5) {
          push(sec, "major", "render", "overlooked renders " + directItems.length + " uncollapsed prose items; group detailed footnotes into <div data-slot=\\"accordion\\" data-type=\\"multiple\\" data-pattern=\\"disclosure-list\\"> so non-core detail stays progressive");
        }
      }
    });
  `,
};

export const ARTIFACT_VISUAL_SYSTEM = CORE_SYSTEM_PROMPT;
export const ARTIFACT_VISUAL_LIMITS = {
  maxImages: MAX_VISUAL_IMAGES,
  viewports: DEFAULT_VIEWPORTS.map(v => v.name),
  passRule: "加权 ≥ 80 且各维度 ≥ 7",
} as const;
