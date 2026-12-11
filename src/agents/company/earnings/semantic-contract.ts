import { nodeText, parseHtml, type HtmlNode } from "../../../foundation/publishing/artifact-runtime/html.ts";
import { blockText, type ComposerState } from "../../../foundation/publishing/artifact/document.ts";
import type { ReasoningEffort } from "../../../ai/config.ts";

/** Caps audit reasoning effort at medium (or low if medium is unsupported) to prevent runaway thinking-token spikes. */
export function capAuditReasoningEffort(
  effort: ReasoningEffort | "off",
  supportedEfforts?: readonly ReasoningEffort[],
): ReasoningEffort | "off" {
  if (effort === "high" || effort === "xhigh" || effort === "max") {
    if (supportedEfforts?.length && !supportedEfforts.includes("medium")) {
      if (supportedEfforts.includes("low")) return "low";
      if (supportedEfforts.includes("off")) return "off";
    }
    return "medium";
  }
  return effort;
}

export function filingReportSemantics(state: { composer: Pick<ComposerState, "blocks"> }) {
  return state.composer.blocks.map(block => {
    const bindings: Array<{ kind: string; ref: string; text: string; value: string | null; unit: string | null }> = [];
    const attributes: Array<{ attribute: string; trigger: string; text: string }> = [];
    const charts = new Set<string>();
    const walk = (nodes: HtmlNode[]) => {
      for (const node of nodes) if (node.type === "element") {
        const attr = (name: string) => node.attrs.find(([key]) => key === name)?.[1];
        const ref = attr("data-ref"), source = attr("data-source"), chart = attr("data-chart");
        if (ref) bindings.push({ kind: "figure", ref, text: nodeText(node.children), value: attr("value") ?? null, unit: attr("data-unit") ?? null });
        if (source) bindings.push({ kind: node.tag === "blockquote" ? "quote" : "source", ref: source, text: nodeText(node.children), value: null, unit: null });
        for (const attribute of ["data-content", "title"]) {
          const text = attr(attribute);
          if (text) attributes.push({ attribute, trigger: nodeText(node.children), text });
        }
        if (chart) charts.add(chart);
        walk(node.children);
      }
    };
    walk(parseHtml(block.html).nodes);
    return { id: block.id, title: block.title, text: blockText(block.html), attributes, sources: [...block.sources].sort(), bindings, charts: [...charts].sort() };
  }).sort((a, b) => a.id.localeCompare(b.id));
}
