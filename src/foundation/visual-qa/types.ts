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
  /** Optional JS snippet appended inside the browser MEASURE probe to check sector-specific block structure. */
  measureBlockRules?: string;
};

export const FILING_REPORT_RUBRIC: VisualRubric = {
  id: "filing-report",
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
        var hasInteractive = !!sec.querySelector('[data-slot="accordion"],[data-slot="collapsible"],[data-slot="tabs"],table,figure[data-chart]');
        var directItems = Array.prototype.filter.call(sec.querySelectorAll("p, li"), function (el) { return !el.closest('[data-slot="accordion-content"],[data-slot="collapsible-content"]'); });
        if (!hasInteractive && directItems.length >= 5) {
          push(sec, "major", "render", "overlooked renders " + directItems.length + " uncollapsed prose items; group detailed footnotes into <div data-slot=\\"accordion\\" data-type=\\"multiple\\" data-pattern=\\"disclosure-list\\"> so non-core detail stays progressive");
        }
      }
    });
  `,
};
