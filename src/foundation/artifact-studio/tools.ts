import { z } from "zod";
import { ARTIFACT_BLOCK_ID, type ArtifactDiagram } from "../publishing/artifact-contract.ts";
import { validateDiagramSvg } from "../publishing/artifact-runtime/diagram.ts";
import type { AnyTool } from "../../ai/tools/registry.ts";
import type { ComposerState } from "../publishing/artifact/document.ts";
import type { VisualQaConsultResult } from "./visual-qa-agent.ts";
import { consultStageDesigner, type DesignerConsultResult, type DesignerMode } from "./designer-agent.ts";
import { consultVisualQa } from "./visual-qa-agent.ts";
import type { VisualRubric } from "../visual-qa/index.ts";
import type { JudgeEnv } from "../publishing/artifact/openai.ts";
import type { BrowserWorker } from "@cloudflare/puppeteer";
import type { StudioTransport } from "./subagent-loop.ts";
import { ensureStudioState, type StudioBriefFigure, type StudioBriefSection, type StudioResearchBrief } from "./types.ts";

export type StudioToolsConfig<S extends { composer: ComposerState }> = {
  env: JudgeEnv & { BROWSER?: BrowserWorker };
  ledger: { ticker: string; runId?: string };
  sectorGuide?: string;
  rubric?: VisualRubric;
  requiredBlocks?: (state: S) => readonly string[];
  maxDesignerCalls?: number;
  maxQaCalls?: number;
  readSource(id: string, state: S): Promise<{ title: string; text: string } | null>;
  resolveSource?: (id: string, state: S) => Promise<boolean>;
  saveBlock(
    state: S,
    id: string,
    html: string,
    afterId: string,
    via: string,
    requireFactLock: boolean,
  ): Promise<{ ok: boolean; observation: string }>;
  compileChart?: (spec: Record<string, unknown>, state: S) => Promise<{ ok: boolean; observation: string; id?: string }> | { ok: boolean; observation: string; id?: string };
  saveDraft(state: S): Promise<{ version: number; hash: string }>;
  renderUrl(state: S, version: number): Promise<string>;
  recordQaCheck?(state: S, version: number, round: number, payload: unknown): Promise<void>;
  designerTransport?: StudioTransport;
  qaTransport?: StudioTransport;
};

type ToolResult = { observation: string; error?: boolean };
const ok = (observation: string): ToolResult => ({ observation });
const fail = (observation: string): ToolResult => ({ observation, error: true });
const str = (v: unknown) => (typeof v === "string" ? v : "");

function tool<S>(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[],
  run: (args: Record<string, unknown>, state: S) => Promise<ToolResult> | ToolResult,
  timeoutMs = 5 * 60_000,
): AnyTool<S> {
  return {
    name,
    description,
    strict: false,
    timeoutMs,
    schema: { name, description, input_schema: { type: "object", properties, required } },
    parameters: z.record(z.string(), z.unknown()),
    execute: (args: Record<string, unknown>, ctx: { state: S }) => run(args, ctx.state),
    observe: (_args: unknown, value: ToolResult) => value.observation,
  };
}

export function createAddDiagramTool<S extends { composer: ComposerState }>(): AnyTool<S> {
  return tool<S>(
    "add_diagram",
    "Validate and store a custom conceptual/causal SVG diagram (flywheel, architecture, cash bridge, scenario flow) authored with site theme CSS variables (var(--foreground), var(--chart-1)...). On success, place it in a block with <figure data-diagram=\"id\"></figure>.",
    {
      id: { type: "string" },
      title: { type: "string" },
      svg: { type: "string" },
      caption: { type: "string" },
    },
    ["id", "title", "svg"],
    (args, state) => {
      const id = str(args.id).trim();
      const title = str(args.title).trim();
      const caption = str(args.caption).trim();
      if (!ARTIFACT_BLOCK_ID.test(id)) return fail("Diagram id must be a lowercase slug (e.g. cash-bridge).");
      if (!title) return fail("Diagram title is required.");
      const checked = validateDiagramSvg(str(args.svg));
      if (checked.errors.length) {
        return fail(`Diagram "${id}" did not pass SVG/theme checks:\n${checked.errors.map(e => `- ${e}`).join("\n")}`);
      }
      const entry: ArtifactDiagram = { id, title, svg: checked.svg, ...(caption ? { caption } : {}) };
      (state.composer.diagrams ??= {})[id] = entry;
      return ok(`Diagram "${id}" saved. Place it in a block with <figure data-diagram="${id}"></figure>.`);
    },
  );
}

function formatDesignerReply(res: DesignerConsultResult): string {
  const lines = [res.reply];
  lines.push(`Changed blocks: ${res.changedBlocks.length ? res.changedBlocks.join(", ") : "none"}`);
  if (res.addedCharts.length) lines.push(`Added charts: ${res.addedCharts.join(", ")}`);
  if (res.addedDiagrams.length) lines.push(`Added diagrams: ${res.addedDiagrams.join(", ")}`);
  lines.push(`Content/facts modified: ${res.contentChanged ? "yes (semantic check required on affected blocks)" : "no (layout/diagrams only; semantic audit preserved)"}`);
  if (res.needsDecision) lines.push(`Designer asks for your decision: ${res.needsDecision}`);
  return lines.join("\n");
}

function formatQaReply(res: VisualQaConsultResult): string {
  const r = res.report;
  const header = `QA Report ${r.id} (round ${r.round}): ${r.passed ? "PASSED" : "NEEDS FIXES"}`;
  const scores = r.scores
    ? `Scores: ${Object.entries(r.scores).map(([k, v]) => `${k} ${v}`).join(", ")}`
    : `Visual scoring: ${r.visualReviewed ? "completed" : "L0+L1 deterministic only"}`;
  const lines = [header, scores, `Summary: ${r.summary}`];
  if (r.unavailable) lines.push(`Notice: ${r.unavailable}`);
  if (r.issues.length) {
    lines.push("Issues:");
    for (const [i, issue] of r.issues.slice(0, 20).entries()) {
      lines.push(`${i + 1}. [${issue.block}${issue.viewport ? ` | ${issue.viewport}` : ""} | ${issue.kind}/${issue.severity}] ${issue.problem}${issue.suggestion ? ` -> Fix: ${issue.suggestion}` : ""}`);
    }
  } else {
    lines.push("Issues: none.");
  }
  return lines.join("\n");
}

/** Creates the Lead Agent's collaboration tools (`talk_to_designer` + `talk_to_visual_qa`). */
export function createStudioTools<S extends { composer: ComposerState }>(config: StudioToolsConfig<S>): AnyTool<S>[] {
  const maxDesigner = config.maxDesignerCalls ?? 6;
  const maxQa = config.maxQaCalls ?? 4;

  return [
    tool<S>(
      "set_research_brief",
      "Publish your verified Research Brief (headline, thesis, visualDirection, and section-by-section facts/figures/tables/chart & diagram ideas/sourceIds) into the shared ArtifactWorkspace so the Stage Designer subagent can author the complete visual HTML report.",
      {
        headline: { type: "string" },
        thesis: { type: "string" },
        visualDirection: { type: "string" },
        sections: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              intent: { type: "string" },
              priority: { type: "string", enum: ["hero", "core", "supporting", "appendix"] },
              keyPoints: { type: "array", items: { type: "string" } },
              keyFigures: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    label: { type: "string" },
                    value: { type: "string" },
                    ref: { type: "string" },
                    change: { type: "string" },
                    polarity: { type: "string", enum: ["positive", "negative", "risk", "neutral"] },
                  },
                  required: ["label", "value"],
                },
              },
              tables: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    title: { type: "string" },
                    columns: { type: "array", items: { type: "string" } },
                    rows: { type: "array", items: { type: "array", items: { type: "string" } } },
                    sourceIds: { type: "array", items: { type: "string" } },
                  },
                  required: ["title", "columns", "rows"],
                },
              },
              chartIdeas: { type: "array", items: { type: "string" } },
              diagramIdeas: { type: "array", items: { type: "string" } },
              sourceIds: { type: "array", items: { type: "string" } },
            },
            required: ["id", "title", "intent", "priority", "keyPoints", "sourceIds"],
          },
        },
      },
      ["headline", "thesis", "sections"],
      async (args, state) => {
        const headline = str(args.headline).trim();
        const thesis = str(args.thesis).trim();
        const visualDirection = str(args.visualDirection).trim();
        const rawSections = Array.isArray(args.sections) ? (args.sections as Array<Record<string, unknown>>) : [];
        if (!headline || !thesis) return fail("set_research_brief requires non-empty headline and thesis.");
        if (!rawSections.length) return fail("set_research_brief requires at least one section.");

        const errors: string[] = [];
        const seenIds = new Set<string>();
        const sections: StudioBriefSection[] = [];
        const resolveRef = async (ref: string) => {
          if (state.composer.sources[ref] !== undefined) return true;
          if (config.resolveSource) return await config.resolveSource(ref, state).catch(() => false);
          return false;
        };

        for (const [idx, raw] of rawSections.entries()) {
          const id = str(raw?.id).trim();
          const title = str(raw?.title).trim();
          const intent = str(raw?.intent).trim();
          const prio = str(raw?.priority).trim();
          const priority = (prio === "hero" || prio === "core" || prio === "supporting" || prio === "appendix") ? prio : "core";
          if (!ARTIFACT_BLOCK_ID.test(id)) errors.push(`section[${idx}] invalid block id "${id}"`);
          if (seenIds.has(id)) errors.push(`duplicate section id "${id}"`);
          seenIds.add(id);
          if (!title || !intent) errors.push(`section "${id || idx}" requires title and intent`);

          const keyPoints = Array.isArray(raw?.keyPoints) ? raw.keyPoints.map(v => String(v).trim()).filter(Boolean) : [];
          const sourceIds = Array.isArray(raw?.sourceIds) ? raw.sourceIds.map(v => String(v).trim()).filter(Boolean) : [];
          for (const sid of sourceIds) {
            if (!(await resolveRef(sid))) errors.push(`section "${id}": unknown sourceId "${sid}"`);
          }
          const rawFigures = Array.isArray(raw?.keyFigures) ? (raw.keyFigures as Array<Record<string, unknown>>) : [];
          const keyFigures: StudioBriefFigure[] = [];
          for (const fig of rawFigures) {
            const label = str(fig?.label).trim();
            const value = str(fig?.value).trim();
            const ref = str(fig?.ref).trim() || undefined;
            if (ref && !(await resolveRef(ref))) errors.push(`section "${id}" figure "${label}": unknown ref "${ref}"`);
            const change = str(fig?.change).trim() || undefined;
            const pol = str(fig?.polarity).trim();
            const polarity: StudioBriefFigure["polarity"] = (pol === "positive" || pol === "negative" || pol === "risk" || pol === "neutral") ? pol : undefined;
            if (label && value) keyFigures.push({ label, value, ...(ref ? { ref } : {}), ...(change ? { change } : {}), ...(polarity ? { polarity } : {}) });
          }
          const rawTables = Array.isArray(raw?.tables) ? (raw.tables as Array<Record<string, unknown>>) : [];
          const tables = rawTables
            .map(t => ({
              title: str(t?.title).trim(),
              columns: Array.isArray(t?.columns) ? t.columns.map(c => String(c)) : [],
              rows: Array.isArray(t?.rows) ? t.rows.map(r => (Array.isArray(r) ? r.map(c => String(c)) : [])) : [],
              ...(Array.isArray(t?.sourceIds) ? { sourceIds: t.sourceIds.map(s => String(s)) } : {}),
            }))
            .filter(t => t.title && t.columns.length);
          const chartIdeas = Array.isArray(raw?.chartIdeas) ? raw.chartIdeas.map(v => String(v).trim()).filter(Boolean) : undefined;
          const diagramIdeas = Array.isArray(raw?.diagramIdeas) ? raw.diagramIdeas.map(v => String(v).trim()).filter(Boolean) : undefined;

          sections.push({
            id,
            title,
            intent,
            priority,
            keyPoints,
            ...(keyFigures.length ? { keyFigures } : {}),
            ...(tables.length ? { tables } : {}),
            ...(chartIdeas?.length ? { chartIdeas } : {}),
            ...(diagramIdeas?.length ? { diagramIdeas } : {}),
            sourceIds,
          });
        }

        if (errors.length) {
          return fail(`Research Brief rejected:\n${errors.slice(0, 15).map(e => `- ${e}`).join("\n")}`);
        }
        const required = config.requiredBlocks ? [...config.requiredBlocks(state)] : [];
        const missingReq = required.filter(id => !seenIds.has(id));
        const brief: StudioResearchBrief = {
          headline,
          thesis,
          ...(visualDirection ? { visualDirection } : {}),
          sections,
          updatedAt: new Date().toISOString(),
        };
        ensureStudioState(state.composer).brief = brief;
        return ok(
          `Saved Research Brief (${sections.length} section(s): ${sections.map(s => s.id).join(", ")}).`
          + (missingReq.length ? ` Note: required section(s) not yet in brief: ${missingReq.join(", ")}.` : " Now call talk_to_designer with mode=\"draft\"."),
        );
      },
    ),
    tool<S>(
      "talk_to_designer",
      "Collaborate with the persistent Stage Designer subagent on the shared ArtifactDocument. In Option-A workflow, call set_research_brief first and invoke talk_to_designer(mode='draft') to author ALL visual HTML blocks & custom SVG diagrams; use mode='revise' when updating substance, or mode='polish_layout_only' when applying Visual QA layout fixes with strict Fact-Lock.",
      {
        message: { type: "string", description: "Instructions, visual priorities, data emphasis, or QA feedback for the designer." },
        focusBlocks: { type: "array", items: { type: "string" } },
        mode: { type: "string", enum: ["draft", "revise", "polish_layout_only"] },
      },
      ["message", "mode"],
      async (args, state) => {
        const message = str(args.message).trim();
        if (!message) return fail("message is required.");
        const rawMode = str(args.mode);
        const mode: DesignerMode = rawMode === "draft" || rawMode === "polish_layout_only" ? rawMode : "revise";
        const studio = ensureStudioState(state.composer);
        if ((studio.designerSession?.calls ?? 0) >= maxDesigner) {
          return fail(`Stage Designer consultation limit reached (${maxDesigner}); finalize directly with edit_block or finish.`);
        }
        const focusBlocks = Array.isArray(args.focusBlocks) ? args.focusBlocks.map(v => String(v)) : undefined;
        const res = await consultStageDesigner(
          {
            env: config.env,
            state: state.composer,
            ledger: config.ledger,
            sectorGuide: config.sectorGuide,
            requiredBlocks: config.requiredBlocks ? config.requiredBlocks(state) : undefined,
            readSource: id => config.readSource(id, state),
            saveBlock: (id, html, afterId, via, requireFactLock) =>
              config.saveBlock(state, id, html, afterId, via, requireFactLock),
            ...(config.compileChart ? { compileChart: (spec: Record<string, unknown>) => config.compileChart!(spec, state) } : {}),
            transport: config.designerTransport,
          },
          { message, mode, ...(focusBlocks?.length ? { focusBlocks } : {}) },
        );
        return ok(formatDesignerReply(res));
      },
    ),
    tool<S>(
      "talk_to_visual_qa",
      "Ask the independent Visual QA subagent to run L0 static checks, headless Chromium multi-viewport measurements (overflow, collisions, interactions), and visual screenshot review on the current shared workspace. Returns a structured report id and block-level issues without touching content or semantic audit.",
      {
        message: { type: "string", description: "Optional focus areas or questions for Visual QA." },
        focusBlocks: { type: "array", items: { type: "string" } },
      },
      [],
      async (args, state) => {
        if (!state.composer.blocks.length) {
          return fail("Write at least one block (or consult talk_to_designer) before calling talk_to_visual_qa.");
        }
        const studio = ensureStudioState(state.composer);
        if ((studio.qaSession?.calls ?? 0) >= maxQa) {
          return fail(`Visual QA consultation limit reached (${maxQa}); call finish to run the final gate.`);
        }
        const message = str(args.message).trim() || undefined;
        const focusBlocks = Array.isArray(args.focusBlocks) ? args.focusBlocks.map(v => String(v)) : undefined;
        const res = await consultVisualQa(
          {
            env: config.env,
            state: state.composer,
            ledger: config.ledger,
            rubric: config.rubric,
            saveDraft: () => config.saveDraft(state),
            renderUrl: version => config.renderUrl(state, version),
            ...(config.recordQaCheck
              ? { recordCheck: (version, round, payload) => config.recordQaCheck!(state, version, round, payload) }
              : {}),
            transport: config.qaTransport,
          },
          { ...(message ? { message } : {}), ...(focusBlocks?.length ? { focusBlocks } : {}) },
        );
        return ok(formatQaReply(res));
      },
    ),
  ];
}
