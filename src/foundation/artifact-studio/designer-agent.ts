import {
  ARTIFACT_BLOCK_ID,
  ARTIFACT_LAYOUT_LIMITS,
  ARTIFACT_PATTERNS,
  type ArtifactDiagram,
} from "../publishing/artifact-contract.ts";
import { validateDiagramSvg } from "../publishing/artifact-runtime/diagram.ts";
import type { JudgeEnv } from "../publishing/artifact/openai.ts";
import type { ComposerState } from "../publishing/artifact/document.ts";
import { documentContentDigest } from "./fingerprint.ts";
import { runStudioSubagent, studioSubagentConfigured, type StudioTool, type StudioTransport } from "./subagent-loop.ts";
import { createSubagentSession, ensureStudioState } from "./types.ts";

export type DesignerMode = "draft" | "revise" | "polish_layout_only";

export type DesignerRequest = {
  message: string;
  focusBlocks?: string[];
  mode: DesignerMode;
};

export type DesignerConsultResult = {
  reply: string;
  changedBlocks: string[];
  addedCharts: string[];
  addedDiagrams: string[];
  contentChanged: boolean;
  needsDecision?: string;
  turnsExecuted: number;
};

export type DesignerAgentContext = {
  env: JudgeEnv;
  state: ComposerState;
  ledger: { ticker: string; runId?: string };
  sectorGuide?: string;
  requiredBlocks?: readonly string[];
  readSource(id: string): Promise<{ title: string; text: string } | null>;
  saveBlock(
    id: string,
    html: string,
    afterId: string,
    via: string,
    requireFactLock: boolean,
  ): Promise<{ ok: boolean; observation: string }>;
  compileChart?: (spec: Record<string, unknown>) => Promise<{ ok: boolean; observation: string; id?: string }> | { ok: boolean; observation: string; id?: string };
  transport?: StudioTransport;
  maxTurns?: number;
  timeoutMs?: number;
};

const DESIGNER_SYSTEM = (ctx: DesignerAgentContext, mode: DesignerMode): string => {
  const requiredNote = ctx.requiredBlocks?.length
    ? `\nRequired section ids for this artifact kind: ${JSON.stringify([...ctx.requiredBlocks])}.`
    : "";
  const lockNote = mode === "polish_layout_only"
    ? "MODE IS polish_layout_only (STRICT FACT-LOCK): You MUST preserve all existing prose, numbers, <data data-ref>, quotes, cited sources, tooltips, and <figure data-chart> references verbatim. Only refactor HTML containers, Tailwind utility classes, grids, tabs, accordions, collapsibles, typography hierarchy, and custom conceptual <figure data-diagram> SVGs. Any modification to words/numbers/bindings will be rejected."
    : mode === "draft"
      ? "MODE IS draft (Option-A Full Authoring): Read the Lead Researcher's structured brief (`read_brief`) and `read_workspace` first. Honor every section's `priority` (`hero`, `core`, `supporting`, `appendix`), faithfully include every `keyFigures`, `tables`, and `sourceIds` using `<data value=\"...\" data-ref=\"SOURCE_ID\">` and `data-source=\"SOURCE_ID\"` (verify wording/units via `read_source` if uncertain), embed compiled charts from `read_workspace` (`<figure data-chart=\"id\"></figure>`), and craft custom theme-safe conceptual SVG diagrams (`add_diagram`) wherever `diagramIdeas` or causal clarity benefits. Never invent unverified figures."
      : "MODE IS revise: Update the named blocks according to the Lead Researcher's instructions while keeping unaffected blocks intact.";

  const sectorNote = ctx.sectorGuide ? `\n\nSector Design Direction:\n${ctx.sectorGuide}` : "";

  return `You are the Stage Designer subagent of an analytical publishing platform. You collaborate with the Lead Research Agent on the shared ArtifactDocument rendered inside the sandboxed \`/artifact-frame\`.
You design editorial, information-rich visual layouts — not generic boxed dashboards. You have full creative freedom within the platform's Tailwind theme design system and custom SVG diagram canvas.${requiredNote}

${lockNote}

Capabilities & Guardrails:
1. Full Layout Freedom: Compose any Tailwind layout using the site theme utilities (e.g., typography, borders, grid/flex, @sm/@md/@lg container queries — NEVER sm:/md:/lg: viewport prefixes or dark: variants, because the stage is container-responsive and switches light/dark via CSS custom properties). No inline style="", no scripts, no Tailwind default color palette (use semantic tokens: foreground, muted-foreground, primary, border, card, muted, background, gain, loss, caution, brand, highlight, chart-1..chart-5).
2. Optional Fast Patterns: Built-in data-pattern shortcuts (${Object.keys(ARTIFACT_PATTERNS).join(", ")}) are available when helpful, or build bespoke grid/split/editorial compositions freely. Keep cards <= ${ARTIFACT_LAYOUT_LIMITS.cards}, badges <= ${ARTIFACT_LAYOUT_LIMITS.badges}, table columns <= ${ARTIFACT_LAYOUT_LIMITS.tableColumns}, and wrap tables inside <div data-slot="table-container">.
3. Interactive Slots: tabs (tabs-list, tabs-trigger, tabs-content), accordion / collapsible drawers, tooltips (<span data-slot="tooltip" data-content="...">), sortable tables (th[data-sort]), progress bars, carousels.
4. Visual Storytelling (Dual Chart + Diagram Track):
   - Financial time-series/comparison charts: embed existing charts listed in \`read_workspace\` or call \`add_chart\` (if enabled) and place \`<figure data-chart="id"></figure>\`.
   - Conceptual/causal/structural diagrams (flywheels, value chains, cash bridges, scenario trees): author custom vector SVGs via \`add_diagram\` using site CSS variables (var(--foreground), var(--muted-foreground), var(--border), var(--brand), var(--gain), var(--loss), var(--chart-1)..var(--chart-5), var(--fill), var(--background)), explicit numeric viewBox, generous label spacing so <text> labels never overlap on 390px screens, and place \`<figure data-diagram="id"></figure>\`. Never invent financial figures inside diagrams.
5. Collaboration: Inspect \`read_workspace\`, \`read_brief\`, \`read_block\`, \`read_qa_report\`, or \`read_source\` as needed. Make edits directly on the shared workspace, then finish by calling \`reply_to_lead\` with a concise summary (or ask a specific clarifying question via \`needsDecision\` if facts are ambiguous).${sectorNote}`;
};

const str = (v: unknown) => (typeof v === "string" ? v : "");

export async function consultStageDesigner(
  ctx: DesignerAgentContext,
  request: DesignerRequest,
): Promise<DesignerConsultResult> {
  if (!ctx.transport && !studioSubagentConfigured(ctx.env, "artifact-designer")) {
    throw new Error("artifact-designer model/provider is not configured; cannot start Stage Designer subagent");
  }

  const studio = ensureStudioState(ctx.state);
  const session = (studio.designerSession ??= createSubagentSession());
  const requireFactLock = request.mode === "polish_layout_only";

  const beforeContentDigest = await documentContentDigest(ctx.state);
  const beforeBlocks = new Map(ctx.state.blocks.map(b => [b.id, b.html]));
  const beforeOrder = ctx.state.blocks.map(b => b.id);
  const beforeCharts = new Set(Object.keys(ctx.state.charts));
  const beforeDiagrams = new Set(Object.keys(ctx.state.diagrams ?? {}));

  const requiredSet = new Set(ctx.requiredBlocks ?? []);

  const tools: StudioTool[] = [
    {
      name: "read_workspace",
      description: "Inspect the shared ArtifactWorkspace: requiredBlocks, briefSummary, blocks, charts (with compiled summaries), diagrams, registered sources, and recent QA reports.",
      parameters: {},
      required: [],
      execute() {
        const blocks = ctx.state.blocks.map(b => ({
          id: b.id,
          title: b.title,
          state: b.state,
          chars: b.html.length,
          sources: b.sources,
          openIssues: ctx.state.open[b.id]?.length ?? 0,
        }));
        const charts = Object.values(ctx.state.charts).map(c => ({
          id: c.id,
          title: c.title,
          summary: c.compiled?.summary ?? null,
          pointCount: c.points.length,
        }));
        const diagrams = Object.values(ctx.state.diagrams ?? {}).map(d => ({ id: d.id, title: d.title, caption: d.caption ?? null }));
        const sources = Object.entries(ctx.state.sources).map(([id, s]) => ({ id, title: s.title, kind: s.kind }));
        const qaReports = studio.qaReports.slice(-3).map(r => ({
          id: r.id,
          at: r.at,
          passed: r.passed,
          scores: r.scores,
          issueCount: r.issues.length,
          summary: r.summary,
        }));
        const briefSummary = studio.brief
          ? {
              headline: studio.brief.headline,
              thesis: studio.brief.thesis,
              visualDirection: studio.brief.visualDirection ?? null,
              sectionIds: studio.brief.sections.map(s => s.id),
              updatedAt: studio.brief.updatedAt,
            }
          : null;
        return {
          observation: JSON.stringify({
            artifact: ctx.state.artifact,
            requiredBlocks: [...requiredSet],
            briefSummary,
            blocks,
            charts,
            diagrams,
            sources,
            qaReports,
          }, null, 2),
        };
      },
    },
    {
      name: "read_brief",
      description: "Read the Lead Researcher's full structured Research Brief (headline, thesis, visualDirection, section priorities, verified keyPoints, keyFigures, tables, chart/diagram ideas, sourceIds).",
      parameters: {},
      required: [],
      execute() {
        if (!studio.brief) {
          return { observation: "No structured Research Brief is stored yet. Rely on Lead Research Agent message and read_workspace." };
        }
        return { observation: JSON.stringify(studio.brief, null, 2) };
      },
    },
    {
      name: "read_block",
      description: "Read the full current HTML of a block by id.",
      parameters: { id: { type: "string" } },
      required: ["id"],
      execute(args) {
        const id = str(args.id).trim();
        const b = ctx.state.blocks.find(x => x.id === id);
        if (!b) return { observation: `No block "${id}".`, error: true };
        if (ctx.state.hidden.includes(b.id)) {
          return { observation: `Block "${b.id}" ("${b.title}") is withdrawn for rewrite.` };
        }
        return { observation: b.html };
      },
    },
    {
      name: "read_qa_report",
      description: "Read detailed issues and scores from a QA report (defaults to the latest report).",
      parameters: { reportId: { type: "string" } },
      required: [],
      execute(args) {
        const rid = str(args.reportId).trim();
        const report = rid ? studio.qaReports.find(r => r.id === rid) : studio.qaReports.at(-1);
        if (!report) return { observation: rid ? `No QA report "${rid}".` : "No QA reports recorded yet." };
        return { observation: JSON.stringify(report, null, 2) };
      },
    },
    {
      name: "read_source",
      description: "Read a registered source's title and text excerpt (truncated to 4,000 chars) to check labels, wording, or units.",
      parameters: { id: { type: "string" } },
      required: ["id"],
      async execute(args) {
        const id = str(args.id).trim();
        const source = await ctx.readSource(id);
        if (!source) return { observation: `Source "${id}" not found or unreadable.`, error: true };
        const text = source.text.length > 4000 ? `${source.text.slice(0, 4000)}\n…[truncated]` : source.text;
        return { observation: `${source.title}\n\n${text}` };
      },
    },
    {
      name: "add_diagram",
      description: "Validate and store a custom conceptual/causal SVG diagram rendered via <figure data-diagram=\"id\"></figure>. Must use CSS variables (var(--foreground), var(--chart-1), etc.), valid viewBox, and no hardcoded colors/scripts/styles.",
      parameters: {
        id: { type: "string" },
        title: { type: "string" },
        svg: { type: "string" },
        caption: { type: "string" },
      },
      required: ["id", "title", "svg"],
      execute(args) {
        const id = str(args.id).trim();
        const title = str(args.title).trim();
        const caption = str(args.caption).trim();
        if (!ARTIFACT_BLOCK_ID.test(id)) {
          return { observation: `Diagram id "${id}" must be a lowercase slug.`, error: true };
        }
        if (!title) {
          return { observation: "Diagram title is required.", error: true };
        }
        const checked = validateDiagramSvg(str(args.svg));
        if (checked.errors.length) {
          return {
            observation: `Diagram "${id}" rejected:\n${checked.errors.map(e => `- ${e}`).join("\n")}`,
            error: true,
          };
        }
        const entry: ArtifactDiagram = {
          id,
          title,
          svg: checked.svg,
          ...(caption ? { caption } : {}),
        };
        (ctx.state.diagrams ??= {})[id] = entry;
        return {
          observation: `Diagram "${id}" saved (${checked.svg.length} chars). Place it in a block with <figure data-diagram="${id}"></figure>.`,
        };
      },
    },
    ...(ctx.compileChart
      ? [{
          name: "add_chart",
          description: "Compile a quantitative chart from series in the dataset and place it via <figure data-chart=\"id\"></figure>.",
          parameters: {
            chart: { type: "object", description: "Chart spec: {id, title, aspect, span, series, marks}" },
          },
          required: ["chart"],
          async execute(args: Record<string, unknown>) {
            const spec = args.chart && typeof args.chart === "object" && !Array.isArray(args.chart)
              ? (args.chart as Record<string, unknown>)
              : null;
            if (!spec) return { observation: "chart must be an object.", error: true };
            const res = await ctx.compileChart!(spec);
            return { observation: res.observation, ...(res.ok ? {} : { error: true }) };
          },
        } satisfies StudioTool]
      : []),
    {
      name: "write_blocks",
      description: "Create or replace one or more blocks on the shared ArtifactDocument.",
      parameters: {
        blocks: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              html: { type: "string" },
              after: { type: "string" },
            },
            required: ["id", "html"],
          },
        },
      },
      required: ["blocks"],
      async execute(args) {
        const list = Array.isArray(args.blocks) ? (args.blocks as Array<Record<string, unknown>>) : [];
        if (!list.length) return { observation: "write_blocks needs blocks: [{id, html}].", error: true };
        const notes: string[] = [];
        let anyError = false;
        for (const item of list) {
          const id = str(item?.id).trim();
          const html = str(item?.html);
          const after = str(item?.after).trim();
          const res = await ctx.saveBlock(id, html, after, "designer:write_blocks", requireFactLock);
          if (!res.ok) anyError = true;
          notes.push(res.observation);
        }
        return { observation: notes.join("\n"), ...(anyError ? { error: true } : {}) };
      },
    },
    {
      name: "edit_block",
      description: "Patch one or more exact slices of an existing block's HTML and save atomically.",
      parameters: {
        id: { type: "string" },
        edits: {
          type: "array",
          items: {
            type: "object",
            properties: { old: { type: "string" }, new: { type: "string" } },
            required: ["old", "new"],
          },
        },
      },
      required: ["id", "edits"],
      async execute(args) {
        const id = str(args.id).trim();
        const block = ctx.state.blocks.find(b => b.id === id);
        if (!block) return { observation: `No block "${id}".`, error: true };
        const edits = Array.isArray(args.edits) ? (args.edits as Array<Record<string, unknown>>) : [];
        if (!edits.length) return { observation: "edit_block needs edits: [{old, new}].", error: true };
        let html = block.html;
        for (const [n, edit] of edits.entries()) {
          const old = str(edit?.old);
          const next = str(edit?.new);
          if (!old) return { observation: `Edit ${n + 1}: old is empty.`, error: true };
          const count = html.split(old).length - 1;
          if (count === 1) {
            html = html.replace(old, () => next);
            continue;
          }
          if (count > 1) {
            return { observation: `Edit ${n + 1}: old occurs ${count} times; provide more surrounding HTML.`, error: true };
          }
          const loose = new RegExp(old.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"));
          const found = loose.exec(html);
          if (!found) {
            return { observation: `Edit ${n + 1}: old not found in block "${id}". Call read_block first.`, error: true };
          }
          html = html.slice(0, found.index) + next + html.slice(found.index + found[0].length);
        }
        const res = await ctx.saveBlock(id, html, "", "designer:edit_block", requireFactLock);
        return { observation: res.observation, ...(res.ok ? {} : { error: true }) };
      },
    },
    {
      name: "move_block",
      description: "Move an existing block after another block (or to the top with after=\"\").",
      parameters: { id: { type: "string" }, after: { type: "string" } },
      required: ["id", "after"],
      execute(args) {
        const id = str(args.id).trim();
        const afterId = str(args.after).trim();
        const b = ctx.state.blocks.find(x => x.id === id);
        if (!b) return { observation: `No block "${id}".`, error: true };
        ctx.state.blocks = ctx.state.blocks.filter(x => x !== b);
        const idx = ctx.state.blocks.findIndex(x => x.id === afterId);
        ctx.state.blocks.splice(idx + 1, 0, b);
        return { observation: `Block order: ${ctx.state.blocks.map(x => x.id).join(", ")}` };
      },
    },
    {
      name: "remove_block",
      description: "Remove a non-required block by id (not allowed in polish_layout_only mode).",
      parameters: { id: { type: "string" }, reason: { type: "string" } },
      required: ["id", "reason"],
      execute(args) {
        if (requireFactLock) {
          return { observation: "Fact-Lock rejected remove_block in polish_layout_only mode.", error: true };
        }
        const id = str(args.id).trim();
        if (requiredSet.has(id)) {
          return { observation: `Block "${id}" is required for this artifact kind and cannot be removed.`, error: true };
        }
        const idx = ctx.state.blocks.findIndex(x => x.id === id);
        if (idx < 0) return { observation: `No block "${id}".`, error: true };
        ctx.state.blocks.splice(idx, 1);
        delete ctx.state.open[id];
        return { observation: `Removed block "${id}".` };
      },
    },
    {
      name: "reply_to_lead",
      description: "Finish your turn and reply to the Lead Research Agent with what you built/updated or any decision needed.",
      parameters: {
        reply: { type: "string" },
        needsDecision: { type: "string" },
      },
      required: ["reply"],
      execute(args) {
        const reply = str(args.reply).trim() || "Updated.";
        const needsDecision = str(args.needsDecision).trim() || undefined;
        return {
          observation: "Reply recorded for Lead Research Agent.",
          terminal: true,
          terminalResult: { reply, ...(needsDecision ? { needsDecision } : {}) },
        };
      },
    },
  ];

  const prompt = [
    `Request mode: ${request.mode}`,
    request.focusBlocks?.length ? `Focus blocks: ${request.focusBlocks.join(", ")}` : null,
    `Lead Research Agent message:\n${request.message}`,
  ].filter(Boolean).join("\n");

  const run = await runStudioSubagent<{ reply: string; needsDecision?: string }>({
    env: ctx.env,
    toolSlot: "artifact-designer",
    stagePrefix: "artifact-designer",
    system: DESIGNER_SYSTEM(ctx, request.mode),
    session,
    userMessage: prompt,
    tools,
    maxTurns: ctx.maxTurns ?? 8,
    timeoutMs: ctx.timeoutMs ?? 4 * 60_000,
    ledger: { kind: "artifact-designer", ticker: ctx.ledger.ticker, ...(ctx.ledger.runId ? { runId: ctx.ledger.runId } : {}) },
    transport: ctx.transport,
  });

  const afterContentDigest = await documentContentDigest(ctx.state);
  const changedSet = new Set<string>();
  for (const b of ctx.state.blocks) {
    if (beforeBlocks.get(b.id) !== b.html) changedSet.add(b.id);
  }
  const afterOrder = ctx.state.blocks.map(b => b.id);
  if (JSON.stringify(beforeOrder) !== JSON.stringify(afterOrder)) {
    for (const id of beforeOrder) if (!afterOrder.includes(id)) changedSet.add(id);
  }
  const addedCharts = Object.keys(ctx.state.charts).filter(id => !beforeCharts.has(id));
  const addedDiagrams = Object.keys(ctx.state.diagrams ?? {}).filter(id => !beforeDiagrams.has(id));
  const reply = run.terminalResult?.reply ?? run.reply;
  const needsDecision = run.terminalResult?.needsDecision;
  const contentChanged = beforeContentDigest !== afterContentDigest;

  studio.dialogue.push({
    at: new Date().toISOString(),
    peer: "designer",
    mode: request.mode,
    prompt: request.message.slice(0, 1000),
    reply: reply.slice(0, 1000),
    changedBlocks: [...changedSet],
    ...(addedCharts.length ? { addedCharts } : {}),
    ...(addedDiagrams.length ? { addedDiagrams } : {}),
    contentChanged,
  });
  if (studio.dialogue.length > 40) studio.dialogue.splice(0, studio.dialogue.length - 40);

  return {
    reply,
    changedBlocks: [...changedSet],
    addedCharts,
    addedDiagrams,
    contentChanged,
    ...(needsDecision ? { needsDecision } : {}),
    turnsExecuted: run.turnsExecuted,
  };
}
