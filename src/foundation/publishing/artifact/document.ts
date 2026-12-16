import type { ArtifactResearchContext, DataProvenanceEntry } from "../artifact-contract.ts";
import { ARTIFACT_SCHEMA, type ArtifactBlock, type ArtifactChart, type ArtifactDiagram, type ArtifactDocument, type ArtifactIssue, type ArtifactKind } from "../artifact-contract.ts";
import { nodeText, parseHtml } from "../artifact-runtime/html.ts";

/** A problem held against a block until it is fixed, contested or settled by the harness. */
/** `replacement`: the review's own correction, a rewritten sentence or DELETE, that apply_fixes can put in. */
export type TrackedIssue = ArtifactIssue & { key: string; quote?: string; contested?: boolean; replacement?: string; origin?: "semantic" };
/** Where a block stands on its ladder. */
export type LadderStep = { level: number; attempts: number; keys: string[] };

/** Everything a composing session builds, stored with the session after every call. */
export type ComposerState = {
  researchContext?: ArtifactResearchContext;
  publicationBases?: readonly import("./store.ts").ArtifactHead[];
  publicationConflict?: boolean;
  artifact: { kind: ArtifactKind; ticker: string; subject: string; title: string; lang: string };
  blocks: ArtifactBlock[];
  charts: Record<string, ArtifactChart>;
  diagrams?: Record<string, ArtifactDiagram>;
  sources: Record<string, { title: string; url: string | null; kind: "sec" | "web" | "data" }>;
  dataProvenance?: Record<string, DataProvenanceEntry>;
  /** Open issues by block. */
  open: Record<string, TrackedIssue[]>;
  /** Ladder positions by `${phase}:${block}`. */
  ladder: Record<string, LadderStep>;
  /** Blocks being rewritten from scratch: their earlier wording is not shown to the session. */
  hidden: string[];
  phase: "compose" | "content" | "render" | "published";
  turns: number;
  published: { version: number; hash: string } | null;
  /** How many times the evidence review and the rendering review have run; the content review is capped (§4.1). */
  rounds?: { content: number; render: number };
  /** The sentences of each block a review has let stand, by key: a later review of the block judges only the others (§4.1). */
  passed?: Record<string, string[]>;
  /** How many times each block has been reviewed; a block is settled by the harness after its third. */
  reviews?: Record<string, number>;
  /** How the published version differs from the one before it, block by block (§4.6). */
  changes?: { from: number | null; added: string[]; changed: string[]; removed: string[]; unchanged: string[] };
  /** Who settled the document: the session calling finish itself, or the harness delivering what it left. */
  settledBy?: "agent" | "harness";
  log: Array<{ at: string; block: string; phase: string; level: number; note: string }>;
};

export function openComposer(artifact: ComposerState["artifact"]): ComposerState {
  return { artifact, blocks: [], charts: {}, diagrams: {}, sources: {}, open: {}, ladder: {}, hidden: [], phase: "compose", turns: 0, published: null, rounds: { content: 0, render: 0 }, log: [] };
}

export const registerSource = (state: ComposerState, id: string, source: ComposerState["sources"][string]) => { state.sources[id] = source; };

export function toDocument(state: ComposerState, version: number): ArtifactDocument {
  const diagrams = Object.values(state.diagrams ?? {});
  return {
    ...(state.researchContext ? { researchContext: state.researchContext } : {}),
    schema: ARTIFACT_SCHEMA, kind: state.artifact.kind, ticker: state.artifact.ticker, subject: state.artifact.subject, version,
    lang: state.artifact.lang, title: state.artifact.title, blocks: state.blocks, charts: Object.values(state.charts),
    ...(diagrams.length ? { diagrams } : {}),
    sources: Object.entries(state.sources).map(([id, s]) => ({ id, ...s })),
    ...(state.dataProvenance && Object.keys(state.dataProvenance).length ? { dataProvenance: state.dataProvenance } : {}),
  };
}

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** The document as the frame renders it: one article of sections, with the harness's charts and diagrams drawn into their figures. */
export function documentHtml(doc: Pick<ArtifactDocument, "kind" | "ticker" | "subject" | "version" | "lang" | "blocks" | "charts" | "diagrams">): string {
  const charts = new Map(doc.charts.map(c => [c.id, c]));
  const diagrams = new Map((doc.diagrams ?? []).map(d => [d.id, d]));
  const blocks = doc.blocks.map(block => {
    let html = block.html.replace(/<figure data-chart="([^"]+)"([^>]*)><\/figure>/g, (_m, id: string, rest: string) => {
      const chart = charts.get(id);
      if (!chart) return "";
      const hasEmbeddedTitle = Boolean(
        chart.title
        && chart.svg.includes('class="title"')
        && (chart.compiled?.title?.trim().toLowerCase() === chart.title.trim().toLowerCase() || chart.svg.includes(`>${esc(chart.title)}</text>`)),
      );
      return `<figure data-chart="${esc(id)}"${rest}>${chart.svg}${chart.title && !hasEmbeddedTitle ? `<figcaption>${esc(chart.title)}</figcaption>` : ""}</figure>`;
    });
    html = html.replace(/<figure data-diagram="([^"]+)"([^>]*)><\/figure>/g, (_m, id: string, rest: string) => {
      const diagram = diagrams.get(id);
      const caption = diagram?.caption ?? diagram?.title;
      return diagram ? `<figure data-diagram="${esc(id)}"${rest}>${diagram.svg}${caption ? `<figcaption>${esc(caption)}</figcaption>` : ""}</figure>` : "";
    });
    return `<section data-block="${esc(block.id)}" data-state="${block.state}" data-sources="${esc(block.sources.join(" "))}">${html}</section>`;
  }).join("");
  return `<article data-artifact="${doc.kind}" data-ticker="${esc(doc.ticker)}" data-subject="${esc(doc.subject)}" data-version="${doc.version}" lang="${esc(doc.lang)}">${blocks}</article>`;
}

/** A block's plain text, for review, translation and the summaries other analyses read. */
export const blockText = (html: string) => nodeText(parseHtml(html).nodes).replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();

/** A stable key for an issue, so the same problem raised twice is recognised as no progress. */
export function issueKey(block: string, problem: string, quote?: string): string {
  const basis = (quote && quote.length >= 8 ? quote : problem).toLowerCase().replace(/[^a-z0-9一-鿿]+/g, " ").trim().split(" ").slice(0, 12).join(" ");
  return `${block}:${basis}`;
}
