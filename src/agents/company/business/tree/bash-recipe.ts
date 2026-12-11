import { z } from "zod";
import { createBashTool, FREEHAND_RUNTIME_PROMPT } from "../../../../ai/sandbox/bash-tool.ts";
import type { SandboxBashToolState, SandboxExecutor, SandboxWorkspaceFile, SandboxWorkspaceSpec } from "../../../../ai/sandbox/contract.ts";
import { WORKSPACE_OUT, WORKSPACE_REVIEW } from "../../../../ai/sandbox/workspace.ts";
import { isSecUrl } from "../../../../foundation/sec-archive/sec-sources.ts";
import type { Recipe, RecipeSubmitResult } from "../../../../lib/recipe.ts";
import { REVENUE_MODEL_TYPES, type TreeClaim, type TreeRevenueModel } from "../tree-contract.ts";
import { businessHint, plainText, quoteProblem, TREE_LIMITS, withoutCitations } from "../tree-runtime.ts";
import type { TreeSpec, TreeState } from "./agent.ts";

export type TreeBashState = TreeState & SandboxBashToolState;

const REVIEW_ISSUES_PATH = `${WORKSPACE_REVIEW}/issues.json`;
const EXCLUDED_HOSTS = ["reddit.com", "youtube.com", "quora.com", "x.com", "twitter.com", "facebook.com", "tiktok.com", "ycharts.com", "macrotrends.net", "stocktwits.com"];

const treeClaimInputSchema = z.object({
  text: z.string().trim().min(1).max(600),
  sourceIds: z.array(z.string().trim().min(1)).min(1).max(6),
});

const treeSourceInputSchema = z.object({
  id: z.string().trim().min(1),
  url: z.string().url().startsWith("https://"),
  title: z.string().trim().min(1).max(300),
  text: z.string().trim().min(20),
  publishedAt: z.string().nullable().optional(),
});

const treeRevenueInputSchema = z.object({
  type: z.enum(REVENUE_MODEL_TYPES),
  label: z.string().trim().min(1).max(TREE_LIMITS.label),
  text: z.string().trim().min(1).max(TREE_LIMITS.revenueText),
  sourceIds: z.array(z.string().trim().min(1)).min(1).max(6),
});

const treeNodeInputSchema = z.object({
  id: z.string().trim().min(1).max(60),
  parentId: z.string().trim().min(1).nullable(),
  flowNodeId: z.string().trim().min(1).nullable().optional(),
  name: z.string().trim().min(1).max(TREE_LIMITS.name),
  gloss: z.string().trim().max(TREE_LIMITS.gloss).nullable().optional(),
  kind: z.enum(["line", "product"]),
  anchor: treeClaimInputSchema.nullable(),
  summary: treeClaimInputSchema.nullable().optional(),
  revenue: z.array(treeRevenueInputSchema).max(TREE_LIMITS.revenue).default([]),
});

const treeOutputSchema = z.object({
  rootSummary: treeClaimInputSchema.nullable().optional(),
  sources: z.array(treeSourceInputSchema).optional().default([]),
  nodes: z.array(treeNodeInputSchema).min(1).max(TREE_LIMITS.nodes),
});

function isExcludedUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return EXCLUDED_HOSTS.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return true;
  }
}

export function buildTreeContractMarkdown(spec: TreeSpec): string {
  return `# Business Structure Tree Contract

Company: \`${spec.companyName} (${spec.ticker})\` · Business: \`${spec.business.name}\` (\`${spec.business.flowNodeId}\`) · Period End: \`${spec.periodEnd}\`
Disclosed Child Segments to Preserve: ${spec.business.children.map((c) => `\`${c.flowNodeId}\` (${c.name})`).join(", ") || "(none)"}
Other Company Businesses (do not include here): ${spec.others.join(", ") || "(none)"}

## 1. Read-Only Inputs (\`/workspace/in/\`)
- \`/workspace/in/business.json\`: company, business, disclosed children, seed filing references.
${spec.section ? `- \`/workspace/in/annual-report-section.md\`: pre-loaded annual report passage (\`sourceId="own-section"\`).\n` : ""}
### Controlled Web Proxy (Product & Pricing Research)
- Search: \`curl -sS "http://spontra.internal/web/search?q=..."\`
- Read hit: \`curl -sS "http://spontra.internal/web/read?hit=h1"\`
- SEC EDGAR hosts and forum aggregators are blocked; use \`/workspace/in/\` for SEC filings.

## 2. Required Output (\`/workspace/out/tree.json\`)
Write \`/workspace/out/tree.json\` matching:
\`\`\`json
{
  "rootSummary": { "text": "One sentence on this segment (no figures).", "sourceIds": ["own-section"] },
  "sources": [
    { "id": "web-1", "url": "https://vendor.example/product", "title": "Product Page", "text": "Full fetched passage text..." }
  ],
  "nodes": [
    {
      "id": "b1-n1",
      "parentId": null,
      "flowNodeId": "...",
      "name": "Disclosed Line",
      "gloss": "Short 2-5 word descriptor",
      "kind": "line",
      "anchor": null,
      "summary": null,
      "revenue": [{ "type": "subscription", "label": "Per-seat", "text": "Billed monthly per user.", "sourceIds": ["own-section"] }]
    },
    {
      "id": "b1-n2",
      "parentId": "b1-n1",
      "name": "Named Product",
      "gloss": "Enterprise product suite",
      "kind": "product",
      "anchor": { "text": "Exact verbatim quote naming parent and product...", "sourceIds": ["own-section"] },
      "summary": null,
      "revenue": []
    }
  ]
}
\`\`\`
Rules:
- Every non-disclosed node (\`flowNodeId == null\`) MUST carry a verbatim \`anchor.text\` (max ${TREE_LIMITS.anchor} chars) copied word-for-word from its cited source(s).
- Max depth = ${TREE_LIMITS.depth}. No dollar/percentage/growth figures in \`gloss\`, \`summary\`, or \`revenue\`.

## 3. Submission
End your turn without calling \`bash\` to submit. Failures are written to \`${REVIEW_ISSUES_PATH}\`.
`;
}

export function buildTreeWorkspaceSpec(spec: TreeSpec, operationId: string): SandboxWorkspaceSpec {
  const files: SandboxWorkspaceFile[] = [
    {
      path: "/workspace/in/business.json",
      content: JSON.stringify(
        {
          ticker: spec.ticker,
          companyName: spec.companyName,
          periodEnd: spec.periodEnd,
          business: spec.business,
          others: spec.others,
          single: spec.single,
          filings: spec.filings,
        },
        null,
        2,
      ),
      readOnly: true,
    },
  ];
  if (spec.section) {
    files.push({
      path: "/workspace/in/annual-report-section.md",
      content: `# ${spec.section.title}\nSource URL: ${spec.section.url}\n\n${spec.section.text}\n`,
      readOnly: true,
    });
  }
  return {
    operationId,
    kind: `business-tree.b${spec.index + 1}.bash.v1`,
    contractMarkdown: buildTreeContractMarkdown(spec),
    files,
  };
}

async function rejectTree(exec: SandboxExecutor, stage: string, errors: string[]): Promise<RecipeSubmitResult> {
  const payload = { stage, ok: false, errors: errors.slice(0, 25), at: new Date().toISOString() };
  await exec.mkdir(WORKSPACE_REVIEW, { recursive: true }).catch(() => undefined);
  await exec.writeFile(REVIEW_ISSUES_PATH, JSON.stringify(payload, null, 2)).catch(() => undefined);
  return {
    ok: false,
    feedback: `Business tree submit gate failed at [${stage}] (saved to ${REVIEW_ISSUES_PATH}):\n${errors.slice(0, 10).map((e) => `- ${e}`).join("\n")}`,
  };
}

export async function runTreeBashSubmitGate(
  state: TreeBashState,
  exec: SandboxExecutor,
  spec: TreeSpec,
): Promise<RecipeSubmitResult> {
  let raw: string;
  try {
    raw = await exec.readFile(`${WORKSPACE_OUT}/tree.json`);
  } catch {
    return rejectTree(exec, "tree", [`Missing ${WORKSPACE_OUT}/tree.json`]);
  }

  let parsed: z.infer<typeof treeOutputSchema>;
  try {
    parsed = treeOutputSchema.parse(JSON.parse(raw));
  } catch (err) {
    return rejectTree(exec, "tree", [`Invalid out/tree.json: ${err instanceof Error ? err.message : String(err)}`]);
  }

  const prefix = `b${spec.index + 1}`;
  const errors: string[] = [];

  // Register sources (own-section + web pages fetched during research)
  const sourceById = new Map<string, { id: string; url: string; title: string; kind: "sec" | "web"; publishedAt: string | null; text: string; own?: boolean }>();
  if (spec.section) {
    sourceById.set("own-section", {
      id: "own-section",
      url: spec.section.url,
      title: spec.section.title,
      kind: isSecUrl(spec.section.url) ? "sec" : "web",
      publishedAt: null,
      text: spec.section.text,
      own: true,
    });
  }
  for (const m of state.list) {
    if (m.text) sourceById.set(m.id, m);
  }
  for (const s of parsed.sources) {
    if (isSecUrl(s.url) && !spec.filings.some((f) => f.url === s.url)) {
      errors.push(`Source "${s.id}": SEC URL outside pinned filings is not allowed from web proxy`);
      continue;
    }
    if (!isSecUrl(s.url) && isExcludedUrl(s.url)) {
      errors.push(`Source "${s.id}": excluded forum/quote host ${s.url}`);
      continue;
    }
    sourceById.set(s.id, {
      id: s.id,
      url: s.url,
      title: s.title,
      kind: isSecUrl(s.url) ? "sec" : "web",
      publishedAt: s.publishedAt ?? null,
      text: s.text,
      own: isSecUrl(s.url),
    });
  }

  // Verify disclosed children are preserved
  const byId = new Map(parsed.nodes.map((n) => [n.id, n]));
  for (const child of spec.business.children) {
    if (!parsed.nodes.some((n) => n.flowNodeId === child.flowNodeId)) {
      errors.push(`Disclosed child segment "${child.name}" (${child.flowNodeId}) must be preserved in out/tree.json`);
    }
  }

  const depthOf = (id: string, seen = new Set<string>()): number => {
    if (seen.has(id)) {
      errors.push(`Cycle detected at node "${id}"`);
      return 99;
    }
    const node = byId.get(id);
    if (!node || !node.parentId) return 1;
    seen.add(id);
    return 1 + depthOf(node.parentId, seen);
  };

  for (const node of parsed.nodes) {
    if (node.parentId && !byId.has(node.parentId)) {
      errors.push(`Node "${node.id}" (${node.name}) references missing parentId "${node.parentId}"`);
    }
    if (depthOf(node.id) > TREE_LIMITS.depth) {
      errors.push(`Node "${node.id}" (${node.name}) exceeds max depth ${TREE_LIMITS.depth}`);
    }
    if (node.gloss && !plainText(node.gloss, TREE_LIMITS.gloss)) {
      errors.push(`Node "${node.id}": gloss must be <= ${TREE_LIMITS.gloss} chars with no amounts or percentages`);
    }
    if (node.summary) {
      const clean = withoutCitations(node.summary.text);
      if (!plainText(clean, TREE_LIMITS.summary)) {
        errors.push(`Node "${node.id}": summary must be <= ${TREE_LIMITS.summary} chars with no amounts or percentages`);
      }
      if (node.summary.sourceIds.some((sid) => !sourceById.has(sid))) {
        errors.push(`Node "${node.id}": summary cites unknown sourceId`);
      }
    }
    for (const rev of node.revenue) {
      if (!plainText(rev.label, TREE_LIMITS.label) || !plainText(withoutCitations(rev.text), TREE_LIMITS.revenueText)) {
        errors.push(`Node "${node.id}": revenue entry contains prohibited figures or exceeds text limit`);
      }
      if (rev.sourceIds.some((sid) => !sourceById.has(sid))) {
        errors.push(`Node "${node.id}": revenue cites unknown sourceId`);
      }
    }
    if (!node.flowNodeId) {
      if (!node.anchor) {
        errors.push(`Node "${node.id}" (${node.name}) requires a verbatim anchor`);
      } else {
        if (node.anchor.text.length > TREE_LIMITS.anchor) {
          errors.push(`Node "${node.id}": anchor exceeds ${TREE_LIMITS.anchor} characters`);
        }
        const combined = node.anchor.sourceIds
          .map((sid) => sourceById.get(sid)?.text ?? "")
          .filter(Boolean)
          .join("\n\n");
        if (!combined) {
          errors.push(`Node "${node.id}": anchor sourceIds [${node.anchor.sourceIds.join(", ")}] are missing from sources`);
        } else {
          const prob = quoteProblem(node.anchor.text, combined);
          if (prob) errors.push(`Node "${node.id}" (${node.name}) anchor rejected: ${prob}`);
        }
      }
    }
  }

  if (errors.length) return rejectTree(exec, "validation", errors);

  state.list = [...sourceById.values()].map((s) => ({
    id: s.id.startsWith(`${prefix}-`) || s.id === "own-section" ? s.id : s.id,
    url: s.url,
    title: s.title,
    kind: s.kind,
    publishedAt: s.publishedAt,
    own: Boolean(s.own),
    text: s.text,
    read: true,
    snippet: "",
  }));
  state.drafts = parsed.nodes.map((n) => ({
    id: n.id,
    parentId: n.parentId,
    name: n.flowNodeId ? businessHint(n.flowNodeId, n.name) : n.name,
    gloss: n.gloss ?? null,
    kind: n.kind,
    flowNodeId: n.flowNodeId ?? null,
    summary: n.summary ? ({ text: withoutCitations(n.summary.text), sourceIds: n.summary.sourceIds } as TreeClaim) : null,
    anchor: n.anchor ? ({ text: n.anchor.text, sourceIds: n.anchor.sourceIds } as TreeClaim) : null,
    revenue: n.revenue.map((r) => ({ ...r, text: withoutCitations(r.text) }) as TreeRevenueModel),
  }));
  state.rootSummary = parsed.rootSummary
    ? { text: withoutCitations(parsed.rootSummary.text), sourceIds: parsed.rootSummary.sourceIds }
    : null;
  state.finished = true;
  return { ok: true };
}

export function treeBashRecipe(options: {
  env: Parameters<typeof createBashTool>[0]["env"];
  spec: TreeSpec;
  getExecutor: (state: TreeBashState) => SandboxExecutor;
}): Recipe<TreeSpec, null, TreeBashState> {
  const { env, spec, getExecutor } = options;
  const operationId = `${spec.runId ?? spec.fingerprint.slice(0, 16)}:tree-b${spec.index + 1}`;
  const sandboxId = `tree:${operationId}`;
  const wsSpec = buildTreeWorkspaceSpec(spec, operationId);
  const bashTool = createBashTool<TreeBashState>({
    env,
    getExecutor,
    workspaceSpec: () => wsSpec,
  });

  return {
    id: `business-tree-bash-${spec.index + 1}`,
    budget: { turns: 16, wallMs: 60 * 60_000 },
    resultChars: 24_000,
    callsPerTurn: 1,
    meter: true,
    system: () => FREEHAND_RUNTIME_PROMPT,
    open: () => ({
      operationId,
      sandboxId,
      drafts: [],
      rootSummary: null,
      counter: 0,
      used: { searches: 0, reads: 0 },
      refused: new Map(),
      refusedFinish: false,
      askedDepth: false,
      turn: 0,
      finished: false,
      list: [],
    }),
    tools: () => [bashTool],
    policy: { allow: ["bash"] },
    onTurn: (st, turn) => {
      st.turn = turn;
    },
    settled: (st) => st.finished,
    settle: () => null,
    nudge: "Read /workspace/CONTRACT.md and /workspace/in/, write /workspace/out/tree.json with verbatim anchors, then end your turn without calling bash to submit.",
    onSubmit: async (st) => runTreeBashSubmitGate(st, getExecutor(st), spec),
    onClose: async (st) => {
      await getExecutor(st).destroy().catch(() => undefined);
    },
  };
}
