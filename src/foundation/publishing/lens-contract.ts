import type { FindingRef, FindingSpan } from "../../lib/findings-contract.ts";

/** One statement and the fetched sources that support it. */
export type CitedClaim = { text: string; sourceIds: string[] };

export type LensAspect = "wide" | "square" | "tall";
/** Height as a share of width for each aspect; the host's CSS and the harness's audit use the same numbers. */
export const LENS_ASPECT = { wide: 0.42, square: 0.78, tall: 1.05 } as const;

/** Colours by what the figure is, named for the page's design tokens; a business node defaults to its own hue. */
export type LensColorToken = "revenue" | "profit" | "expense" | "loss" | "up" | "muted" | "biz-0" | "biz-1" | "biz-2" | "biz-3" | "biz-4";

/** The figure itself, or its change against a year earlier or the previous period, computed by the compiler. */
type LensTransform = "value" | "yoy" | "qoq";
export type LensSeries = {
  id: string;
  ref: FindingRef;
  transform?: LensTransform;
  /** Overrides the resolved label; at most 40 characters and no figure. */
  label?: string;
};

export type LensMarkType = "bar" | "line" | "area" | "step" | "dot" | "stacked_bar" | "stacked_area" | "waterfall" | "diverging_bar" | "rule";
export type LensMark = {
  type: LensMarkType;
  /** Series ids the mark draws; a waterfall takes exactly one. */
  series: string[];
  color?: LensColorToken;
  /** A second scale on the right for series in another unit, e.g. a growth line over amount bars. */
  axis?: "left" | "right";
};

/** A callout at one point: `text` is a template of `{value}`, `{change}`, `{label}` and `{period}` plus words; it states no figure of its own. */
type LensAnnotation = { series: string; period: "first" | "latest" | string; text: string };
/** A shaded stretch of periods, e.g. the quarters a programme ran. */
type LensBand = { from: "first" | "latest" | string; to: "first" | "latest" | string; label?: string };

/** What the chart is about: the periods and series its point rests on. Everything else is drawn as quiet context. */
type LensFocus = { periods?: Array<"first" | "latest" | string>; series?: string[] };

export type LensChart = {
  id: string;
  /** At most 60 characters, no figure: the claim the chart makes, not the name of what it draws. */
  title?: string;
  /** How to read it: the unit, what is highlighted, what a second label row holds. At most 90 characters, no figure. */
  subtitle?: string;
  /** Defaults to the latest period and every series. */
  focus?: LensFocus;
  /** A series written as a row of labels under the period labels instead of drawn, e.g. a margin under amount bars; no mark draws it. */
  periodNote?: string;
  aspect: LensAspect;
  span: FindingSpan;
  /** Periods drawn, ending at the finding's report: 2–12. */
  periods: number;
  series: LensSeries[];
  marks: LensMark[];
  annotations?: LensAnnotation[];
  bands?: LensBand[];
  /** Every period label, or every other one when they would collide. */
  periodLabels?: "all" | "sparse";
  legend?: "top" | "none";
};
