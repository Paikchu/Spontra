import type { BrowserWorker } from "@cloudflare/puppeteer";
import type { JudgeEnv } from "../publishing/artifact/openai.ts";
import { issueKey, type ComposerState, type TrackedIssue } from "../publishing/artifact/document.ts";
import {
  DEFAULT_ARTIFACT_RUBRIC,
  DEFAULT_VIEWPORTS,
  probeInlineArtifact,
  probeRenderedArtifact,
  runStaticArtifactAudit,
  visualPasses,
  type ProbeResult,
  type QaShot,
  type QaViewport,
  type VisualRubric,
} from "../visual-qa/index.ts";
import { documentRenderDigest } from "./fingerprint.ts";
import { runStudioSubagent, studioSubagentConfigured, type StudioTool, type StudioTransport } from "./subagent-loop.ts";
import { createSubagentSession, ensureStudioState, type StudioQaReport } from "./types.ts";

export type VisualQaRequest = {
  message?: string;
  focusBlocks?: string[];
  strict?: boolean;
};

export type VisualQaConsultResult = {
  report: StudioQaReport;
  turnsExecuted: number;
};

export type VisualQaAgentContext = {
  env: JudgeEnv & { BROWSER?: BrowserWorker };
  state: ComposerState;
  ledger: { ticker: string; runId?: string };
  rubric?: VisualRubric;
  viewports?: readonly QaViewport[];
  saveDraft?: () => Promise<{ version: number; hash: string }>;
  renderUrl?: (version: number) => Promise<string>;
  inlineDocument?: () => Promise<{ html: string; css: string; lang?: string }>;
  recordCheck?: (version: number, round: number, payload: unknown) => Promise<void>;
  probeFn?: (
    url: string,
    blocks: readonly string[],
    options: { viewports: readonly QaViewport[]; expectedHash?: string; strict?: boolean; rubric?: VisualRubric; focusBlocks?: readonly string[] },
  ) => Promise<ProbeResult>;
  transport?: StudioTransport;
  maxTurns?: number;
  timeoutMs?: number;
};

const VISUAL_QA_SYSTEM = (rubric: VisualRubric, blockIds: readonly string[], viewports: readonly QaViewport[]): string => {
  const extra = rubric.extraPrompt ? `\n${rubric.extraPrompt}` : "";
  return `${rubric.systemPrompt}${extra}

You are operating as an interactive Visual QA Subagent inspecting a live multi-viewport artifact draft.
Recommended workflow:
1. Call \`run_static_audit\` (L0, 0 tokens) to catch invalid markup, missing diagram/chart bindings, or static anti-patterns.
2. Call \`run_browser_probe\` (L1, 0 tokens) to measure real DOM geometry, horizontal overflow, clipped text, SVG/text label collisions, theme color compliance, and interactive slot behavior across viewports, and receive a catalog of block screenshots.
3. Call \`read_block_html\` (read-only) if needed to inspect exact HTML/classes of any block flagged by L0/L1, and call \`inspect_screenshots\` selectively on key or suspect screenshot keys (up to 8 at a time) to inspect layout rhythm, whitespace balance, contrast, and visual hierarchy.
4. Always finish by calling \`submit_qa_report\` with 0-10 scores across \`layout\`, \`hierarchy\`, \`density\`, \`consistency\`, \`readability\`, a concise executive summary, and concrete block-level issues & fixes.

Strict identifier rules:
- Every issue.block MUST be one of ${JSON.stringify([...blockIds])} (never "*", "all", or unknown slugs).
- Every issue.viewport MUST be one of ${JSON.stringify(viewports.map(v => v.name))}.
- Never suppress deterministic L0/L1 measured blockers; they are merged automatically into your report.`;
};

const str = (v: unknown) => (typeof v === "string" ? v : "");

function mergeDeterministicIssues(
  staticIssues: readonly TrackedIssue[],
  probeIssues: readonly TrackedIssue[],
  visualIssues: readonly TrackedIssue[],
): TrackedIssue[] {
  const out: TrackedIssue[] = [];
  const seen = new Set<string>();
  for (const issue of [...staticIssues, ...probeIssues, ...visualIssues]) {
    if (seen.has(issue.key)) continue;
    seen.add(issue.key);
    out.push(issue);
  }
  return out;
}

function syncComposerOpenIssues(state: ComposerState, issues: readonly TrackedIssue[]) {
  for (const id of Object.keys(state.open)) {
    state.open[id] = state.open[id]!.filter(i => i.kind === "content");
    if (!state.open[id]!.length) delete state.open[id];
  }
  for (const issue of issues) {
    if (issue.severity !== "minor" || issue.kind === "interaction") {
      (state.open[issue.block] ??= []).push(issue);
    }
  }
}

export async function consultVisualQa(
  ctx: VisualQaAgentContext,
  request: VisualQaRequest = {},
): Promise<VisualQaConsultResult> {
  if (!ctx.state.blocks.length) {
    throw new Error("Cannot run Visual QA before any block is written to the workspace.");
  }
  const studio = ensureStudioState(ctx.state);
  const session = (studio.qaSession ??= createSubagentSession());
  const round = studio.qaReports.length + 1;
  const reportId = `qa-${round}`;
  const rubric = ctx.rubric ?? DEFAULT_ARTIFACT_RUBRIC;
  const viewports = ctx.viewports?.length ? [...ctx.viewports] : DEFAULT_VIEWPORTS;
  const blockIds = ctx.state.blocks.map(b => b.id);
  const knownBlocks = new Set(blockIds);

  let staticIssues: TrackedIssue[] | null = null;
  let latestProbe: {
    version: number;
    hash: string;
    result: ProbeResult;
    shotsByKey: Map<string, QaShot>;
  } | null = null;

  const ensureStatic = () => (staticIssues ??= runStaticArtifactAudit(ctx.state));
  const ensureProbe = async (override?: { focusBlocks?: string[]; viewports?: string[] }) => {
    const activeFocus = override?.focusBlocks?.length ? override.focusBlocks : request.focusBlocks;
    const activeViewports = override?.viewports?.length
      ? viewports.filter(v => override.viewports!.includes(v.name))
      : viewports;
    const resolvedViewports = activeViewports.length ? activeViewports : viewports;
    if (latestProbe && !override?.focusBlocks?.length && !override?.viewports?.length) return latestProbe;

    let version = ctx.state.published?.version ?? 0;
    let hash = "inline";
    let result: ProbeResult;

    if (ctx.saveDraft && ctx.renderUrl) {
      const draft = await ctx.saveDraft();
      version = draft.version;
      hash = draft.hash;
      const url = await ctx.renderUrl(version);
      result = ctx.probeFn
        ? await ctx.probeFn(url, blockIds, { viewports: resolvedViewports, expectedHash: hash, strict: request.strict, rubric, focusBlocks: activeFocus })
        : await probeRenderedArtifact(ctx.env.BROWSER, url, blockIds, { viewports: resolvedViewports, expectedHash: hash, strict: request.strict, rubric, focusBlocks: activeFocus });
    } else if (ctx.inlineDocument) {
      const inlineDoc = await ctx.inlineDocument();
      result = ctx.probeFn
        ? await ctx.probeFn("about:inline", blockIds, { viewports: resolvedViewports, strict: request.strict, rubric, focusBlocks: activeFocus })
        : await probeInlineArtifact(ctx.env.BROWSER, inlineDoc, blockIds, { viewports: resolvedViewports, strict: request.strict, rubric, focusBlocks: activeFocus });
    } else {
      throw new Error("VisualQaAgentContext requires either { saveDraft, renderUrl } or inlineDocument().");
    }

    const shotsByKey = new Map<string, QaShot>();
    result.shots.forEach((shot, index) => {
      shotsByKey.set(`shot-${index + 1}`, shot);
    });
    latestProbe = { version, hash, result, shotsByKey };
    return latestProbe;
  };

  const finalizeReport = async (params: {
    visualReviewed: boolean;
    scores: Record<string, number> | null;
    visualIssues: TrackedIssue[];
    summary: string;
  }): Promise<StudioQaReport> => {
    const l0 = ensureStatic();
    const l1 = latestProbe?.result ?? null;
    const merged = mergeDeterministicIssues(l0, l1?.issues ?? [], params.visualIssues);
    const hasBlocking = merged.some(i => i.severity === "blocker" || i.kind === "interaction");
    const hasMajor = merged.some(i => i.severity === "major");
    const unavailable = l1?.unavailable ?? null;
    const scoreOk = params.scores === null ? !request.strict : visualPasses(params.scores, rubric);
    const passed = !unavailable && !hasBlocking && !hasMajor && scoreOk;

    syncComposerOpenIssues(ctx.state, merged);
    if (passed && !request.focusBlocks?.length) {
      studio.renderPassDigest = await documentRenderDigest(ctx.state);
    } else if (!passed) {
      studio.renderPassDigest = null;
    }

    const report: StudioQaReport = {
      id: reportId,
      at: new Date().toISOString(),
      round,
      passed,
      visualReviewed: params.visualReviewed,
      scores: params.scores,
      issues: merged,
      summary: params.summary,
      viewports: viewports.map(v => v.name),
      ...(request.focusBlocks?.length ? { focusBlocks: request.focusBlocks } : {}),
      ...(unavailable ? { unavailable } : {}),
    };
    studio.qaReports.push(report);
    if (studio.qaReports.length > 20) studio.qaReports.splice(0, studio.qaReports.length - 20);
    if (ctx.recordCheck && latestProbe) {
      await ctx.recordCheck(latestProbe.version, round, {
        studioQa: true,
        reportId,
        scores: report.scores,
        unavailable: report.unavailable ?? null,
        shots: l1?.shots.length ?? 0,
        covered: l1?.covered ?? {},
        issues: report.issues,
        errors: l1?.errors ?? [],
      }).catch(() => undefined);
    }
    return report;
  };

  // Deterministic L0 + L1 fallback when artifact-visual provider/model is unconfigured.
  if (!ctx.transport && !studioSubagentConfigured(ctx.env, "artifact-visual")) {
    const l0 = ensureStatic();
    const probe = await ensureProbe();
    const all = mergeDeterministicIssues(l0, probe.result.issues, []);
    const report = await finalizeReport({
      visualReviewed: false,
      scores: null,
      visualIssues: [],
      summary: probe.result.unavailable
        ? `Static check (${l0.length} issue(s)); browser probe unavailable (${probe.result.unavailable}).`
        : `Completed deterministic L0+L1 QA (${all.length} measured issue(s)); L2 vision model is not configured.`,
    });
    studio.dialogue.push({
      at: report.at,
      peer: "visual-qa",
      prompt: (request.message ?? "Run Visual QA").slice(0, 1000),
      reply: report.summary.slice(0, 1000),
      reportId: report.id,
    });
    return { report, turnsExecuted: 0 };
  }

  let submittedReport: StudioQaReport | null = null;
  const tools: StudioTool[] = [
    {
      name: "read_workspace_outline",
      description: "List current block ids, titles, character lengths, chart ids, diagram ids, and prior QA report summaries.",
      parameters: {},
      required: [],
      execute() {
        return {
          observation: JSON.stringify({
            blocks: ctx.state.blocks.map(b => ({ id: b.id, title: b.title, state: b.state, chars: b.html.length })),
            charts: Object.keys(ctx.state.charts),
            diagrams: Object.keys(ctx.state.diagrams ?? {}),
            priorReports: studio.qaReports.slice(-3).map(r => ({ id: r.id, passed: r.passed, scores: r.scores, issues: r.issues.length })),
          }, null, 2),
        };
      },
    },
    {
      name: "read_block_html",
      description: "Read-only inspection of one block's HTML to diagnose measured overflow, collision, or slot wiring issues.",
      parameters: { id: { type: "string" } },
      required: ["id"],
      execute(args) {
        const id = str(args.id).trim();
        const block = ctx.state.blocks.find(b => b.id === id);
        if (!block) return { observation: `No block "${id}".`, error: true };
        return { observation: block.html.slice(0, 16_000) };
      },
    },
    {
      name: "run_static_audit",
      description: "Run deterministic L0 static checks (HTML/CSS rules, chart/diagram validation, SVG security, anti-patterns).",
      parameters: {},
      required: [],
      execute() {
        const issues = ensureStatic();
        return {
          observation: JSON.stringify({
            issueCount: issues.length,
            issues: issues.map(i => ({ block: i.block, severity: i.severity, problem: i.problem, suggestion: i.suggestion ?? null })),
          }, null, 2),
        };
      },
    },
    {
      name: "run_browser_probe",
      description: "Render the current draft in headless Chromium across desktop/mobile & light/dark viewports, collect real DOM/SVG geometry & interactive probe issues, and return the screenshot key catalog.",
      parameters: {
        focusBlocks: { type: "array", items: { type: "string" } },
        viewports: { type: "array", items: { type: "string" } },
      },
      required: [],
      async execute(args) {
        const focusBlocks = Array.isArray(args.focusBlocks) ? args.focusBlocks.map(v => String(v)) : undefined;
        const targetViewports = Array.isArray(args.viewports) ? args.viewports.map(v => String(v)) : undefined;
        const probe = await ensureProbe({ focusBlocks, viewports: targetViewports });
        const catalog = [...probe.shotsByKey.entries()].map(([key, s]) => ({
          key,
          block: s.block,
          viewport: s.viewport,
          part: s.part,
          height: Math.round(s.height),
        }));
        return {
          observation: JSON.stringify({
            version: probe.version,
            hash: probe.hash,
            unavailable: probe.result.unavailable,
            errors: probe.result.errors,
            measuredBlocks: probe.result.measured,
            measuredProblems: probe.result.issues.map(i => ({
              block: i.block,
              kind: i.kind,
              severity: i.severity,
              viewport: i.viewport ?? null,
              problem: i.problem,
            })),
            screenshots: catalog,
          }, null, 2),
        };
      },
    },
    {
      name: "inspect_screenshots",
      description: "Inspect up to 8 captured screenshots from the latest browser probe visually.",
      parameters: {
        keys: { type: "array", items: { type: "string" } },
      },
      required: ["keys"],
      async execute(args) {
        const probe = await ensureProbe();
        if (probe.result.unavailable) {
          return { observation: `Browser screenshots unavailable (${probe.result.unavailable}). Submit QA report from static + available measurements.` };
        }
        const keys = (Array.isArray(args.keys) ? args.keys : []).map(v => String(v)).slice(0, 8);
        const selected = keys
          .map(key => ({ key, shot: probe.shotsByKey.get(key) }))
          .filter((item): item is { key: string; shot: QaShot } => Boolean(item.shot));
        if (!selected.length) {
          return { observation: `No matching screenshot keys. Available keys: ${[...probe.shotsByKey.keys()].join(", ") || "none"}.`, error: true };
        }
        const summaryLines = selected.map(({ key, shot }) => `${key}: block=${shot.block}, viewport="${shot.viewport}", part=${shot.part}, height=${Math.round(shot.height)}px`);
        return {
          observation: `Attached ${selected.length} screenshot(s) for visual inspection.`,
          transientImages: selected.map(s => s.shot.image),
          transientSummary: `[inspected screenshots: ${summaryLines.join(" | ")}]`,
        };
      },
    },
    {
      name: "submit_qa_report",
      description: "Finalize and persist the structured QA verdict for the Lead Research Agent.",
      parameters: {
        scores: {
          type: "object",
          properties: {
            layout: { type: "number" },
            hierarchy: { type: "number" },
            density: { type: "number" },
            consistency: { type: "number" },
            readability: { type: "number" },
          },
          required: ["layout", "hierarchy", "density", "consistency", "readability"],
        },
        summary: { type: "string" },
        issues: {
          type: "array",
          items: {
            type: "object",
            properties: {
              block: { type: "string" },
              severity: { type: "string", enum: ["major", "minor"] },
              viewport: { type: "string" },
              problem: { type: "string" },
              suggestion: { type: "string" },
            },
            required: ["block", "severity", "viewport", "problem", "suggestion"],
          },
        },
      },
      required: ["scores", "summary", "issues"],
      async execute(args) {
        const rawScores = args.scores && typeof args.scores === "object" ? (args.scores as Record<string, unknown>) : null;
        const dims = Object.keys(rubric.weights);
        const parsedScores: Record<string, number> = {};
        if (!rawScores) return { observation: "scores object is required.", error: true };
        for (const d of dims) {
          const val = Number(rawScores[d]);
          if (!Number.isFinite(val) || val < 0 || val > 10) {
            return { observation: `Score "${d}" must be a number between 0 and 10.`, error: true };
          }
          parsedScores[d] = val;
        }
        const rawIssues = Array.isArray(args.issues) ? (args.issues as Array<Record<string, unknown>>) : [];
        const visualIssues: TrackedIssue[] = [];
        for (const item of rawIssues) {
          const block = str(item.block).trim();
          const viewport = str(item.viewport).trim();
          const severity = str(item.severity) === "minor" ? "minor" : "major";
          const problem = str(item.problem).trim();
          const suggestion = str(item.suggestion).trim();
          if (!knownBlocks.has(block)) {
            return { observation: `Invalid issue.block "${block}". Must be one of ${JSON.stringify(blockIds)}.`, error: true };
          }
          if (!viewports.some(v => v.name === viewport)) {
            return { observation: `Invalid issue.viewport "${viewport}". Must be one of ${JSON.stringify(viewports.map(v => v.name))}.`, error: true };
          }
          if (!problem) continue;
          visualIssues.push({
            block,
            kind: "visual",
            severity,
            viewport,
            problem,
            ...(suggestion ? { suggestion } : {}),
            key: issueKey(block, `visual ${problem}`),
          });
        }
        const summary = str(args.summary).trim() || "Visual QA review completed.";
        submittedReport = await finalizeReport({
          visualReviewed: true,
          scores: parsedScores,
          visualIssues,
          summary,
        });
        return {
          observation: `QA report ${submittedReport.id} recorded (passed=${submittedReport.passed}).`,
          terminal: true,
          terminalResult: { reply: summary, reportId: submittedReport.id },
        };
      },
    },
  ];

  const userMessage = [
    request.focusBlocks?.length ? `Focus blocks: ${request.focusBlocks.join(", ")}` : null,
    request.message?.trim() || "Inspect the current artifact across desktop and mobile viewports and return a structured QA report.",
  ].filter(Boolean).join("\n");

  const run = await runStudioSubagent({
    env: ctx.env,
    toolSlot: "artifact-visual",
    stagePrefix: "artifact-visual-qa",
    system: VISUAL_QA_SYSTEM(rubric, blockIds, viewports),
    session,
    userMessage,
    tools,
    maxTurns: ctx.maxTurns ?? 6,
    timeoutMs: ctx.timeoutMs ?? 4 * 60_000,
    ledger: { kind: "artifact-visual-qa", ticker: ctx.ledger.ticker, ...(ctx.ledger.runId ? { runId: ctx.ledger.runId } : {}) },
    transport: ctx.transport,
  });

  if (!submittedReport) {
    const l0 = ensureStatic();
    const probeSnapshot = latestProbe ?? (await ensureProbe().catch(() => null));
    const l1 = probeSnapshot?.result ?? null;
    const totalMeasured = mergeDeterministicIssues(l0, l1?.issues ?? [], []);
    submittedReport = await finalizeReport({
      visualReviewed: false,
      scores: null,
      visualIssues: [],
      summary: run.reply || `Visual QA stopped before submit_qa_report (${run.stopReason}); recorded ${totalMeasured.length} deterministic issue(s).`,
    });
  }

  studio.dialogue.push({
    at: submittedReport.at,
    peer: "visual-qa",
    prompt: userMessage.slice(0, 1000),
    reply: submittedReport.summary.slice(0, 1000),
    reportId: submittedReport.id,
  });
  if (studio.dialogue.length > 40) studio.dialogue.splice(0, studio.dialogue.length - 40);

  return { report: submittedReport, turnsExecuted: run.turnsExecuted };
}
