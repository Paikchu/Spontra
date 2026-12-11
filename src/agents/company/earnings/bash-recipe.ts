import { z } from "zod";
import { createBashTool, FREEHAND_RUNTIME_PROMPT } from "../../../ai/sandbox/bash-tool.ts";
import type { SandboxComputationRecord, SandboxExecutor, SandboxWorkspaceFile, SandboxWorkspaceSpec } from "../../../ai/sandbox/contract.ts";
import { verifySandboxComputations } from "../../../ai/sandbox/reexec.ts";
import { WORKSPACE_OUT, WORKSPACE_REVIEW } from "../../../ai/sandbox/workspace.ts";
import type { PiLoaded, PiSessionTrace } from "../../../ai/pi/host.ts";
import type { TracePromptContext } from "../../../ai/runs/article-trace-contract.ts";
import type { AiUsageTraceRow } from "../../../ai/runs/article-trace.ts";
import { exportMaterialWorkspaceFiles } from "../../../foundation/filing-material/export.ts";
import type { MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";
import type {
  ArtifactDocument,
  ArtifactIssue,
  DataProvenanceComputedEntry,
  DataProvenanceEntry,
  DataProvenanceSourceEntry,
} from "../../../foundation/publishing/artifact-contract.ts";
import { checkBlock, nodeText, parseHtml, type HtmlNode } from "../../../foundation/publishing/artifact-runtime/html.ts";
import { blockText, openComposer, toDocument, type ComposerState, type TrackedIssue } from "../../../foundation/publishing/artifact/document.ts";
import type { QaResult } from "../../../foundation/publishing/artifact/qa.ts";
import {
  isArtifactPublicationConflict,
  previewToken,
  publishStatements,
  readPublishedDocument,
  recordCheck,
  saveVersion,
  saveWorkState,
  type ArtifactHead,
} from "../../../foundation/publishing/artifact/store.ts";
import { compilePoints, type PointSeries } from "../../../foundation/publishing/lens/compile.ts";
import { renderChartSvg } from "../../../foundation/publishing/lens/render.ts";
import { computedDisplayIssue } from "../../../lib/computed-units.ts";
import type { Recipe, RecipeSubmitImage, RecipeSubmitResult } from "../../../lib/recipe.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { EarningsQuestion } from "./earnings-handoff.ts";
import type { Computed } from "./facts.ts";
import type { PeriodicState } from "./periodic.ts";
import type { TopicSourceInput } from "./quarter-bundle.ts";
import type { FilingProfile } from "./profiles.ts";
import type { FilingCardHighlight, FilingOverallSignal, SecEventCategory } from "./report-contract.ts";
import type { FilingSpec, FilingWork } from "./recipe.ts";
import type { filingSemanticAudit } from "./semantic-audit.ts";

const BASH_PERIODIC_BLOCKS = ["summary", "highlights", "risks", "overlooked", "versus-prior", "what-to-watch"] as const;
const emptyPeriodic = (): PeriodicState => ({
  leads: [],
  evidence: [],
  computed: {},
  facts: {},
  texts: {},
  materials: [],
  markdownRead: false,
  incomingRead: false,
  tablesFound: false,
  tablesRead: [],
});

const OUT_BLOCKS_DIR = `${WORKSPACE_OUT}/blocks`;
const OUT_CHARTS_DIR = `${WORKSPACE_OUT}/charts`;
const OUT_META_PATH = `${WORKSPACE_OUT}/meta.json`;
const REVIEW_ISSUES_PATH = `${WORKSPACE_REVIEW}/issues.json`;
const REVIEW_SCREENSHOTS_DIR = `${WORKSPACE_REVIEW}/screenshots`;

export type FilingBashState = {
  operationId: string;
  sandboxId: string;
  turn?: number;
  workspaceReady?: boolean;
  changedOutFiles?: string[];
  lastLogs?: string[];
  composer: ComposerState;
  periodic?: PeriodicState;
  web: Record<string, string>;
  read?: string[];
  copy?: { questions: EarningsQuestion[] };
  category?: string;
  noRevision?: { reason: string; checkedSources: string[]; at: string };
  sourceProvenance: Record<string, DataProvenanceSourceEntry>;
  validSourceRefs: string[];
};

const overallSignalSchema = z.object({
  direction: z.enum(["up", "down"]),
  strength: z.union([z.literal(1), z.literal(2), z.literal(3)]),
});

const highlightSchema = z.object({
  signal: z.enum(["positive", "negative", "risk", "neutral"]),
  text: z.string().min(1),
  sourceIds: z.array(z.string()).optional(),
});

const investmentChainSchema = z.object({
  id: z.string().min(1),
  priorAssumption: z.string().min(1),
  newEvidence: z.string().min(1),
  revisedAssumption: z.string().min(1),
  financialEffect: z.string().min(1),
  valuationEffect: z.string().min(1),
  quantificationStatus: z.enum(["quantifiable", "sensitivity_only", "not_quantifiable"]),
  sourceIds: z.array(z.string()),
  computationRefs: z.array(z.string()),
  missingInputs: z.array(z.string()),
  counterEvidence: z.string(),
  verification: z.string(),
  window: z.string(),
  modelAnchor: z.object({ version: z.string(), driver: z.string() }).optional(),
});

const metaJsonSchema = z.object({
  title: z.string().min(1).optional(),
  category: z.enum(["earnings_update", "guidance", "m&a", "executive", "legal", "other"]).optional(),
  reportCard: z
    .object({
      overallSignal: overallSignalSchema.nullable().default(null),
      highlights: z.array(highlightSchema).default([]),
    })
    .optional(),
  investmentChains: z.array(investmentChainSchema).optional(),
  earningsQuestions: z
    .array(z.object({ question: z.string().min(1), disclosure: z.string().min(1), source: z.string().min(1) }))
    .optional(),
  noRevision: z
    .object({
      reason: z.string().min(15),
      checkedSources: z.array(z.string().min(1)).min(1),
    })
    .optional(),
});

const pointSeriesSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  unit: z.enum(["USD", "percent", "per_share", "shares", "ratio", "points"]),
  currency: z.string().nullable(),
  points: z.array(z.object({ end: z.string().min(1), label: z.string().optional(), value: z.number().finite() })).min(2),
});

const chartSpecSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  aspect: z.enum(["wide", "square", "tall"]).optional().default("wide"),
  span: z.enum(["quarter", "fiscal_year"]),
  mark: z.enum(["bar", "line", "stacked_bar", "waterfall", "diverging_bar"]),
  series: z.array(pointSeriesSchema).min(1),
});

function artifactSubjectOf(spec: Pick<FilingSpec, "artifactSubject" | "filing">) {
  return spec.artifactSubject ?? spec.filing.accessionNumber;
}

export function buildFilingContractMarkdown(options: {
  ticker: string;
  form: string;
  accession: string;
  reportDate: string;
  mode: string;
  requiredBlocks: readonly string[];
  hasPriorSnapshots: boolean;
  hasExternalSources: boolean;
  hasExpectations: boolean;
  hasPublicResearch: boolean;
  hasPriorReport: boolean;
  releasePeriod?: string | null;
}): string {
  const blockList = options.requiredBlocks.join(", ");
  return `# Filing Analysis Deliverable Contract

Target: \`${options.ticker}\` · \`${options.form}\` · Accession \`${options.accession}\` · Period End \`${options.reportDate || "N/A"}\` · Mode \`${options.mode}\`

## 1. Read-Only Inputs (\`/workspace/in/\`)
- \`/workspace/in/filing/manifest.json\`: filing metadata, table of contents, table/section indexes.
- \`/workspace/in/filing/facts.jsonl\`: normalized SEC facts with stable \`ref\`, \`value\`, \`unit\`, \`valueBase\`, \`baseUnit\`, \`shown\`, and SEC \`url\`.
- \`/workspace/in/filing/sources.json\`: complete \`DataProvenanceSourceEntry\` lookup keyed by \`ref\`.
- \`/workspace/in/filing/tables/*.csv\` & \`*.meta.json\`: parsed financial tables.
- \`/workspace/in/filing/sections/*.md\`: extracted filing narrative & footnotes.
${options.hasPriorSnapshots ? "- `/workspace/in/prior/<accession>/`: prior companion filings for QoQ/YoY comparison.\n" : ""}${options.hasExternalSources ? "- `/workspace/in/sources/<sourceId>.md`: attached transcripts or external topic sources.\n" : ""}${options.hasExpectations ? "- `/workspace/in/expectations.json`: frozen consensus/guidance expectations.\n" : ""}${options.hasPublicResearch ? "- `/workspace/in/public-research.json`: frozen macro/industry/capital-flow context.\n" : ""}${options.hasPriorReport ? "- `/workspace/in/prior-report/document.json`: prior published report for evolution/revision.\n" : ""}
### Controlled Web Proxy (Supplemental Non-SEC Context Only)
- Search: \`curl -sS "http://spontra.internal/web/search?q=..."\`
- Read hit: \`curl -sS "http://spontra.internal/web/read?hit=h1"\`
- SEC EDGAR domains are blocked on the proxy; read all SEC filings from \`/workspace/in/\`.

## 2. Required Outputs (\`/workspace/out/\`)
1. **Report HTML Blocks** (\`/workspace/out/blocks/<blockId>.html\`):
   - Required blocks: \`${blockList}\`.
   - Every numerical figure MUST use \`<data>\` with BOTH \`data-ref\` and \`data-origin\`:
     - Direct SEC fact or reported cell: \`<data value="1200" data-ref="f1" data-origin="source">$1,200m</data>\`
     - Computed / derived ratio / QoQ / YoY delta: \`<data value="25" data-ref="calc_op_margin" data-origin="computed">25.0%</data>\`
   - Forbidden tags: \`script\`, \`style\`, \`iframe\`, \`svg\`, \`img\`. Never write inline \`style="..."\` or \`aria-*\`.
   - Structure cleanly using \`<dl data-pattern="metrics">\`, \`<div data-pattern="focus-grid">\`, tables, and \`<figure data-chart="<chartId>"></figure>\`.

2. **Deterministic Python Calculation Script & Ledger** (mandatory whenever any \`data-origin="computed"\` exists):
   - Write \`/workspace/out/calc.py\` using heredoc (\`cat <<'EOF' > /workspace/out/calc.py\`).
   - \`calc.py\` must read inputs strictly from \`os.environ["SPONTRA_IN_DIR"]\` (or \`/workspace/in\`), compute results deterministically (no network, no clock, no randomness), and write \`pathlib.Path(os.environ["SPONTRA_OUT_DIR"]) / "computations.json"\` (falling back to \`/workspace/out/computations.json\` when run directly).
   - Schema of \`computations.json\` (JSON array):
     \`\`\`json
     [
       {
         "id": "calc_op_margin",
         "label": "Q1 Operating Margin",
         "codeSnippet": "round((op_income / revenue) * 100, 2)",
         "value": 25.0,
         "unit": "percent",
         "inputs": [{ "ref": "f2" }, { "ref": "f1" }]
       }
     ]
     \`\`\`
   - Run \`SPONTRA_IN_DIR=/workspace/in SPONTRA_OUT_DIR=/workspace/out python3 /workspace/out/calc.py\` and verify exit code 0 before submitting.

3. **Structured Charts (Optional)** (\`/workspace/out/charts/<chartId>.json\`):
- Compute metrics with \`/workspace/out/calc.py\`; write structured charts (\`"span": "quarter" | "fiscal_year"\`, \`"aspect": "wide" | "square" | "tall"\`).
     \`{ "id": "rev-trend", "title": "Quarterly Revenue", "aspect": "wide", "span": "quarter", "mark": "bar", "series": [{ "id": "rev", "label": "Revenue", "unit": "USD", "currency": "USD", "points": [{ "end": "2025-12-31", "value": 1000 }, { "end": "2026-03-31", "value": 1200 }] }] }\`

4. **Report Metadata** (\`/workspace/out/meta.json\`):
   - JSON object with \`title\`, optional \`category\`, \`reportCard\` (\`{ "overallSignal": { "direction": "up"|"down", "strength": 1|2|3 }, "highlights": [{ "signal": "positive"|"negative"|"risk"|"neutral", "text": "...", "sourceIds": ["f1"] }] }\`), and non-empty \`investmentChains\` array (\`{ id, priorAssumption, newEvidence, revisedAssumption, financialEffect, valuationEffect, quantificationStatus, sourceIds, computationRefs, missingInputs, counterEvidence, verification, window }\`).
${options.releasePeriod ? `   - Include \`earningsQuestions\`: array of \`{ question, disclosure, source }\` referencing primary source ids.\n` : ""}${options.mode === "evolve" ? `   - If the new source requires no update to \`/workspace/in/prior-report/document.json\`, omit blocks and write \`{ "noRevision": { "reason": "...", "checkedSources": [...] } }\` in \`out/meta.json\`.\n` : ""}
## 3. Preflight & Submission
- Run \`python3 /workspace/check.py\` before finishing.
- End your turn without calling \`bash\` to submit. All blocks, \`calc.py\` re-execution, semantic audit, and visual rendering QA run automatically; any failures are written to \`/workspace/review/issues.json\` for repair.
`;
}

export function buildFilingWorkspaceSpec(deps: {
  spec: FilingSpec;
  profile: FilingProfile;
  snapshot: MaterialSnapshot;
  priorSnapshots?: readonly MaterialSnapshot[];
  externalSources?: ReadonlyArray<TopicSourceInput>;
  baseDocument?: ArtifactDocument | null;
}): {
  workspaceSpec: SandboxWorkspaceSpec;
  sourceProvenance: Record<string, DataProvenanceSourceEntry>;
  validSourceRefs: string[];
} {
  const { spec, profile, snapshot } = deps;
  const isEvolution = spec.mode === "evolve" && Boolean(deps.baseDocument);
  const primaryExport = exportMaterialWorkspaceFiles(snapshot, { prefix: "/workspace/in/filing" });
  const sourceProvenance: Record<string, DataProvenanceSourceEntry> = { ...primaryExport.sourceProvenance };
  const validSourceSet = new Set<string>(primaryExport.validSourceRefs);
  const files: SandboxWorkspaceFile[] = [...primaryExport.files];

  const priors = deps.priorSnapshots ?? [];
  for (const prior of priors) {
    const safeAcc = prior.ref.accession.replace(/[^A-Za-z0-9._-]/g, "_");
    const priorExport = exportMaterialWorkspaceFiles(prior, { prefix: `/workspace/in/prior/${safeAcc}` });
    files.push(...priorExport.files);
    for (const [ref, entry] of Object.entries(priorExport.sourceProvenance)) {
      if (!sourceProvenance[ref]) sourceProvenance[ref] = entry;
      validSourceSet.add(ref);
    }
  }

  const externals = deps.externalSources ?? [];
  for (const ext of externals) {
    if (typeof ext.text !== "string") continue;
    const safeId = ext.sourceId.replace(/[^A-Za-z0-9._-]/g, "_");
    files.push({ path: `/workspace/in/sources/${safeId}.md`, content: ext.text.slice(0, 120_000), readOnly: true });
    if (!sourceProvenance[ext.sourceId]) {
      sourceProvenance[ext.sourceId] = {
        origin: "source",
        ref: ext.sourceId,
        label: ext.title ?? ext.form,
        filingLabel: ext.form,
        url: ext.url && /^https:\/\//.test(ext.url) ? ext.url : snapshot.filing.documentUrl,
        locator: null,
      };
      validSourceSet.add(ext.sourceId);
    }
  }

  if (spec.expectations) {
    files.push({
      path: "/workspace/in/expectations.json",
      content: JSON.stringify(spec.expectations, null, 2),
      readOnly: true,
    });
  }
  if (spec.publicResearch) {
    files.push({
      path: "/workspace/in/public-research.json",
      content: JSON.stringify(spec.publicResearch, null, 2),
      readOnly: true,
    });
  }
  if (deps.baseDocument) {
    files.push({
      path: "/workspace/in/prior-report/document.json",
      content: JSON.stringify(deps.baseDocument, null, 2),
      readOnly: true,
    });
  }

  const requiredBlocks = profile.id === "periodic" ? BASH_PERIODIC_BLOCKS : ["summary"];
  const contractMarkdown = buildFilingContractMarkdown({
    ticker: spec.ticker,
    form: spec.filing.form,
    accession: spec.filing.accessionNumber,
    reportDate: spec.filing.reportDate || spec.filing.filingDate,
    mode: isEvolution ? "evolve" : spec.mode ?? "rewrite",
    requiredBlocks,
    hasPriorSnapshots: priors.length > 0,
    hasExternalSources: externals.length > 0,
    hasExpectations: Boolean(spec.expectations),
    hasPublicResearch: Boolean(spec.publicResearch),
    hasPriorReport: Boolean(deps.baseDocument),
    releasePeriod: spec.copyFlow?.releasePeriod,
  });

  return {
    workspaceSpec: {
      operationId: spec.sessionId,
      kind: `filing.${profile.id}.bash.v1`,
      contractMarkdown,
      files,
    },
    sourceProvenance,
    validSourceRefs: [...validSourceSet],
  };
}

function collectComputedRefsFromHtml(html: string): string[] {
  const parsed = parseHtml(html);
  const refs = new Set<string>();
  const walk = (nodes: HtmlNode[]) => {
    for (const node of nodes) {
      if (node.type === "text") continue;
      if (node.tag === "data") {
        const origin = node.attrs.find(([k]) => k === "data-origin")?.[1]?.trim();
        const ref = node.attrs.find(([k]) => k === "data-ref")?.[1]?.trim();
        if (origin === "computed" && ref) refs.add(ref);
      }
      walk(node.children);
    }
  };
  walk(parsed.nodes);
  return [...refs];
}

function findDataNodes(nodes: HtmlNode[], out: Array<{ ref: string; origin?: string; value: string | null; unit: string | null; text: string }> = []) {
  for (const node of nodes) {
    if (node.type === "text") continue;
    if (node.tag === "data") {
      out.push({
        ref: node.attrs.find(([k]) => k === "data-ref")?.[1]?.trim() ?? "",
        origin: node.attrs.find(([k]) => k === "data-origin")?.[1]?.trim(),
        value: node.attrs.find(([k]) => k === "value")?.[1] ?? null,
        unit: node.attrs.find(([k]) => k === "data-unit")?.[1] ?? null,
        text: nodeText(node.children).trim(),
      });
    }
    findDataNodes(node.children, out);
  }
  return out;
}

function buildComputedProvenanceEntry(
  rec: SandboxComputationRecord,
  sourceProvenance: Record<string, DataProvenanceSourceEntry>,
): DataProvenanceComputedEntry {
  return {
    origin: "computed",
    ref: rec.id,
    label: rec.label,
    value: rec.value,
    unit: rec.unit,
    codeSnippet: rec.codeSnippet,
    ...(rec.scriptPath ? { scriptPath: rec.scriptPath } : {}),
    verified: true,
    inputs: rec.inputs.map((inp) => {
      const src = sourceProvenance[inp.ref];
      return {
        ref: inp.ref,
        label: inp.label ?? src?.label,
        shown: inp.shown ?? src?.shown,
        statement: inp.statement ?? src?.statement ?? null,
        period: inp.period ?? src?.period ?? null,
        url: inp.url ?? src?.url ?? null,
        valueBase: inp.valueBase ?? src?.valueBase ?? null,
        unit: inp.unit ?? src?.unit ?? null,
      };
    }),
  };
}

function toLegacyComputed(
  rec: SandboxComputationRecord,
  sourceProvenance: Record<string, DataProvenanceSourceEntry>,
): Computed {
  const inputs: Record<string, number> = {};
  for (const inp of rec.inputs) {
    const num = inp.valueBase ?? sourceProvenance[inp.ref]?.valueBase;
    if (typeof num === "number" && Number.isFinite(num)) inputs[inp.ref] = num;
  }
  return {
    id: rec.id,
    label: rec.label,
    formula: rec.codeSnippet,
    inputs,
    value: rec.value,
    unit: rec.unit,
    codeSnippet: rec.codeSnippet,
    ...(rec.scriptPath ? { scriptPath: rec.scriptPath } : {}),
  };
}

async function rejectWithReviewIssues(
  exec: SandboxExecutor,
  stage: string,
  errors: string[],
  images?: RecipeSubmitImage[],
): Promise<RecipeSubmitResult> {
  const payload = { stage, ok: false, errors: errors.slice(0, 30), at: new Date().toISOString() };
  await exec.mkdir(WORKSPACE_REVIEW, { recursive: true }).catch(() => undefined);
  await exec.writeFile(REVIEW_ISSUES_PATH, JSON.stringify(payload, null, 2)).catch(() => undefined);
  const bulletList = errors.slice(0, 12).map((e) => `- ${e}`).join("\n");
  return {
    ok: false,
    feedback: `Submit gate failed at [${stage}] (details saved to ${REVIEW_ISSUES_PATH}):\n${bulletList}\nFix every issue in /workspace/out/, re-run calc.py and /workspace/check.py, and end your turn to resubmit.`,
    ...(images?.length ? { images } : {}),
  };
}

export type FilingBashGateDeps = {
  env: AnalysisEnv;
  spec: FilingSpec;
  profile: FilingProfile;
  snapshot: MaterialSnapshot;
  publicationBases: readonly ArtifactHead[];
  compileCss?: (classes: readonly string[]) => Promise<string>;
  semanticAudit?: (state: FilingBashState) => Promise<TrackedIssue[]>;
  saveDraft?: (doc: ArtifactDocument, css: string) => Promise<{ version: number; hash: string; html: string }>;
  renderReview?: (draft: { version: number; hash: string }, captureScreenshots: boolean) => Promise<QaResult | null>;
  publish?: (
    state: FilingBashState,
    draft: { version: number; hash: string; html: string },
    css: string,
    text: string,
    degraded: string[],
  ) => Promise<void>;
  recordNoRevision?: (state: FilingBashState, reason: string, checkedSources: string[]) => Promise<void>;
};

export async function runFilingBashSubmitGate(
  state: FilingBashState,
  exec: SandboxExecutor,
  context: { supportsVision: boolean },
  deps: FilingBashGateDeps,
): Promise<RecipeSubmitResult> {
  const { spec, profile, env } = deps;
  const requiredBlocks = profile.id === "periodic" ? [...BASH_PERIODIC_BLOCKS] : ["summary"];
  const isEvolution = spec.mode === "evolve";

  // 1. Validate /workspace/out/meta.json
  let metaRaw: string;
  try {
    metaRaw = await exec.readFile(OUT_META_PATH);
  } catch {
    return rejectWithReviewIssues(exec, "meta", [`Missing required metadata file: ${OUT_META_PATH}`]);
  }
  let metaParsed: z.infer<typeof metaJsonSchema>;
  try {
    metaParsed = metaJsonSchema.parse(JSON.parse(metaRaw));
  } catch (err) {
    return rejectWithReviewIssues(exec, "meta", [`Invalid ${OUT_META_PATH}: ${err instanceof Error ? err.message : String(err)}`]);
  }

  if (metaParsed.noRevision) {
    if (!isEvolution) {
      return rejectWithReviewIssues(exec, "meta", ["`noRevision` is only allowed in evolve mode."]);
    }
    const { reason, checkedSources } = metaParsed.noRevision;
    await deps.recordNoRevision?.(state, reason, checkedSources);
    state.noRevision = { reason, checkedSources, at: new Date().toISOString() };
    return { ok: true };
  }

  if (!metaParsed.investmentChains?.length) {
    return rejectWithReviewIssues(exec, "meta", ["`out/meta.json` requires a non-empty `investmentChains` array."]);
  }
  if (spec.copyFlow?.releasePeriod && !metaParsed.earningsQuestions?.length) {
    return rejectWithReviewIssues(exec, "meta", ["`out/meta.json` requires `earningsQuestions` for this release period."]);
  }

  // 2. Read required HTML blocks and extract computed refs
  const rawBlocks: Array<{ id: string; html: string }> = [];
  const blockErrors: string[] = [];
  const allComputedRefs = new Set<string>();
  for (const blockId of requiredBlocks) {
    const filePath = `${OUT_BLOCKS_DIR}/${blockId}.html`;
    try {
      const html = (await exec.readFile(filePath)).trim();
      if (!html) {
        blockErrors.push(`Required block ${filePath} is empty.`);
        continue;
      }
      for (const ref of collectComputedRefsFromHtml(html)) allComputedRefs.add(ref);
      rawBlocks.push({ id: blockId, html });
    } catch {
      blockErrors.push(`Missing required block HTML: ${filePath}`);
    }
  }
  if (blockErrors.length) return rejectWithReviewIssues(exec, "blocks", blockErrors);

  // 3. Re-execute calc.py deterministically if computations exist
  const validSourceSet = new Set(state.validSourceRefs);
  const reexec = await verifySandboxComputations(exec, {
    requiredComputedIds: [...allComputedRefs],
    validSourceRefs: validSourceSet,
  });
  if (!reexec.ok) {
    return rejectWithReviewIssues(exec, "reexec", reexec.errors);
  }

  // 4. Load & compile optional structured charts (/workspace/out/charts/*.json)
  const listRes = await exec.exec([
    "/bin/bash",
    "-lc",
    `if [ -d "${OUT_CHARTS_DIR}" ]; then find "${OUT_CHARTS_DIR}" -maxdepth 1 -name '*.json' | sort; fi`,
  ]);
  const chartFiles = listRes.exitCode === 0 ? listRes.stdout.split("\n").map((s) => s.trim()).filter(Boolean) : [];
  state.composer.charts = {};
  const chartErrors: string[] = [];
  for (const chartPath of chartFiles) {
    try {
      const parsedChart = chartSpecSchema.parse(JSON.parse(await exec.readFile(chartPath)));
      const compiled = compilePoints(
        {
          id: parsedChart.id,
          title: parsedChart.title,
          aspect: parsedChart.aspect,
          span: parsedChart.span,
          mark: parsedChart.mark,
          series: parsedChart.series as PointSeries[],
        },
        state.composer.artifact.lang === "zh-CN" ? "zh-CN" : "en",
      );
      if (compiled.errors.length || !compiled.chart) {
        chartErrors.push(`${chartPath}: ${compiled.errors.join("; ") || "failed to compile chart"}`);
        continue;
      }
      const svg = renderChartSvg(compiled.chart, { width: 640, height: 320 });
      state.composer.charts[parsedChart.id] = {
        id: parsedChart.id,
        title: parsedChart.title,
        svg,
        points: compiled.chart.series.flatMap((s) =>
          compiled.chart!.periods.map((p, idx) => ({
            series: s.label,
            period: p.label,
            text: s.text[idx] ?? "",
          })),
        ),
        compiled: compiled.chart,
      };
    } catch (err) {
      chartErrors.push(`${chartPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (chartErrors.length) return rejectWithReviewIssues(exec, "charts", chartErrors);

  // 5. Strict HTML check + dual-track provenance binding
  const chartIds = new Set(Object.keys(state.composer.charts));
  const checkErrors: string[] = [];
  const allClasses = new Set<string>();
  const dataProvenance: Record<string, DataProvenanceEntry> = {};
  const blockList: ComposerState["blocks"] = [];

  for (const { id, html } of rawBlocks) {
    const checked = checkBlock(html, {
      sourceUrl: (ref) => state.sourceProvenance[ref]?.url ?? undefined,
      sourceLabel: (ref) => state.sourceProvenance[ref]?.filingLabel ?? state.sourceProvenance[ref]?.label,
      charts: chartIds,
      requireDataOrigin: true,
      isComputedRef: (ref) => Boolean(reexec.verified[ref]),
    });
    if (checked.errors.length) {
      checkErrors.push(...checked.errors.map((e) => `block "${id}": ${e}`));
    }
    const parsedNodes = parseHtml(checked.html).nodes;
    for (const dn of findDataNodes(parsedNodes)) {
      if (dn.origin === "computed") {
        const rec = reexec.verified[dn.ref];
        if (!rec) {
          checkErrors.push(`block "${id}": computed ref "${dn.ref}" missing in verified computations`);
          continue;
        }
        const unitIssue = computedDisplayIssue(
          { value: rec.value, unit: rec.unit },
          { value: dn.value, unit: dn.unit, text: dn.text },
        );
        if (unitIssue) {
          checkErrors.push(`block "${id}" (<data data-ref="${dn.ref}">): ${unitIssue}`);
        }
        dataProvenance[dn.ref] = buildComputedProvenanceEntry(rec, state.sourceProvenance);
        for (const inp of rec.inputs) {
          const src = state.sourceProvenance[inp.ref];
          if (src) dataProvenance[inp.ref] = src;
        }
      } else if (dn.origin === "source") {
        const src = state.sourceProvenance[dn.ref];
        if (src) dataProvenance[dn.ref] = src;
      }
    }
    for (const cls of checked.classes) allClasses.add(cls);
    blockList.push({
      id,
      title: checked.title || id,
      sources: checked.sources,
      html: checked.html,
      state: "passed",
    });
  }
  if (checkErrors.length) return rejectWithReviewIssues(exec, "html-provenance", checkErrors);

  // Hydrate ComposerState & PeriodicState for downstream semantic audit, archiving & UI
  if (metaParsed.title) state.composer.artifact.title = metaParsed.title;
  if (metaParsed.category) state.category = metaParsed.category;
  state.composer.blocks = blockList;
  state.composer.sources = Object.fromEntries(
    Object.values(dataProvenance)
      .filter((entry): entry is DataProvenanceSourceEntry => entry.origin === "source")
      .map((entry) => [entry.ref, { title: entry.label, url: entry.url, kind: "sec" as const }]),
  );
  state.composer.dataProvenance = dataProvenance;

  const periodic = (state.periodic ??= emptyPeriodic());
  periodic.investmentChains = metaParsed.investmentChains as PeriodicState["investmentChains"];
  if (metaParsed.reportCard) {
    periodic.reportCard = {
      overallSignal: metaParsed.reportCard.overallSignal as FilingOverallSignal | null,
      highlights: metaParsed.reportCard.highlights as FilingCardHighlight[],
    };
  }
  periodic.computed = Object.fromEntries(
    Object.entries(reexec.verified).map(([id, rec]) => [id, toLegacyComputed(rec, state.sourceProvenance)]),
  );
  if (metaParsed.earningsQuestions?.length) {
    state.copy = { questions: metaParsed.earningsQuestions };
  }

  // 6. Plan A independent Semantic Audit
  const semanticIssues = await (deps.semanticAudit
    ? deps.semanticAudit(state)
    : env.DB && (env.DEEPSEEK_API_KEY || env.OPENROUTER_API_KEY || env.OPENAI_API_KEY)
      ? (await import("./semantic-audit.ts")).filingSemanticAudit(
          {
            env,
            snapshot: deps.snapshot,
            runId: spec.sessionId,
            required: requiredBlocks,
            publicResearch: spec.publicResearch,
            expectations: spec.expectations,
          },
          state as unknown as Parameters<typeof filingSemanticAudit>[1],
        )
      : Promise.resolve([]));

  if (semanticIssues.length) {
    const formatted = semanticIssues.map(
      (issue) => `[${issue.block}] ${issue.problem}${issue.quote ? ` (quote: "${issue.quote}")` : ""}${issue.suggestion ? ` -> ${issue.suggestion}` : ""}`,
    );
    return rejectWithReviewIssues(exec, "semantic-audit", formatted);
  }

  // 7. Compile CSS, save draft, and run Browser QA (multimodal screenshots if vision supported)
  const doc = toDocument(state.composer, 0);
  const css = await (deps.compileCss
    ? deps.compileCss([...allClasses])
    : (await import("../../../foundation/publishing/artifact/theme.ts")).compileArtifactCss([...allClasses]));

  const draft = await (deps.saveDraft
    ? deps.saveDraft(doc, css)
    : saveVersion(env, doc, css, "draft", spec.sessionId));

  const qa: QaResult | null = await (deps.renderReview
    ? deps.renderReview(draft, context.supportsVision)
    : env.BROWSER && env.SPONTRA_PUBLIC_ORIGIN
      ? (async () => {
          const { reviewRendering } = await import("../../../foundation/publishing/artifact/qa.ts");
          const subject = artifactSubjectOf(spec);
          const token = await previewToken(env, "filing-report", spec.ticker, subject, draft.version);
          const url = `${env.SPONTRA_PUBLIC_ORIGIN!.replace(/\/$/, "")}/article-preview?token=${encodeURIComponent(token)}&report=${encodeURIComponent(subject)}`;
          return reviewRendering(env, url, requiredBlocks, { ticker: spec.ticker, runId: spec.sessionId }, {
            expectedHash: draft.hash,
            requireVisual: true,
            captureScreenshots: context.supportsVision,
          });
        })()
      : Promise.resolve(null));

  if (qa) {
    const { visualPasses } = await import("../../../foundation/publishing/artifact/qa.ts");
    const blockingIssues = qa.issues.filter((i: ArtifactIssue) => i.severity === "blocker" || i.severity === "major");
    const visualFailed = qa.visualReviewed && !visualPasses(qa.scores);
    const hardErrors = qa.errors ?? [];
    if (blockingIssues.length || visualFailed || hardErrors.length || qa.unavailable) {
      const qaMsgs = [
        ...hardErrors,
        ...(qa.unavailable ? [qa.unavailable] : []),
        ...(visualFailed ? [`Visual scores below bar: ${JSON.stringify(qa.scores)}`] : []),
        ...blockingIssues.map((i) => `[${i.block}${i.viewport ? ` @ ${i.viewport}` : ""}] ${i.problem}${i.suggestion ? ` -> ${i.suggestion}` : ""}`),
      ];
      let attachImages: RecipeSubmitImage[] | undefined;
      if (context.supportsVision && qa.screenshots?.length) {
        const failedBlocks = new Set(blockingIssues.map((i) => i.block));
        const selected = qa.screenshots
          .filter((s) => !failedBlocks.size || failedBlocks.has(s.block))
          .slice(0, 3);
        const picks = selected.length ? selected : qa.screenshots.slice(0, 3);
        await exec.mkdir(REVIEW_SCREENSHOTS_DIR, { recursive: true }).catch(() => undefined);
        attachImages = [];
        for (const [idx, shot] of picks.entries()) {
          const ext = shot.mimeType.includes("png") ? "png" : "jpg";
          const shotPath = `${REVIEW_SCREENSHOTS_DIR}/issue_${idx + 1}_${shot.block}.${ext}`;
          const binary = Uint8Array.from(atob(shot.base64), (c) => c.charCodeAt(0));
          await exec.writeFile(shotPath, binary).catch(() => undefined);
          attachImages.push({ mimeType: shot.mimeType, base64: shot.base64, label: shotPath });
        }
      }
      return rejectWithReviewIssues(exec, "visual-qa", qaMsgs, attachImages);
    }
  }

  // 8. Finalize publication
  const degraded = state.composer.blocks.filter((b) => b.state === "conservative" || b.state === "safe-layout").map((b) => b.id);
  const text = state.composer.blocks
    .map((b) => {
      const body = blockText(b.html).trim();
      return `## ${b.title}\n${body.startsWith(b.title) ? body.slice(b.title.length).trim() : body}`;
    })
    .join("\n\n");

  if (deps.publish) {
    await deps.publish(state, draft, css, text, degraded);
  } else {
    await defaultPublishFilingBash(env, spec, deps.snapshot, deps.publicationBases, state, doc, css, text, degraded);
  }

  state.composer.settledBy = "agent";
  state.composer.phase = "published";
  state.composer.published = { version: draft.version, hash: draft.hash };
  return { ok: true };
}

async function defaultPublishFilingBash(
  env: AnalysisEnv,
  spec: FilingSpec,
  snapshot: MaterialSnapshot,
  publicationBases: readonly ArtifactHead[],
  state: FilingBashState,
  doc: ArtifactDocument,
  css: string,
  text: string,
  degraded: string[],
) {
  const [{ D1SecRepository }, { saveFilingImpact }, { filingMemoryStatements }, { companyResearchDependencyStatements }, { topicRecordStatements }, { updateFiling }, { effectiveProviderFor, modelFor }, { resolveModelTarget }] =
    await Promise.all([
      import("./sec/d1.ts"),
      import("./impact-publication.ts"),
      import("./memory-source.ts"),
      import("../../market/shared/index.ts"),
      import("./quarter-bundle.ts"),
      import("./store.ts"),
      import("../../../ai/config.ts"),
      import("../../../ai/providers/index.ts"),
    ]);
  const db = env.DB!;
  const repository = new D1SecRepository(db);
  const subject = artifactSubjectOf(spec);
  const accession = spec.filing.accessionNumber;
  const saved = await saveVersion(env, doc, css, spec.shadow ? "draft" : "published", spec.sessionId);
  const prior = await readPublishedDocument(env, "filing-report", spec.ticker, subject).catch(() => null);
  const before = new Map((prior?.blocks ?? []).map((b) => [b.id, b.html]));
  state.composer.changes = {
    from: prior?.version ?? null,
    added: doc.blocks.filter((b) => !before.has(b.id)).map((b) => b.id),
    changed: doc.blocks.filter((b) => before.has(b.id) && before.get(b.id) !== b.html).map((b) => b.id),
    removed: [...before.keys()].filter((id) => !doc.blocks.some((b) => b.id === id)),
    unchanged: doc.blocks.filter((b) => before.get(b.id) === b.html).map((b) => b.id),
  };

  if (spec.shadow) {
    await recordCheck(env, "filing-report", spec.ticker, subject, saved.version, "shadow-validated", 0, {
      hash: saved.hash,
      runId: spec.sessionId,
      checkedAt: new Date().toISOString(),
    });
    await saveFilingImpact(env, {
      spec,
      version: saved.version,
      hash: saved.hash,
      work: { material: snapshot.ref, periodic: state.periodic, web: state.web, read: state.read ?? [] },
    });
    await env.SEC_FILINGS.put(
      `research-shadow/${spec.sessionId}/validated.json`,
      JSON.stringify({
        spec,
        version: saved.version,
        hash: saved.hash,
        text,
        degraded,
        validatedAt: new Date().toISOString(),
      }),
    );
    return;
  }

  await saveFilingImpact(env, {
    spec,
    version: saved.version,
    hash: saved.hash,
    work: { material: snapshot.ref, periodic: state.periodic, web: state.web, read: state.read ?? [] },
  });
  const now = new Date().toISOString();
  const headline = doc.blocks.find((b) => b.id === "summary")?.title || doc.title;
  const filingModel = modelFor(env, "filing");
  const summarySource =
    resolveModelTarget(env, filingModel, { providerId: effectiveProviderFor(env, "filing") }).thinkingProtocol === "openrouter"
      ? "openrouter"
      : "deepseek";
  const summary = {
    ticker: spec.ticker,
    form: spec.filing.form,
    filingDate: spec.filing.filingDate,
    accessionNumber: accession,
    headline,
    bullets: [],
    overallSignal: state.periodic?.reportCard?.overallSignal ?? null,
    highlights: state.periodic?.reportCard?.highlights ?? [],
    analystView: "",
    ...(state.category ? { eventCategory: state.category as SecEventCategory } : {}),
    version: 3 as const,
    source: summarySource as "openrouter" | "deepseek",
    generatedBy: "pi" as const,
    generatedAt: now,
  };
  const memory =
    spec.profile === "periodic"
      ? await filingMemoryStatements(env, { filing: spec.filing, summary: summary as never, sessionId: spec.sessionId, readSectionIds: state.read ?? [], material: snapshot })
      : [];
  const dependencies = await companyResearchDependencyStatements(env, {
    ticker: spec.ticker,
    resultId: `filing-report:${spec.ticker}:${subject}:v${saved.version}`,
    dependencies: [],
    mappingVersions: spec.publicResearch?.mappingVersions ?? [],
  });
  const bundleStmts = spec.quarterBundle
    ? topicRecordStatements(
        db,
        spec.ticker,
        {
          ...spec.quarterBundle.meta,
          version: saved.version,
          artifactSubject: subject,
          canonicalAccession: accession,
          updatedAt: now,
          headline,
          overallSignal: state.periodic?.reportCard?.overallSignal ?? null,
          highlights: state.periodic?.reportCard?.highlights ?? [],
          reportText: text,
          sources: spec.quarterBundle.meta.sources,
        },
        now,
      )
    : [];

  try {
    await db.batch([
      ...publishStatements(env, "filing-report", spec.ticker, subject, saved.version, saved.hash, degraded, now, publicationBases),
      ...bundleStmts,
      ...(repository.summaryStatements({ ticker: spec.ticker, accessionNumber: accession, form: spec.filing.form }, summary as never, memory) as unknown as D1PreparedStatement[]),
      ...dependencies,
    ]);
  } catch (error) {
    if (!isArtifactPublicationConflict(error)) throw error;
    state.composer.publicationConflict = true;
    throw new Error("The published report changed during this run. Start a new revision from the current report.");
  }

  const spent = await db
    .prepare("SELECT SUM(input_tokens - COALESCE(cached_tokens, 0) + output_tokens) n FROM ai_usage WHERE run_id = ?")
    .bind(spec.sessionId)
    .first<{ n: number | null }>();
  await updateFiling(db, spec.ticker, accession, { status: "published", reason: null, tokens: spent?.n ?? 0, publishedAt: now }, now);
  await repository.upsertAnalysisJob({
    jobId: spec.jobId,
    ticker: spec.ticker,
    accessionNumber: accession,
    analysisVersion: spec.jobVersion,
    attempt: 1,
    requestedBy: spec.requestedBy,
    workflowInstanceId: spec.sessionId,
    status: "complete",
    currentStage: "published",
    updatedAt: now,
    completedAt: now,
  });
  await saveWorkState(env, "filing-report", spec.ticker, subject, {
    material: snapshot.ref,
    ...(state.periodic ? { periodic: state.periodic } : {}),
    web: state.web,
    read: state.read ?? [],
  } satisfies FilingWork).catch(() => undefined);
}

export function filingBashRecipe(options: {
  env: AnalysisEnv;
  spec: FilingSpec;
  profile: FilingProfile;
  snapshot: MaterialSnapshot;
  publicationBases: readonly ArtifactHead[];
  priorSnapshots?: readonly MaterialSnapshot[];
  baseDocument?: ArtifactDocument | null;
  getExecutor: (state: FilingBashState) => SandboxExecutor;
}): Recipe<FilingSpec, boolean, FilingBashState> {
  const { env, spec, profile, snapshot, publicationBases, priorSnapshots, baseDocument, getExecutor } = options;
  const subject = artifactSubjectOf(spec);
  const externalSources = [...(spec.quarterBundle?.externalSources ?? []), ...(spec.incomingSources ?? [])].filter(
    (src, idx, all) => typeof src.text === "string" && all.findIndex((x) => x.sourceId === src.sourceId) === idx,
  );

  const built = buildFilingWorkspaceSpec({
    spec,
    profile,
    snapshot,
    priorSnapshots,
    externalSources,
    baseDocument,
  });

  const bashTool = createBashTool<FilingBashState>({
    env,
    getExecutor,
    workspaceSpec: () => built.workspaceSpec,
  });

  const maxTurns = Math.min(profile.turns, 60);
  const db = env.DB;

  return {
    id: `filing.${spec.profile}.bash.v1`,
    budget: { turns: maxTurns, wallMs: profile.wallMs },
    resultChars: 24_000,
    callsPerTurn: 1,
    meter: true,
    system: () => FREEHAND_RUNTIME_PROMPT,
    open: () => ({
      operationId: spec.sessionId,
      sandboxId: `filing:${spec.sessionId}`,
      composer: openComposer({
        kind: "filing-report",
        ticker: spec.ticker,
        subject,
        title: `${spec.ticker} ${spec.filing.form} ${spec.filing.reportDate || spec.filing.filingDate}`,
        lang: "en",
      }),
      periodic: emptyPeriodic(),
      web: {},
      sourceProvenance: built.sourceProvenance,
      validSourceRefs: built.validSourceRefs,
    }),
    tools: () => [bashTool],
    policy: { allow: ["bash"] },
    onTurn: (s, turn) => {
      s.turn = turn;
      s.composer.turns = turn;
    },
    settled: (s) => s.composer.phase === "published" || Boolean(s.composer.publicationConflict) || Boolean(s.noRevision),
    settle: (s) => s.composer.phase === "published" || Boolean(s.composer.publicationConflict) || Boolean(s.noRevision),
    nudge: "Read /workspace/CONTRACT.md and /workspace/in/filing/manifest.json, write deliverables in /workspace/out/, run python3 /workspace/check.py, then end your turn without tool calls to submit.",
    onSubmit: async (s, _answerText, ctx) => {
      const exec = getExecutor(s);
      return runFilingBashSubmitGate(s, exec, ctx, {
        env,
        spec,
        profile,
        snapshot,
        publicationBases,
      });
    },
    onClose: async (s) => {
      await getExecutor(s).destroy().catch(() => undefined);
    },
    afterRun: async (s) => {
      if (!db) return;
      if (spec.shadow) {
        if (s.composer.phase !== "published" && !s.noRevision) {
          await env.SEC_FILINGS.put(
            `research-shadow/${spec.sessionId}/failed.json`,
            JSON.stringify({ status: "failed", reason: "Session ended without a validated shadow", at: new Date().toISOString() }),
          );
        }
        return;
      }
      const { recordRunSummary, updateFiling } = await import("./store.ts");
      const { D1SecRepository } = await import("./sec/d1.ts");
      const status = s.composer.phase === "published" || s.noRevision ? "published" : "failed";
      await recordRunSummary(db, {
        runId: spec.sessionId,
        ticker: spec.ticker,
        accession: spec.filing.accessionNumber,
        profile: profile.id,
        status,
        settledBy: s.composer.settledBy ?? "agent",
        reviewRounds: 0,
        renderRounds: 0,
        sectionsRead: s.read ?? [],
        charsRead: 0,
        blocks: s.composer.blocks.length,
        degraded: [],
        detail: { runtimeMode: "bash", mode: spec.mode ?? "rewrite" },
      }).catch(() => undefined);

      if (status === "failed") {
        const now = new Date().toISOString();
        const reason = s.composer.publicationConflict
          ? "the published report changed during this run; start a new revision"
          : "the bash session ended without passing submission gates";
        await updateFiling(db, spec.ticker, spec.filing.accessionNumber, { status: "failed", reason }, now);
        await new D1SecRepository(db).upsertAnalysisJob({
          jobId: spec.jobId,
          ticker: spec.ticker,
          accessionNumber: spec.filing.accessionNumber,
          analysisVersion: spec.jobVersion,
          attempt: 1,
          requestedBy: spec.requestedBy,
          workflowInstanceId: spec.sessionId,
          status: "failed",
          currentStage: "analysis",
          updatedAt: now,
          completedAt: now,
          errorCode: "analysis_failed",
          errorDetail: reason,
        });
      }
    },
  };
}

export async function recordBashSessionTrace(
  env: AnalysisEnv,
  spec: FilingSpec,
  profile: FilingProfile,
  sessionTrace: PiSessionTrace,
  state: FilingBashState,
): Promise<void> {
  if (spec.shadow || !env.DB) return;
  const subject = artifactSubjectOf(spec);
  const publishedVersion = state.composer.published?.version ?? null;
  const isNoRevision = Boolean(state.noRevision);
  const status = state.composer.phase === "published" ? "published" : isNoRevision ? "no-revision" : "failed";
  const mode = isNoRevision ? "no-revision" : spec.mode === "evolve" ? "evolve" : spec.mode === "revise" ? "revise" : "rewrite";
  const [{ auxCallsFromUsageRows, buildArticleTrace, saveArticleTrace }, { enrichFilingAuxCalls, filingExtraRules }] =
    await Promise.all([
      import("../../../ai/runs/article-trace.ts"),
      import("./trace-prompts.ts"),
    ]);
  const usageRows = (
    await env.DB.prepare(
      `SELECT at, stage, provider, model, reasoning, input_tokens, cached_tokens, output_tokens, reasoning_tokens, duration_ms, outcome, search_calls
       FROM ai_usage WHERE run_id = ? ORDER BY at, id`,
    )
      .bind(spec.sessionId)
      .all<AiUsageTraceRow>()
      .catch(() => ({ results: [] as AiUsageTraceRow[] }))
  ).results;
  const rawAuxCalls = auxCallsFromUsageRows(usageRows, {
    excludeStages: [/^filing-t\d+$/],
    excludeModels: ["search-fetch-api"],
  });
  const { auxCalls, auxPromptContexts } = enrichFilingAuxCalls(rawAuxCalls, "captured");
  const sessionPromptContext: TracePromptContext | undefined = sessionTrace.promptContext
    ? {
        ...sessionTrace.promptContext,
        label: `财报分析主会话 (${spec.profile} · bash · ${mode})`,
        limits: {
          ...sessionTrace.promptContext.limits,
          settlement: "agent",
          extraRules: filingExtraRules(spec.profile, mode, Boolean(spec.copyFlow)),
        },
      }
    : undefined;
  const finalDoc = buildArticleTrace({
    traceId: spec.sessionId,
    runId: spec.sessionId,
    articleKind: "filing-report",
    ticker: spec.ticker,
    articleKey: subject,
    articleVersion: publishedVersion !== null ? String(publishedVersion) : null,
    subjectLabel: `${spec.filing.form} ${spec.filing.reportDate || spec.filing.filingDate}`,
    profile: spec.profile,
    mode,
    status,
    settledBy: state.composer.settledBy ?? "agent",
    model: sessionTrace.model,
    effort: sessionTrace.effort,
    startedAt: sessionTrace.startedAt,
    endedAt: sessionTrace.endedAt,
    reviewRounds: 0,
    renderRounds: 0,
    sectionsRead: (state.read ?? []).length,
    charsRead: 0,
    blocks: state.composer.blocks.length,
    degraded: [],
    promptFidelity: "captured",
    promptContexts: [...(sessionPromptContext ? [sessionPromptContext] : []), ...auxPromptContexts],
    steps: sessionTrace.steps,
    auxCalls,
  });
  await saveArticleTrace(env, finalDoc);
}

export async function createBashPiLoaded(options: {
  env: AnalysisEnv;
  spec: FilingSpec;
  profile: FilingProfile;
  snapshot: MaterialSnapshot;
  publicationBases: readonly ArtifactHead[];
  priorSnapshots?: readonly MaterialSnapshot[];
  baseDocument?: ArtifactDocument | null;
  getExecutor: (state: FilingBashState) => SandboxExecutor;
  shadowReserve?: () => Promise<boolean>;
}): Promise<PiLoaded<FilingBashState>> {
  const [{ effectiveProviderFor, modelFor, reasoningFor }, { recordRunTurn }] = await Promise.all([
    import("../../../ai/config.ts"),
    import("./store.ts"),
  ]);
  const { env, spec, profile, snapshot, publicationBases, priorSnapshots, baseDocument, getExecutor, shadowReserve } = options;
  const recipe = filingBashRecipe({
    env,
    spec,
    profile,
    snapshot,
    publicationBases,
    priorSnapshots,
    baseDocument,
    getExecutor,
  });
  const model = spec.shadow ? spec.shadowModel ?? modelFor(env, "filing") : modelFor(env, "filing");
  const effort = spec.shadow ? spec.shadowEffort ?? reasoningFor(env, "filing") : reasoningFor(env, "filing");
  return {
    recipe,
    input: spec,
    model,
    effort,
    ...(spec.shadow ? {} : { providerId: effectiveProviderFor(env, "filing") }),
    ledger: { kind: "filing", ticker: spec.ticker, runId: spec.sessionId },
    ...(shadowReserve ? { strictBudget: true as const, reserve: shadowReserve } : {}),
    hydrate: (s) => {
      s.web ??= {};
      s.composer.publicationBases ??= [...publicationBases];
    },
    record: (entry) => {
      if (env.DB) void recordRunTurn(env.DB, spec.sessionId, entry);
    },
    onSessionTrace: async (trace, s) => {
      await recordBashSessionTrace(env, spec, profile, trace, s);
    },
  };
}
