import { z } from "zod";
import {
  WORKSPACE_OUT,
  WORKSPACE_REVIEW,
  createWebHostModule,
  emptyWorkspaceWebState,
  readWorkspaceTextOptional,
  writeWorkspaceFile,
  type ComputerWorkspaceLike,
  type WorkspaceFile,
  type WorkspaceWebState,
} from "../../../../ai/computer/index.ts";
import type { HostModuleDispatch } from "../../../../ai/computer/workspace.ts";
import type { PiAgentSpec } from "../../../../ai/pi/runtime.ts";
import { isSecUrl } from "../../../../foundation/sec-archive/sec-sources.ts";
import type { AnalysisEnv } from "../../../../operations.ts";
import { REVENUE_MODEL_TYPES, type TreeClaim, type TreeRevenueModel } from "../tree-contract.ts";
import { branchAncestors, businessHint, compactName, issuerNames, lineAliases, namedIn, namesAncestor, plainText, properName, quoteProblem, TREE_LIMITS, withoutCitations } from "../tree-runtime.ts";
import type { TreeSpec, TreeState } from "./agent.ts";

export const PURE_PI_TREE_BUDGET = { turns: 40, searches: 6, reads: 6 } as const;
const TREE_MAX_TOKENS = 1_500_000;

const REVIEW_ISSUES_PATH = `${WORKSPACE_REVIEW}/issues.json`;
const EXCLUDED_HOSTS = [
  "reddit.com",
  "youtube.com",
  "quora.com",
  "x.com",
  "twitter.com",
  "facebook.com",
  "tiktok.com",
  "ycharts.com",
  "macrotrends.net",
  "stocktwits.com",
];

const treeClaimInputSchema = z.object({
  text: z.string().trim().min(1).max(600),
  sourceIds: z.array(z.string().trim().min(1)).min(1).max(6),
});

const treeSourceInputSchema = z.object({
  id: z.string().trim().min(1).max(40),
  url: z.string().url().max(2000).startsWith("https://").refine(s => {
    try { const url = new URL(s); return !url.username && !url.password; } catch { return false; }
  }),
  title: z.string().trim().min(1).max(300),
  text: z.string().trim().min(20),
  publishedAt: z.string().max(40).nullable().optional(),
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
  sources: z.array(treeSourceInputSchema).max(PURE_PI_TREE_BUDGET.searches + PURE_PI_TREE_BUDGET.reads).optional().default([]),
  nodes: z.array(treeNodeInputSchema).min(1).max(TREE_LIMITS.nodes),
});

export const PURE_PI_TREE_SYSTEM = `You are an autonomous business-structure researcher running inside a persistent DO SQLite Workspace with an isolated V8 JavaScript runtime (codemode).

Available tools:
- Workspace file tools: read, write, edit, ls, find, grep.
- exec: runs an async ESM function inside the Dynamic Worker runtime with:
  - codemode:web (search, read for non-SEC company product/pricing pages up to budget)
  - codemode:utils (round, safeDiv, pctChange, parseCsv)
  - codemode:spontra (verify() to deterministically validate /workspace/out/tree.json)

Rules:
1. Read /workspace/CONTRACT.md and /workspace/in/* first. Use /workspace/in/annual-report-section.md ("own-section") for the provided filing passage; SEC EDGAR URLs outside pinned filings are blocked on the web proxy. Do not redefine own-section. Each anchor must name the node and its parent or business in the same passage.
2. A product must have a proper name. Every non-disclosed node (flowNodeId == null) MUST include a word-for-word verbatim anchor (<= ${TREE_LIMITS.anchor} chars) present in its cited source(s).
3. No dollar amounts, percentages, or growth rates in gloss, summary, or revenue descriptions.
4. Always run codemode:spontra.verify() inside exec and resolve all issues before ending your turn.`;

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
${spec.section ? `- \`/workspace/in/annual-report-section.md\`: pre-loaded passage from the company filing (\`sourceId="own-section"\`).\n` : ""}
### Controlled Web Research (\`codemode:web\`)
- \`import * as web from "codemode:web"\` -> \`await web.search(query)\`, \`await web.read(hitId)\`
- SEC hosts and forum aggregators are blocked; use \`/workspace/in/\` for SEC filings.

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
      "gloss": "Short descriptor",
      "kind": "line",
      "anchor": null,
      "summary": null,
      "revenue": [{ "type": "subscription", "label": "Per-seat", "text": "Billed monthly per user.", "sourceIds": ["own-section"] }]
    }
  ]
}
\`\`\`
Rules:
- A product must have a proper name. Every non-disclosed node (\`flowNodeId == null\`) MUST carry a verbatim \`anchor.text\` (max ${TREE_LIMITS.anchor} chars) copied word-for-word from ONE cited source. Include both the node and its parent or business. When the filing lists products after an introduction, join the verbatim introduction and the verbatim item with an ellipsis (…). Use null for flowNodeId unless it is a disclosed child listed above.
- Max depth = ${TREE_LIMITS.depth}. No dollar/percentage/growth figures in \`gloss\`, \`summary\`, or \`revenue\`.

## 3. Verification
Call \`spontra.verify()\` inside \`exec\` before stopping. Validation failures are written to \`${REVIEW_ISSUES_PATH}\`.
`;
}

export function buildTreeWorkspaceFiles(spec: TreeSpec): WorkspaceFile[] {
  const files: WorkspaceFile[] = [
    {
      path: "/workspace/CONTRACT.md",
      content: buildTreeContractMarkdown(spec),
      readOnly: true,
    },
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
  return files;
}

export type TreeVerifyResult = {
  ok: boolean;
  errors: string[];
  state?: TreeState;
};

async function persistTreeIssues(workspace: ComputerWorkspaceLike, errors: string[]): Promise<TreeVerifyResult> {
  await writeWorkspaceFile(
    workspace.fs,
    REVIEW_ISSUES_PATH,
    JSON.stringify({ ok: false, errors: errors.slice(0, 25), at: new Date().toISOString() }, null, 2),
  ).catch(() => undefined);
  return { ok: false, errors };
}

/**
 * Deterministic verification of `/workspace/out/tree.json` returning an assembled `TreeState`.
 */
export async function verifyTreeDeliverables(
  workspace: ComputerWorkspaceLike,
  spec: TreeSpec,
  options?: { webState?: WorkspaceWebState },
): Promise<TreeVerifyResult> {
  const raw = await readWorkspaceTextOptional(workspace.fs, `${WORKSPACE_OUT}/tree.json`);
  if (!raw) {
    return persistTreeIssues(workspace, [`Missing ${WORKSPACE_OUT}/tree.json`]);
  }

  let parsed: z.infer<typeof treeOutputSchema>;
  try {
    parsed = treeOutputSchema.parse(JSON.parse(raw));
  } catch (err) {
    return persistTreeIssues(workspace, [`Invalid out/tree.json: ${err instanceof Error ? err.message : String(err)}`]);
  }

  const errors: string[] = [];
  const sourceById = new Map<
    string,
    { id: string; url: string; title: string; kind: "sec" | "web"; publishedAt: string | null; text: string; own?: boolean }
  >();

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

  const fetchedPages = options?.webState ? Object.values(options.webState.fetched) : null;
  for (const s of parsed.sources) {
    if (s.id === "own-section" || sourceById.has(s.id)) {
      errors.push(`Source "${s.id}" is reserved or duplicated. Cite own-section directly without redefining it.`);
      continue;
    }
    if (isSecUrl(s.url)) {
      errors.push(`Source "${s.id}": use own-section for SEC text, without adding it to sources`);
      continue;
    }
    if (!isSecUrl(s.url) && isExcludedUrl(s.url)) {
      errors.push(`Source "${s.id}": excluded forum/quote host ${s.url}`);
      continue;
    }
    if (fetchedPages && !isSecUrl(s.url)) {
      const matchedPage = fetchedPages.find(
        (p) => p.url === s.url && s.text.split(/\n\n+/).filter(Boolean).every((part) => p.text.includes(part)),
      );
      if (!matchedPage) {
        errors.push(`Source "${s.id}": web text must be copied verbatim from a codemode:web.read() fetched page (${s.url})`);
        continue;
      }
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

  if (parsed.rootSummary) {
    const clean = withoutCitations(parsed.rootSummary.text);
    if (!plainText(clean, TREE_LIMITS.summary)) {
      errors.push(`rootSummary must be <= ${TREE_LIMITS.summary} chars with no amounts or percentages`);
    }
    if (parsed.rootSummary.sourceIds.some((sid) => !sourceById.has(sid))) {
      errors.push(`rootSummary cites unknown sourceId`);
    }
  }

  const byId = new Map<string, (typeof parsed.nodes)[number]>();
  for (const n of parsed.nodes) {
    if (byId.has(n.id)) {
      errors.push(`Duplicate node id "${n.id}" in out/tree.json`);
    } else {
      byId.set(n.id, n);
    }
  }
  const childCounts = new Map<string | null, number>();
  for (const n of parsed.nodes) {
    childCounts.set(n.parentId ?? null, (childCounts.get(n.parentId ?? null) ?? 0) + 1);
  }
  for (const [parentId, count] of childCounts) {
    if (count > TREE_LIMITS.children) {
      errors.push(`Parent "${parentId ?? "root"}" has ${count} children (max ${TREE_LIMITS.children})`);
    }
  }
  const roots = branchAncestors(spec.business, spec.companyName, spec.single);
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

  const normalizedNameMap = new Map(
    parsed.nodes.map((n) => [n.id, n.flowNodeId ? businessHint(n.flowNodeId, n.name) : n.name]),
  );

  for (const node of parsed.nodes) {
    if (parsed.nodes.filter(n => n.parentId === node.parentId).length > TREE_LIMITS.children) {
      errors.push(`Too many children under ${node.parentId ?? "root"}.`);
    }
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
    if (node.flowNodeId && !spec.business.children.some(child => child.flowNodeId === node.flowNodeId && child.name === node.name)) {
      errors.push("Unknown disclosed segment or changed name: "+node.flowNodeId);
    }
    if (!node.flowNodeId) {
      const normalizedName = compactName(node.name);
      if (!normalizedName || normalizedName.length < 2) {
        errors.push(`Node "${node.id}": invalid name "${node.name}"`);
      }
      if (!node.anchor) {
        errors.push(`Node "${node.id}" (${node.name}) requires a verbatim anchor`);
      } else {
        if (node.anchor.text.length > TREE_LIMITS.anchor) {
          errors.push(`Node "${node.id}": anchor exceeds ${TREE_LIMITS.anchor} characters`);
        }
        const passage = node.anchor.text;
        const citations = node.anchor.sourceIds.map(id => sourceById.get(id));
        const source = citations.find(s => s && !quoteProblem(passage, s.text));
        if (!source || citations.some(s => !s)) {
          errors.push(`Node "${node.id}" (${node.name}) anchor rejected: copy the entire quote from a single registered source.`);
          continue;
        }
        const parents = [...roots];
        let parent = node.parentId;
        for (let depth = 0; parent && depth < TREE_LIMITS.depth; depth++) {
          const p = byId.get(parent);
          if (!p) break;
          parents.push(p.name, ...(p.flowNodeId ? [] : lineAliases(p.name)));
          parent = p.parentId;
        }
        const nodeName = normalizedNameMap.get(node.id) ?? node.name;
        if (!namedIn(nodeName, passage) || !namesAncestor(nodeName, parents, passage, source.own ? issuerNames(spec.companyName) : [])) {
          errors.push(`Node "${node.id}": the passage must name "${nodeName}" and a parent (${parents.join(", ")}). For a list use its exact opening sentence, then … and the exact item.`);
        }
        if (node.kind === "product" && !properName(nodeName)) errors.push(`Node "${node.id}": use the product's proper name, or classify a generic product line as line.`);
        node.anchor.sourceIds = [source.id];
      }
    }
  }

  if (errors.length) {
    return persistTreeIssues(workspace, errors);
  }

  const st: TreeState = {
    drafts: parsed.nodes.map((n) => ({
      id: n.id,
      parentId: n.parentId,
      name: n.flowNodeId ? businessHint(n.flowNodeId, n.name) : n.name,
      gloss: n.gloss ?? null,
      kind: n.kind,
      flowNodeId: n.flowNodeId ?? null,
      summary: n.summary ? ({ text: withoutCitations(n.summary.text), sourceIds: n.summary.sourceIds } as TreeClaim) : null,
      anchor: n.anchor ? ({ text: n.anchor.text, sourceIds: n.anchor.sourceIds } as TreeClaim) : null,
      revenue: n.revenue.map((r) => ({ ...r, text: withoutCitations(r.text) }) as TreeRevenueModel),
    })),
    rootSummary: parsed.rootSummary
      ? { text: withoutCitations(parsed.rootSummary.text), sourceIds: parsed.rootSummary.sourceIds }
      : null,
    counter: parsed.nodes.length,
    used: {
      searches: options?.webState?.used.searches ?? 0,
      reads: options?.webState?.used.webReads ?? 0,
    },
    refused: new Map(),
    refusedFinish: false,
    askedDepth: false,
    turn: 0,
    finished: true,
    list: [...sourceById.values()].map((s) => ({
      id: s.id,
      url: s.url,
      title: s.title,
      kind: s.kind,
      publishedAt: s.publishedAt,
      own: Boolean(s.own),
      text: s.text,
      read: true,
      snippet: "",
    })),
  };

  await writeWorkspaceFile(
    workspace.fs,
    REVIEW_ISSUES_PATH,
    JSON.stringify({ ok: true, errors: [], checkedAt: new Date().toISOString() }, null, 2),
  ).catch(() => undefined);

  return { ok: true, errors: [], state: st };
}

/**
 * Pure single-agent PiHarness loader for Business Structure Tree (`treePiLoader`).
 */
export async function treePiLoader(
  spec: TreeSpec,
  env: AnalysisEnv,
  loaderOptions?: { skipWorkspaceFiles?: boolean },
): Promise<PiAgentSpec<TreeState>> {
  const { effectiveProviderFor, modelFor, reasoningFor } = await import("../../../../ai/config.ts");
  const { openTree } = await import("./agent.ts");
  const operationId = `${spec.runId ?? spec.fingerprint.slice(0, 16)}:tree-b${spec.index + 1}`;
  const webState: WorkspaceWebState = emptyWorkspaceWebState();
  const initialState = openTree(spec);

  return {
    kind: "tree",
    hostState: { web: webState },
    phase: `tree-b${spec.index + 1}`,
    label: `${spec.ticker} · ${spec.business.name} Tree`,
    providerId: effectiveProviderFor(env, "tree"),
    model: modelFor(env, "tree"),
    effort: reasoningFor(env, "tree"),
    maxTurns: PURE_PI_TREE_BUDGET.turns,
    wallMs: 60 * 60_000,
    maxTokens: TREE_MAX_TOKENS,
    systemPrompt: PURE_PI_TREE_SYSTEM,
    workspaceFiles: loaderOptions?.skipWorkspaceFiles ? [] : buildTreeWorkspaceFiles(spec),
    enableExec: true,
    bailoutHint: "finish with only verified disclosed/anchored nodes in /workspace/out/tree.json.",
    ledger: {
      kind: "tree",
      ticker: spec.ticker,
      ...(spec.runId ? { runId: spec.runId } : {}),
    },
    hostModules: (workspace): HostModuleDispatch => ({
      web: createWebHostModule(
        env,
        {
          operationId,
          mode: "company",
          ticker: spec.ticker,
          maxSearches: PURE_PI_TREE_BUDGET.searches,
          maxWebReads: PURE_PI_TREE_BUDGET.reads,
        },
        webState,
      ),
      spontra: {
        verify: async () => { const {ok,errors} = await verifyTreeDeliverables(workspace,spec,{webState}); return {ok,errors}; },
      },
    }),
    validateBeforeFinish: async (workspace) => {
      const check = await verifyTreeDeliverables(workspace, spec, { webState });
      if (check.ok) return { ok: true };
      return {
        ok: false,
        feedback: `Business tree failed verification (saved to ${REVIEW_ISSUES_PATH}):\n${check.errors
          .slice(0, 10)
          .map((e) => `- ${e}`)
          .join("\n")}\nFix /workspace/out/tree.json and re-run codemode:spontra.verify().`,
      };
    },
    finalize: async ({ workspace }) => {
      const verified = await verifyTreeDeliverables(workspace, spec, { webState });
      const st = verified.ok && verified.state ? verified.state : initialState;
      return {
        output: st,
        state: st,
        ok: verified.ok,
      };
    },
  };
}
