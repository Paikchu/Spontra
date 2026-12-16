import { z } from "zod";
import {
  WORKSPACE_OUT,
  WORKSPACE_REVIEW,
  createWebHostModule,
  emptyWorkspaceWebState,
  pathExists,
  readWorkspaceTextOptional,
  verifyWorkspaceComputations,
  writeWorkspaceFile,
  type ComputerWorkspaceLike,
  type WorkspaceFile,
  type WorkspaceWebState,
} from "../../../ai/computer/index.ts";
import type { HostModuleDispatch } from "../../../ai/computer/workspace.ts";
import type { PiAgentSpec } from "../../../ai/pi/runtime.ts";
import { exportMaterialWorkspaceFiles } from "../../../foundation/filing-material/export.ts";
import { isSecUrl } from "../../../foundation/sec-archive/sec-sources.ts";
import { sha256 } from "../../../lib/sha256.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { PublicResearchDraft, ResearchReview, SourceSnapshot } from "./contract.ts";
import type { MarketResearchStrategies, MarketResearchStrategy, PublicResearchSessionSpec } from "./engine.ts";
import { publicSourceRevision } from "./evidence.ts";
import { validatePublicResearchDraft } from "./runtime.ts";
import { publicResearchDraftSchema } from "./schema.ts";

const REVIEW_ISSUES_PATH = `${WORKSPACE_REVIEW}/issues.json`;
const PI_VERSION = "public-research.pi.v1";
const dayStamp = (s: string) => (s.includes("T") ? s : `${s.slice(0, 10)}T00:00:00.000Z`);

export type PublicResearchPiState = {
  sources: SourceSnapshot[];
  notes: { conclusions: string[]; gaps: string[]; sources: SourceSnapshot[] } | null;
  draft: PublicResearchDraft | null;
  review: { approved: boolean; claimChecks: ResearchReview["claimChecks"]; issues: string[] } | null;
  submitted: boolean;
};

const rawSourceInputSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/).optional(),
  url: z.string().url().startsWith("https://"),
  title: z.string().trim().min(1),
  excerpt: z.string().trim().min(20).max(20_000),
  locator: z.string().trim().min(1),
  publishedAt: z.string().datetime({ offset: true }),
  periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

const notesOutputSchema = z.object({
  conclusions: z.array(z.string().trim().min(1)).min(1),
  gaps: z.array(z.string()),
});

const reviewOutputSchema = z.object({
  approved: z.boolean(),
  claimChecks: z.array(
    z.object({
      claimId: z.string().trim().min(1),
      supported: z.boolean(),
      notes: z.string().trim().min(1),
    }),
  ),
  issues: z.array(z.string()),
});

const draftBodySchema = publicResearchDraftSchema.omit({
  schemaVersion: true,
  reportId: true,
  type: true,
  language: true,
  scope: true,
  asOf: true,
  generatedAt: true,
  inputFingerprint: true,
  modelVersion: true,
  promptVersion: true,
  toolVersion: true,
  authorRunId: true,
  sources: true,
});

export const PURE_PI_PUBLIC_RESEARCH_SYSTEM = `You are a single autonomous public fundamental research analyst operating inside a persistent DO SQLite Workspace with an isolated V8 JavaScript runtime (codemode).

Available tools:
- Workspace file tools: read, write, edit, ls, find, grep.
- exec: runs an async ESM function inside the Dynamic Worker runtime with:
  - codemode:web (search, read for approved domains only; enforces asOf cutoff and search/read quotas)
  - codemode:utils (round, safeDiv, pctChange, bpsDiff, cagr, parseCsv)
  - codemode:spontra (verify() to validate /workspace/out/* deliverables, previewStage(stageSpec) when applicable)

Rules:
1. Read /workspace/CONTRACT.md and /workspace/in/* first. Distinguish observed facts, assumptions, and scenarios; never invent numbers.
2. Fetch new sources via web.read and copy exact excerpts, with every observed value present in its cited excerpt. Source availability (publishedAt & periodEnd) MUST not exceed asOf; URLs in out/sources.json MUST belong to allowedDomains.
3. Always write /workspace/out/draft.json, /workspace/out/review.json (checking every claim in draft.json once), and /workspace/out/sources.json when adding new excerpts.
4. For macro runs with stageSpec, run codemode:spontra.previewStage(stageSpec) until ok=true, then run codemode:spontra.verify() inside exec before ending your turn.`;

function withinDomain(uri: string, domains: readonly string[]): boolean {
  try {
    const host = new URL(uri).hostname.toLowerCase();
    return domains.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

export function buildPublicResearchContractMarkdown(
  spec: PublicResearchSessionSpec,
  strategy: Pick<MarketResearchStrategy, "domainDirective" | "reviewerNote">,
): string {
  const { run } = spec;
  return `# Public Market Research Deliverable Contract (Single-Agent Pure Pi)

Report ID: \`${run.reportId}\` · Type: \`${run.type}\` · Language: \`${run.language}\` · \`asOf=${run.asOf}\`
Allowed Primary Domains: \`${run.allowedDomains.join(", ")}\`

## Directive
${strategy.domainDirective}

## Independent Self-Review Standard
${strategy.reviewerNote}

## 1. Read-Only Inputs (\`/workspace/in/\`)
- \`/workspace/in/run.json\`: question, scope, dependencies, \`allowedDomains\`, \`asOf\`, \`frozenExtra\`.
- \`/workspace/in/sources.json\`: pre-registered \`SourceSnapshot\` records.
- \`/workspace/in/frozen-context.json\`: frozen upstream public research claims & observations.
- \`/workspace/in/seed-sources.json\`: curated primary source URLs.
${run.frozenFilings.length ? "- `/workspace/in/filings/{i}/`: prepared frozen SEC filing materials (`manifest.json`, `slices/*.txt`, `tables/*.csv`).\n" : ""}${
    spec.draft ? "- `/workspace/in/draft.json` & `/workspace/in/notes.json`: enrichment baseline draft and prior evidence notes.\n" : ""
  }${spec.previousReview ? "- `/workspace/in/previous-review.json`: prior review issues to resolve.\n" : ""}
## 2. Host Modules inside \`exec\`
- \`import * as web from "codemode:web"\` -> \`await web.search(query)\`, \`await web.read(hitId)\` (enforces \`allowedDomains\`, \`asOf\`, and session quotas).
- \`import * as utils from "codemode:utils"\` -> financial & CSV helpers.
- \`import * as spontra from "codemode:spontra"\`:
  - \`await spontra.previewStage(stageSpec)\` (for macro \`stageSpec\`).
  - \`await spontra.verify()\` -> deterministically validates all \`/workspace/out/\` deliverables.

## 3. Required Deliverables (\`/workspace/out/\`)
- \`/workspace/out/sources.json\`: JSON array of new verbatim sources \`{ id?, url, title, excerpt (>=20 chars), locator, publishedAt (ISO), periodStart (YYYY-MM-DD), periodEnd (YYYY-MM-DD) }\`.
- \`/workspace/out/draft.json\`: complete draft matching \`publicResearchDraftSchema\`. Every \`claim.sourceIds\` must cite registered \`in/sources.json\` or \`out/sources.json\`.
- \`/workspace/out/review.json\`: \`{ "approved": true|false, "claimChecks": [{ "claimId", "supported", "notes" }], "issues": [...] }\` verifying EVERY claim in \`out/draft.json\` once against primary sources.
- Optional \`/workspace/out/notes.json\` (\`{ "conclusions": [...], "gaps": [...] }\`) and optional \`/workspace/out/calc.js\` + \`/workspace/out/computations.json\`.

## 4. Verification
Run \`spontra.verify()\` inside \`exec\` before stopping. Failures are saved to \`${REVIEW_ISSUES_PATH}\`.
`;
}

export function buildPublicResearchWorkspaceFiles(deps: {
  spec: PublicResearchSessionSpec;
  strategy: Pick<MarketResearchStrategy, "domainDirective" | "reviewerNote">;
  sources: readonly SourceSnapshot[];
  extraFiles?: readonly WorkspaceFile[];
}): WorkspaceFile[] {
  const { spec, strategy, sources, extraFiles } = deps;
  const { run } = spec;
  const files: WorkspaceFile[] = [
    {
      path: "/workspace/CONTRACT.md",
      content: buildPublicResearchContractMarkdown(spec, strategy),
      readOnly: true,
    },
    {
      path: "/workspace/in/run.json",
      content: JSON.stringify(
        {
          reportId: run.reportId,
          runId: run.runId,
          type: run.type,
          language: run.language,
          scope: run.scope,
          asOf: run.asOf,
          question: run.question,
          allowedDomains: run.allowedDomains,
          dependencies: run.dependencies,
          sourceUrls: run.sourceUrls,
          frozenFilings: run.frozenFilings,
          frozenExtra: run.frozenExtra ?? null,
          enrichment: run.enrichment ?? null,
        },
        null,
        2,
      ),
      readOnly: true,
    },
    { path: "/workspace/in/sources.json", content: JSON.stringify(sources, null, 2), readOnly: true },
    { path: "/workspace/in/frozen-context.json", content: JSON.stringify(run.frozenContext, null, 2), readOnly: true },
    { path: "/workspace/in/seed-sources.json", content: JSON.stringify(run.sourceUrls, null, 2), readOnly: true },
  ];
  if (spec.notes) {
    files.push({ path: "/workspace/in/notes.json", content: JSON.stringify(spec.notes, null, 2), readOnly: true });
  }
  if (spec.draft) {
    files.push({ path: "/workspace/in/draft.json", content: JSON.stringify(spec.draft, null, 2), readOnly: true });
  }
  if (spec.previousReview) {
    files.push({
      path: "/workspace/in/previous-review.json",
      content: JSON.stringify(spec.previousReview, null, 2),
      readOnly: true,
    });
  }
  if (extraFiles?.length) files.push(...extraFiles);
  return files;
}

export type PublicResearchVerifyResult = {
  ok: boolean;
  errors: string[];
  state?: PublicResearchPiState;
};

async function persistResearchIssues(workspace: ComputerWorkspaceLike, errors: string[]): Promise<PublicResearchVerifyResult> {
  await writeWorkspaceFile(
    workspace.fs,
    REVIEW_ISSUES_PATH,
    JSON.stringify({ ok: false, errors: errors.slice(0, 25), at: new Date().toISOString() }, null, 2),
  ).catch(() => undefined);
  return { ok: false, errors };
}

/**
 * Deterministic verification of single-agent Public Research deliverables (`/workspace/out/{sources,notes,calc.mjs,draft,review}.json`).
 */
export async function verifyPublicResearchDeliverables(
  workspace: ComputerWorkspaceLike,
  options: {
    spec: PublicResearchSessionSpec;
    strategy: Pick<MarketResearchStrategy, "validateDraft">;
    initialSources: readonly SourceSnapshot[];
    webState?: WorkspaceWebState;
    filingSourceRefs?: readonly string[];
    filingSourcesById?: ReadonlyMap<string, SourceSnapshot>;
    validateStageSpec?: (stageSpec: unknown, allSources: SourceSnapshot[], claimIds?: ReadonlySet<string>) => Promise<{ ok: boolean; errors?: string[] }>;
    nowIso?: string;
  },
): Promise<PublicResearchVerifyResult> {
  const { spec, strategy } = options;
  const { run } = spec;
  const nowIso = options.nowIso ?? new Date().toISOString();
  const sources: SourceSnapshot[] = [...options.initialSources];

  // 1. Optional new out/sources.json (domain + asOf cutoff strictly enforced)
  const rawSources = await readWorkspaceTextOptional(workspace.fs, `${WORKSPACE_OUT}/sources.json`);
  if (rawSources !== null) {
    let entries: z.infer<typeof rawSourceInputSchema>[];
    try {
      entries = z.array(rawSourceInputSchema).parse(JSON.parse(rawSources));
    } catch (err) {
      return persistResearchIssues(workspace, [`Invalid out/sources.json: ${err instanceof Error ? err.message : String(err)}`]);
    }
    const sourceErrors: string[] = [];
    for (const entry of entries) {
      if (!withinDomain(entry.url, run.allowedDomains)) {
        sourceErrors.push(`Source domain not in allowedDomains: ${entry.url}`);
        continue;
      }
      const pubMs = Date.parse(entry.publishedAt);
      const asOfMs = Date.parse(run.asOf);
      if (!Number.isFinite(pubMs) || pubMs > asOfMs) {
        sourceErrors.push(`Source ${entry.url} publishedAt (${entry.publishedAt}) exceeds asOf (${run.asOf})`);
        continue;
      }
      if (entry.periodEnd > run.asOf.slice(0, 10)) {
        sourceErrors.push(`Source ${entry.url} periodEnd (${entry.periodEnd}) exceeds asOf (${run.asOf.slice(0, 10)})`);
        continue;
      }
      const normalizedPub = new Date(pubMs).toISOString();
      const contentHash = await sha256(entry.excerpt);
      const page = Object.values(options.webState?.fetched ?? {}).find(p => p.url === entry.url &&
        entry.excerpt.split(/\n\n+/).filter(Boolean).every(part => p.text.includes(part)));
      const mountedFilingMatch =
        entry.id && options.filingSourcesById?.has(entry.id)
          ? options.filingSourcesById.get(entry.id)
          : undefined;
      const inMountedFiling = Boolean(
        mountedFilingMatch &&
          (mountedFilingMatch.uri === entry.url || isSecUrl(entry.url)),
      );
      if (
        options.webState &&
        !page &&
        !inMountedFiling &&
        !sources.some(s => s.uri === entry.url && s.excerpt === entry.excerpt && s.id === entry.id)
      ) {
        sourceErrors.push("Use web.read and quote exact archived text for "+entry.url);
        continue;
      }
      const revision = page?.sha256 ?? await publicSourceRevision(entry.excerpt);
      const id = entry.id ?? `s${(await sha256(`${entry.url}:${revision}`)).slice(0, 24)}`;
      if (sources.some(s => s.id === id && (s.excerpt !== entry.excerpt || s.uri !== entry.url))) {
        sourceErrors.push("Duplicate ID with conflicting evidence: "+id);
        continue;
      }
      if (!sources.some((s) => s.id === id)) {
        sources.push({
          id,
          canonicalId: entry.url,
          uri: entry.url,
          title: entry.title,
          locator: entry.locator,
          excerpt: entry.excerpt,
          contentHash,
          revision,
          publishedAt: normalizedPub,
          availableAt: normalizedPub,
          collectedAt: nowIso,
          observationPeriod: { start: entry.periodStart, end: entry.periodEnd },
          usage: "public",
          authorization: "Public primary disclosure; quoted for attributed research. No redistribution of licensed datasets.",
        });
      }
    }
    if (sourceErrors.length) return persistResearchIssues(workspace, sourceErrors);
  }

  // 2. Optional deterministic calc.js / calc.mjs + computations.json
  const hasCalc =
    (await pathExists(workspace.fs, `${WORKSPACE_OUT}/calc.js`)) ||
    (await pathExists(workspace.fs, `${WORKSPACE_OUT}/calc.mjs`)) ||
    (await pathExists(workspace.fs, `${WORKSPACE_OUT}/computations.json`));
  if (hasCalc) {
    const validRefs = new Set<string>([
      ...sources.map((s) => s.id),
      ...run.frozenContext.flatMap((ctx) => ctx.sources.map((s) => s.id)),
      ...run.frozenFilings.map((f) => f.accession),
      ...(options.filingSourceRefs ?? []),
    ]);
    const reexec = await verifyWorkspaceComputations(workspace, { validSourceRefs: validRefs, persistVerified: false });
    if (!reexec.ok) return persistResearchIssues(workspace, reexec.errors);
  }

  // 3. Optional out/notes.json
  let notes: PublicResearchPiState["notes"] = null;
  const rawNotes = await readWorkspaceTextOptional(workspace.fs, `${WORKSPACE_OUT}/notes.json`);
  if (rawNotes !== null) {
    try {
      const parsedNotes = notesOutputSchema.parse(JSON.parse(rawNotes));
      notes = { ...parsedNotes, sources };
    } catch (err) {
      return persistResearchIssues(workspace, [`Invalid out/notes.json: ${err instanceof Error ? err.message : String(err)}`]);
    }
  } else if (spec.notes?.length) {
    notes = {
      conclusions: spec.notes.flatMap((n) => n.conclusions),
      gaps: spec.notes.flatMap((n) => n.gaps),
      sources,
    };
  }

  // 4. Required out/draft.json
  const rawDraft = await readWorkspaceTextOptional(workspace.fs, `${WORKSPACE_OUT}/draft.json`);
  if (!rawDraft) {
    return persistResearchIssues(workspace, [`Missing ${WORKSPACE_OUT}/draft.json`]);
  }
  let draft: PublicResearchDraft;
  try {
    const parsedBody = draftBodySchema.parse(JSON.parse(rawDraft));
    draft = {
      ...parsedBody,
      schemaVersion: "public-research.v1",
      reportId: run.reportId,
      type: run.type,
      language: run.language,
      scope: run.scope,
      asOf: run.asOf,
      generatedAt: nowIso,
      inputFingerprint: run.inputFingerprint,
      modelVersion: run.model,
      promptVersion: PI_VERSION,
      toolVersion: PI_VERSION,
      authorRunId: run.runId,
      sources,
    };
    if (run.enrichment && spec.draft) {
      if (
        spec.draft.claims.some((c) => !draft.claims.some((n) => n.id === c.id)) ||
        spec.draft.observations.some((o) => !draft.observations.some((n) => n.id === o.id))
      ) {
        return persistResearchIssues(workspace, ["Enrichment must retain original claim and observation IDs."]);
      }
    }
    for (const observation of parsedBody.observations) {
      if (observation.sourceId && !sources.some(s => s.id === observation.sourceId)) {
        const mounted = options.filingSourcesById?.get(observation.sourceId);
        if (mounted) sources.push(mounted);
      }
    }
    for (const claim of parsedBody.claims) {
      for (const sid of claim.sourceIds) {
        if (!sources.some(s => s.id === sid)) {
          const mounted = options.filingSourcesById?.get(sid);
          if (mounted) sources.push(mounted);
        }
      }
    }
    for (const observation of draft.observations) {
      if (observation.status !== "observed" || observation.value === null) continue;
      const source = sources.find(s => s.id === observation.sourceId);
      const text = source?.excerpt.replaceAll(",", "").replaceAll("−","-") ?? "";
      const numbers = observation.unit === "percent" && /%|\bpercent\b/i.test(text)
        ? text.match(/[+-]?\d+(?:\.\d+)?(?=\s*(?:%|percent\b))/gi) ?? []
        : text.match(/[+-]?\d+(?:\.\d+)?/g) ?? [];
      if (!numbers.some(n => Number(n) === observation.value)) {
        return persistResearchIssues(workspace, ["Observed value must occur in its original excerpt: "+observation.id]);
      }
    }
    for (const dep of draft.dependencies) {
      if (!run.dependencies.some((f) => f.reportId === dep.reportId && f.version === dep.version && f.claimId === dep.claimId)) {
        return persistResearchIssues(workspace, [`Dependency ${dep.reportId}:${dep.claimId} must reference a frozen upstream claim.`]);
      }
    }
    for (const c of draft.claims) {
      if (c.sourceIds.some((id) => !sources.some((s) => s.id === id))) {
        return persistResearchIssues(workspace, [`Unknown sourceId in claim ${c.id}`]);
      }
      if (c.kind !== "fact" && (!c.premiseClaimIds.length || !c.assumptions.length)) {
        return persistResearchIssues(workspace, [`Inference/scenario ${c.id} requires premiseClaimIds and assumptions.`]);
      }
    }
    if (options.validateStageSpec && draft.stageSpec !== undefined) {
      const claimIdSet = new Set(draft.claims.map((c) => c.id));
      const stageCheck = await options.validateStageSpec(draft.stageSpec, sources, claimIdSet);
      if (!stageCheck.ok) {
        return persistResearchIssues(workspace, stageCheck.errors ?? ["Invalid draft.stageSpec"]);
      }
    }
    strategy.validateDraft?.(draft);
    validatePublicResearchDraft(draft, nowIso);
  } catch (err) {
    return persistResearchIssues(workspace, [`Invalid out/draft.json: ${err instanceof Error ? err.message : String(err)}`]);
  }

  // 5. Required out/review.json
  const rawReview = await readWorkspaceTextOptional(workspace.fs, `${WORKSPACE_OUT}/review.json`);
  if (!rawReview) {
    return persistResearchIssues(workspace, [`Missing ${WORKSPACE_OUT}/review.json`]);
  }
  let review: NonNullable<PublicResearchPiState["review"]>;
  try {
    review = reviewOutputSchema.parse(JSON.parse(rawReview));
  } catch (err) {
    return persistResearchIssues(workspace, [`Invalid out/review.json: ${err instanceof Error ? err.message : String(err)}`]);
  }
  const claimIds = draft.claims.map((c) => c.id);
  if (
    review.claimChecks.length !== claimIds.length ||
    claimIds.some((id) => review.claimChecks.filter((c) => c.claimId === id).length !== 1)
  ) {
    return persistResearchIssues(workspace, ["out/review.json must check each claim in out/draft.json exactly once."]);
  }
  if (review.approved && (review.issues.length || review.claimChecks.some((c) => !c.supported))) {
    return persistResearchIssues(workspace, ["out/review.json approval contradicts unresolved issues or unsupported claims."]);
  }

  await writeWorkspaceFile(
    workspace.fs,
    REVIEW_ISSUES_PATH,
    JSON.stringify({ ok: true, errors: [], checkedAt: new Date().toISOString() }, null, 2),
  ).catch(() => undefined);

  return {
    ok: true,
    errors: [],
    state: { sources, notes, draft, review, submitted: true },
  };
}

/**
 * Pure single-agent PiHarness loader for Public Market Research (Macro, Industry, Capital-Flow).
 */
export function createPublicResearchPiLoader(strategies: MarketResearchStrategies) {
  return async function publicResearchPiLoader(
    spec: PublicResearchSessionSpec,
    env: AnalysisEnv,
    loaderOptions?: { skipWorkspaceFiles?: boolean },
  ): Promise<PiAgentSpec<PublicResearchPiState>> {
    const [{ effectiveProviderFor }, { readMaterialSnapshot }, { withSourceReadings }] = await Promise.all([
      import("../../../ai/config.ts"),
      import("../../../foundation/filing-material/index.ts"),
      import("../../../foundation/filing-material/original.ts"),
    ]);

    const { run } = spec;
    const strategy = strategies[run.type];
    const sources: SourceSnapshot[] = [];
    for (const incoming of (spec.notes ?? [])
      .flatMap((n) => n.sources)
      .concat(spec.draft?.sources ?? [], run.frozenContext.flatMap((ctx) => ctx.sources))) {
      const held = sources.find((s) => s.id === incoming.id);
      if (!held) sources.push({ ...incoming });
      else if (!held.excerpt.includes(incoming.excerpt)) {
        held.excerpt += `\n\n${incoming.excerpt}`;
        held.locator += `; ${incoming.locator}`;
        held.contentHash = await sha256(held.excerpt);
        held.observationPeriod.start = [held.observationPeriod.start, incoming.observationPeriod.start].sort()[0]!;
        held.observationPeriod.end = [held.observationPeriod.end, incoming.observationPeriod.end].sort().at(-1)!;
      }
    }

    const extraFiles: WorkspaceFile[] = [];
    const filingSourceRefs: string[] = [];
    const filingSourcesById = new Map<string, SourceSnapshot>();
    if (strategy.workspaceFiles && !loaderOptions?.skipWorkspaceFiles) {
      extraFiles.push(...(await strategy.workspaceFiles({ env, run })));
    }
    for (const [idx, ref] of run.frozenFilings.entries()) {
      const snapshot = await readMaterialSnapshot(env, ref).catch(() => null);
      if (!snapshot) continue;
      const exported = exportMaterialWorkspaceFiles(await withSourceReadings(env, snapshot), { prefix: `/workspace/in/filings/${idx + 1}` });
      if (!loaderOptions?.skipWorkspaceFiles) extraFiles.push(...exported.files);
      filingSourceRefs.push(...exported.validSourceRefs);
      const filedIso = dayStamp(snapshot.filing.filedAt || run.asOf);
      const periodEnd = (snapshot.filing.reportDate || snapshot.filing.filedAt || run.asOf).slice(0, 10);
      for (const [srcId, entry] of Object.entries(exported.sourceProvenance)) {
        if (filingSourcesById.has(srcId)) continue;
        const excerptText = `${entry.label}${entry.shown ? `: ${entry.shown}` : ""}${entry.period ? ` (${entry.period})` : ""}`.slice(0, 600);
        filingSourcesById.set(srcId, {
          id: srcId,
          canonicalId: entry.url,
          uri: entry.url,
          title: entry.filingLabel ?? `${snapshot.filing.form} (${snapshot.filing.filedAt})`,
          locator: entry.locator ?? srcId,
          excerpt: excerptText.length >= 20 ? excerptText : `${entry.label} [${srcId}] from SEC filing`,
          contentHash: await sha256(excerptText),
          revision: ref.version,
          publishedAt: filedIso,
          availableAt: filedIso,
          collectedAt: run.startedAt,
          observationPeriod: { start: periodEnd, end: periodEnd },
          usage: "public",
          authorization: "Public SEC filing disclosure anchored to EDGAR.",
        });
      }
    }

    const workspaceFiles = loaderOptions?.skipWorkspaceFiles
      ? []
      : buildPublicResearchWorkspaceFiles({ spec, strategy, sources, extraFiles });
    const budget = strategy.webBudget?.(run) ?? { searches: 5, webReads: 10 };
    const webState: WorkspaceWebState = emptyWorkspaceWebState();
    for (const seed of run.sourceUrls) {
      webState.hits.push({
        id: `h${webState.hits.length + 1}`,
        url: seed.url,
        title: seed.title,
        snippet: "Operator-selected primary source.",
        publishedAt: seed.publishedAt ?? null,
      });
    }

    const initialState: PublicResearchPiState = {
      sources: [...sources],
      notes: null,
      draft: null,
      review: null,
      submitted: false,
    };

    const runVerification = (workspace: ComputerWorkspaceLike) =>
      verifyPublicResearchDeliverables(workspace, {
        spec,
        strategy,
        initialSources: sources,
        webState,
        filingSourceRefs,
        filingSourcesById,
        validateStageSpec: strategy.validateStageSpec
          ? (stageSpec, allSources, claimIds) => strategy.validateStageSpec!({ env, run, stageSpec, sources: allSources, claimIds })
          : undefined,
      });

    return {
      kind: "public-research",
      phase: "single",
      label: `${run.reportId} · ${run.type} Research`,
      providerId: run.providerId ?? effectiveProviderFor(env, run.type),
      model: run.model,
      effort: run.effort,
      maxTurns: run.enrichment ? 45 : 65,
      wallMs: 45 * 60_000,
      systemPrompt: PURE_PI_PUBLIC_RESEARCH_SYSTEM,
      workspaceFiles,
      enableExec: true,
      hostState: { web: webState },
      maxTokens: run.maxTokens,
      strictBudget: true,
      ledger: { kind: "public-research", runId: run.runId },
      reserve: async () => {
        const row = await env.DB!
          .prepare(
            "UPDATE public_research_runs SET calls_reserved=calls_reserved+1,updated_at=? WHERE run_id=? AND state='running' AND calls_reserved<max_calls RETURNING calls_reserved",
          )
          .bind(new Date().toISOString(), run.runId)
          .first();
        return Boolean(row);
      },
      hostModules: (workspace): HostModuleDispatch => ({
        web: createWebHostModule(
          env,
          {
            operationId: `${run.runId}:single`,
            mode: "market",
            asOf: run.asOf,
            allowedDomains: run.allowedDomains,
            maxSearches: run.enrichment ? 0 : budget.searches,
            maxWebReads: run.enrichment ? 0 : budget.webReads,
          },
          webState,
        ),
        spontra: {
          previewStage: async (args) => {
            if (!strategy.validateStageSpec) return { ok: true };
            const mergedSources = [...sources];
            const rawOutSources = await readWorkspaceTextOptional(workspace.fs, `${WORKSPACE_OUT}/sources.json`);
            if (rawOutSources) {
              try {
                const parsedOut = z.array(rawSourceInputSchema).parse(JSON.parse(rawOutSources));
                for (const entry of parsedOut) {
                  const sid = entry.id ?? `s_preview_${entry.url}`;
                  if (!mergedSources.some((s) => s.id === sid)) {
                    mergedSources.push({
                      id: sid,
                      canonicalId: entry.url,
                      uri: entry.url,
                      title: entry.title,
                      locator: entry.locator,
                      excerpt: entry.excerpt,
                      contentHash: await sha256(entry.excerpt),
                      revision: await publicSourceRevision(entry.excerpt),
                      publishedAt: entry.publishedAt,
                      availableAt: entry.publishedAt,
                      collectedAt: run.startedAt,
                      observationPeriod: { start: entry.periodStart, end: entry.periodEnd },
                      usage: "public",
                      authorization: "Public primary disclosure.",
                    });
                  }
                }
              } catch {
                // Keep base sources if out/sources.json is mid-edit.
              }
            }
            let claimIds: Set<string> | undefined;
            const rawOutDraft = await readWorkspaceTextOptional(workspace.fs, `${WORKSPACE_OUT}/draft.json`);
            if (rawOutDraft) {
              try {
                const parsedDraft = JSON.parse(rawOutDraft) as { claims?: Array<{ id?: unknown }> };
                if (Array.isArray(parsedDraft.claims)) {
                  const ids = parsedDraft.claims.map((c) => c.id).filter((id): id is string => typeof id === "string");
                  if (ids.length) claimIds = new Set(ids);
                }
              } catch {
                // Ignore mid-edit draft JSON during preview.
              }
            }
            return strategy.validateStageSpec({ env, run, stageSpec: args[0], sources: mergedSources, claimIds });
          },
          verify: async () => { const {ok, errors} = await runVerification(workspace); return {ok, errors}; },
        },
      }),
      validateBeforeFinish: async (workspace) => {
        const check = await runVerification(workspace);
        if (check.ok) return { ok: true };
        return {
          ok: false,
          feedback: `Public research deliverables failed verification (saved to ${REVIEW_ISSUES_PATH}):\n${check.errors
            .slice(0, 10)
            .map((e) => `- ${e}`)
            .join("\n")}\nFix /workspace/out/* and re-run codemode:spontra.verify().`,
        };
      },
      finalize: async ({ workspace }) => {
        const verified = await runVerification(workspace);
        const st = verified.ok && verified.state ? verified.state : initialState;
        return {
          output: st,
          state: st,
          ok: verified.ok,
        };
      },
    };
  };
}
