import type { ArtifactResearchContext, DataProvenanceEntry } from "../artifact-contract.ts";
import { ARTIFACT_SCHEMA, type ArtifactBlock, type ArtifactChart, type ArtifactDocument, type ArtifactIssue, type ArtifactKind } from "../artifact-contract.ts";
import { nodeText, parseHtml } from "../artifact-runtime/html.ts";

/** A problem held against a block until it is fixed, contested or settled by the harness. */
export type TrackedIssue = ArtifactIssue & { key: string };

/** Everything a composing session builds, stored with the session after every call. */
export type ComposerState = {
  researchContext?: ArtifactResearchContext;
  artifact: { kind: ArtifactKind; ticker: string; subject: string; title: string; lang: string };
  blocks: ArtifactBlock[];
  charts: Record<string, ArtifactChart>;
  sources: Record<string, { title: string; url: string | null; kind: "sec" | "web" | "data" }>;
  dataProvenance?: Record<string, DataProvenanceEntry>;
};

export function openComposer(artifact: ComposerState["artifact"]): ComposerState {
  return { artifact, blocks: [], charts: {}, sources: {} };
}

export const registerSource = (state: ComposerState, id: string, source: ComposerState["sources"][string]) => { state.sources[id] = source; };

export function toDocument(state: ComposerState, version: number): ArtifactDocument {
  return {
    ...(state.researchContext ? { researchContext: state.researchContext } : {}),
    schema: ARTIFACT_SCHEMA, kind: state.artifact.kind, ticker: state.artifact.ticker, subject: state.artifact.subject, version,
    lang: state.artifact.lang, title: state.artifact.title, blocks: state.blocks, charts: Object.values(state.charts),
    sources: Object.entries(state.sources).map(([id, s]) => ({ id, ...s })),
    ...(state.dataProvenance && Object.keys(state.dataProvenance).length ? { dataProvenance: state.dataProvenance } : {}),
  };
}

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** The document as the frame renders it: one article of sections, with the harness's charts drawn into their figures. */
export function documentHtml(doc: Pick<ArtifactDocument, "kind" | "ticker" | "subject" | "version" | "lang" | "blocks" | "charts">): string {
  const charts = new Map(doc.charts.map(c => [c.id, c]));
  const blocks = doc.blocks.map(block => {
    const html = block.html.replace(/<figure data-chart="([^"]+)"([^>]*)><\/figure>/g, (_m, id: string, rest: string) => {
      const chart = charts.get(id);
      if (!chart) return "";
      const hasEmbeddedTitle = Boolean(
        chart.title
        && chart.svg.includes('class="title"')
        && (chart.compiled?.title?.trim().toLowerCase() === chart.title.trim().toLowerCase() || chart.svg.includes(`>${esc(chart.title)}</text>`)),
      );
      return `<figure data-chart="${esc(id)}"${rest}>${chart.svg}${chart.title && !hasEmbeddedTitle ? `<figcaption>${esc(chart.title)}</figcaption>` : ""}</figure>`;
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
