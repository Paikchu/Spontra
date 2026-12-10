import type { ArtifactBlock, ArtifactChart, ArtifactDiagram } from "../publishing/artifact-contract.ts";
import { nodeText, parseHtml, type HtmlNode } from "../publishing/artifact-runtime/html.ts";
import { blockText, type ComposerState } from "../publishing/artifact/document.ts";
import { sha256 } from "../../lib/sha256.ts";

export type BlockBindingSignature = {
  kind: string;
  ref: string;
  value: string | null;
  unit: string | null;
  text: string;
};

export type BlockTooltipSignature = {
  attr: string;
  text: string;
};

export type BlockContentSignature = {
  id: string;
  title: string;
  text: string;
  sources: string[];
  bindings: BlockBindingSignature[];
  tooltips: BlockTooltipSignature[];
  charts: string[];
};

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

export function blockContentSignature(block: Pick<ArtifactBlock, "id" | "title" | "html" | "sources">): BlockContentSignature {
  const bindings: BlockBindingSignature[] = [];
  const tooltips: BlockTooltipSignature[] = [];
  const charts = new Set<string>();
  const sources = new Set<string>(block.sources);

  const walk = (nodes: HtmlNode[]) => {
    for (const node of nodes) {
      if (node.type !== "element") continue;
      const attr = (name: string) => node.attrs.find(([key]) => key === name)?.[1];
      const ref = attr("data-ref");
      const source = attr("data-source");
      const chart = attr("data-chart");
      if (ref) {
        sources.add(ref);
        bindings.push({
          kind: "figure",
          ref,
          value: attr("value") ?? null,
          unit: attr("data-unit") ?? null,
          text: norm(nodeText(node.children)),
        });
      }
      if (source) {
        sources.add(source);
        bindings.push({
          kind: node.tag === "blockquote" ? "quote" : "source",
          ref: source,
          value: null,
          unit: null,
          text: norm(nodeText(node.children)),
        });
      }
      for (const attribute of ["data-content", "title"] as const) {
        const text = attr(attribute);
        if (text) tooltips.push({ attr: attribute, text: norm(text) });
      }
      if (chart) charts.add(chart);
      walk(node.children);
    }
  };

  walk(parseHtml(block.html).nodes);

  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const bindingKey = (b: BlockBindingSignature) => `${b.kind}|${b.ref}|${b.value ?? ""}|${b.unit ?? ""}|${b.text}`;
  const tooltipKey = (t: BlockTooltipSignature) => `${t.attr}|${t.text}`;

  return {
    id: block.id,
    title: norm(block.title),
    text: norm(blockText(block.html)),
    sources: [...sources].sort(compare),
    bindings: bindings.sort((a, b) => compare(bindingKey(a), bindingKey(b))),
    tooltips: tooltips.sort((a, b) => compare(tooltipKey(a), tooltipKey(b))),
    charts: [...charts].sort(compare),
  };
}

export async function blockContentDigest(block: Pick<ArtifactBlock, "id" | "title" | "html" | "sources">): Promise<string> {
  return sha256(JSON.stringify(blockContentSignature(block)));
}

export async function blockRenderDigest(
  block: Pick<ArtifactBlock, "id" | "html">,
  charts: Readonly<Record<string, ArtifactChart>>,
  diagrams: Readonly<Record<string, ArtifactDiagram>> = {},
): Promise<string> {
  const chartIds = [...new Set([...block.html.matchAll(/data-chart="([^"]+)"/g)].map(m => m[1]!))].sort();
  const diagramIds = [...new Set([...block.html.matchAll(/data-diagram="([^"]+)"/g)].map(m => m[1]!))].sort();
  return sha256(JSON.stringify({
    id: block.id,
    html: block.html,
    charts: chartIds.map(id => charts[id]?.svg ?? null),
    diagrams: diagramIds.map(id => ({ svg: diagrams[id]?.svg ?? null, caption: diagrams[id]?.caption ?? diagrams[id]?.title ?? null })),
  }));
}

export async function documentContentDigest(composer: Pick<ComposerState, "blocks" | "charts">): Promise<string> {
  const sorted = [...composer.blocks].sort((a, b) => a.id.localeCompare(b.id));
  const blockDigests = await Promise.all(sorted.map(async b => ({ id: b.id, digest: await blockContentDigest(b) })));
  const chartIds = Object.keys(composer.charts).sort();
  const charts = chartIds.map(id => {
    const c = composer.charts[id]!;
    return { id, title: c.title, points: c.points, compiled: c.compiled ?? null };
  });
  return sha256(JSON.stringify({ blocks: blockDigests, charts }));
}

export async function documentRenderDigest(
  composer: Pick<ComposerState, "blocks" | "charts" | "diagrams">,
): Promise<string> {
  const diagrams = composer.diagrams ?? {};
  const blockDigests = await Promise.all(
    composer.blocks.map(async b => ({
      id: b.id,
      digest: await blockRenderDigest(b, composer.charts, diagrams),
    })),
  );
  return sha256(JSON.stringify(blockDigests));
}

export function checkFactLock(
  before: Pick<ArtifactBlock, "id" | "title" | "html" | "sources">,
  after: Pick<ArtifactBlock, "id" | "title" | "html" | "sources">,
): { ok: boolean; reasons: string[] } {
  const a = blockContentSignature(before);
  const b = blockContentSignature(after);
  const reasons: string[] = [];

  if (a.title !== b.title) {
    reasons.push(`heading changed from "${a.title}" to "${b.title}"`);
  }
  if (a.text !== b.text) {
    reasons.push("prose or displayed wording/numbers changed during layout-only polish");
  }
  if (JSON.stringify(a.bindings) !== JSON.stringify(b.bindings)) {
    reasons.push("<data data-ref> numeric bindings, quotes, or data-source citations changed");
  }
  if (JSON.stringify(a.sources) !== JSON.stringify(b.sources)) {
    reasons.push(`cited sources changed (was [${a.sources.join(", ")}], now [${b.sources.join(", ")}])`);
  }
  if (JSON.stringify(a.tooltips) !== JSON.stringify(b.tooltips)) {
    reasons.push("tooltip/title explanation text changed");
  }
  if (JSON.stringify(a.charts) !== JSON.stringify(b.charts)) {
    reasons.push(`referenced data charts changed (was [${a.charts.join(", ")}], now [${b.charts.join(", ")}])`);
  }

  return { ok: reasons.length === 0, reasons };
}
