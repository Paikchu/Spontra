import { validateDiagramSvg } from "../publishing/artifact-runtime/diagram.ts";
import { checkBlock, parseHtml, nodeText } from "../publishing/artifact-runtime/html.ts";
import { issueKey, type ComposerState, type TrackedIssue } from "../publishing/artifact/document.ts";

/**
 * L0 static deterministic checks (0ms / 0 tokens):
 * Validates block markup, layout limits, chart/diagram bindings, theme-safe custom SVG diagrams,
 * and structural anti-patterns before spinning up a browser.
 */
export function runStaticArtifactAudit(
  state: Pick<ComposerState, "blocks" | "charts" | "diagrams" | "sources"> & Partial<Pick<ComposerState, "dataProvenance">>,
): TrackedIssue[] {
  const issues: TrackedIssue[] = [];
  const seen = new Set<string>();
  const add = (block: string, severity: TrackedIssue["severity"], problem: string, suggestion?: string) => {
    const key = issueKey(block, `static ${problem}`);
    if (seen.has(key)) return;
    seen.add(key);
    issues.push({
      block,
      kind: "render",
      severity,
      problem,
      ...(suggestion ? { suggestion } : {}),
      key,
    });
  };

  const chartIds = new Set(Object.keys(state.charts));
  const diagramMap = state.diagrams ?? {};
  const diagramIds = new Set(Object.keys(diagramMap));
  const referencedDiagrams = new Set<string>();

  for (const [id, diagram] of Object.entries(diagramMap)) {
    const checked = validateDiagramSvg(diagram.svg);
    if (checked.errors.length) {
      add("*", "blocker", `diagram "${id}" failed SVG safety/theme check: ${checked.errors.join("; ")}`);
    }
  }

  const computedRefs = new Set(
    Object.entries(state.dataProvenance ?? {})
      .filter(([, entry]) => entry.origin === "computed")
      .map(([ref]) => ref),
  );

  for (const block of state.blocks) {
    const res = checkBlock(block.html, {
      sourceUrl: ref => (state.sources[ref] === undefined ? undefined : state.sources[ref]!.url),
      sourceLabel: ref => state.sources[ref]?.title,
      charts: chartIds,
      diagrams: diagramIds,
      ...(computedRefs.size ? { isComputedRef: ref => computedRefs.has(ref) } : {}),
    });
    for (const err of res.errors) {
      add(block.id, "blocker", err);
    }
    if (!res.text.trim() && !/data-(?:chart|diagram)=/.test(block.html)) {
      add(block.id, "blocker", `block "${block.id}" renders empty content`);
    }

    const parsed = parseHtml(block.html);
    const walk = (nodes: typeof parsed.nodes) => {
      for (const node of nodes) {
        if (node.type !== "element") continue;
        if (node.tag === "figure") {
          const did = node.attrs.find(([k]) => k === "data-diagram")?.[1];
          if (did) {
            referencedDiagrams.add(did);
            const diagram = diagramMap[did];
            if (diagram) {
              const svgTitleMatch = /<title>([^<]+)<\/title>/i.exec(diagram.svg)?.[1]?.trim();
              const caption = (diagram.caption ?? diagram.title).trim();
              if (svgTitleMatch && caption && svgTitleMatch.toLowerCase() === caption.toLowerCase()) {
                add(
                  block.id,
                  "minor",
                  `diagram "${did}" duplicates its <figcaption> inside SVG <title>`,
                  "Keep the readable caption in diagram title/caption or <figcaption>, and reserve SVG <text> for in-canvas labels.",
                );
              }
            }
          }
          const cid = node.attrs.find(([k]) => k === "data-chart")?.[1];
          if (cid && !nodeText(node.children).trim() && !chartIds.has(cid)) {
            add(block.id, "blocker", `missing compiled chart "${cid}"`);
          }
        }
        walk(node.children);
      }
    };
    walk(parsed.nodes);
  }

  for (const id of diagramIds) {
    if (!referencedDiagrams.has(id)) {
      add(
        "*",
        "minor",
        `diagram "${id}" was created via add_diagram but is not placed in any block`,
        `Insert <figure data-diagram="${id}"></figure> in the relevant block, or remove unused diagrams.`,
      );
    }
  }

  return issues;
}
