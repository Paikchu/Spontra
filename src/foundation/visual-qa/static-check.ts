import { checkBlock } from "../publishing/artifact-runtime/html.ts";
import { issueKey, type ComposerState, type TrackedIssue } from "../publishing/artifact/document.ts";

/**
 * L0 static deterministic checks (0ms / 0 tokens):
 * Validates block markup, layout limits, and chart bindings before spinning up a browser.
 */
export function runStaticArtifactAudit(
  state: Pick<ComposerState, "blocks" | "charts" | "sources"> & Partial<Pick<ComposerState, "dataProvenance">>,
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
      ...(computedRefs.size ? { isComputedRef: ref => computedRefs.has(ref) } : {}),
    });
    for (const err of res.errors) {
      add(block.id, "blocker", err);
    }
    if (!res.text.trim() && !/data-chart=/.test(block.html)) {
      add(block.id, "blocker", `block "${block.id}" renders empty content`);
    }
  }

  return issues;
}
