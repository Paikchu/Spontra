import type { LensAspect, LensMarkType } from "./lens-contract.ts";
import type { FindingSpan } from "../../lib/findings-contract.ts";
import type { ValueUnit } from "../../lib/findings-runtime.ts";

/**
 * A chart after compilation: every figure resolved and formatted, scales fixed, nothing left to look
 * up. Plain JSON, so it crosses postMessage or embeds cleanly into compiled artifacts.
 */
type CompiledPeriod = { end: string; label: string; current: boolean };
export type CompiledSeries = {
  id: string;
  label: string;
  unit: ValueUnit;
  currency: string | null;
  /** A CSS colour or `var(--token)`; the frame defines the same tokens as the page. */
  color: string;
  axis: "left" | "right";
  values: Array<number | null>;
  /** Each value formatted the way the page writes it, aligned with `values`. */
  text: Array<string | null>;
};
export type CompiledAxis = { unit: ValueUnit; currency: string | null; min: number; max: number; ticks: Array<{ value: number; label: string }>; zero: boolean };
type CompiledMark = { type: LensMarkType; series: string[] };
type CompiledAnnotation = { series: string; period: number; text: string };
type CompiledBand = { from: number; to: number; label: string | null };
export type CompiledChart = {
  id: string;
  title: string | null;
  subtitle: string | null;
  /** Period indexes and series ids the chart's point rests on; the rest is drawn as context. */
  focus: { periods: number[]; series: string[] };
  /** A series written under the period labels, not drawn; it appears in `series` but in no mark. */
  periodNote: string | null;
  aspect: LensAspect;
  span: FindingSpan;
  periods: CompiledPeriod[];
  series: CompiledSeries[];
  marks: CompiledMark[];
  axes: { left: CompiledAxis | null; right: CompiledAxis | null };
  annotations: CompiledAnnotation[];
  bands: CompiledBand[];
  periodLabels: "all" | "sparse";
  legend: "top" | "none";
  /** One sentence naming what is drawn, for readers of the page without the picture. */
  summary: string;
};

export type LensFrameSize = { width: number; height: number };
