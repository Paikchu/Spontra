import type { BrowserWorker } from "@cloudflare/puppeteer";
import type { Locale } from "../../lib/locale.ts";
import { ARTIFACT_BLOCK_ID, type ArtifactDocument, type ArtifactKind } from "../publishing/artifact-contract.ts";
import { checkBlock } from "../publishing/artifact-runtime/html.ts";
import { documentHtml, openComposer, toDocument, type ComposerState } from "../publishing/artifact/document.ts";
import type { JudgeEnv } from "../publishing/artifact/openai.ts";
import { runStaticArtifactAudit, type ProbeResult, type QaViewport, type TrackedIssuePlaceholder, type VisualRubric } from "./standalone-deps.ts";
import { blockContentSignature, checkFactLock } from "./fingerprint.ts";
import { consultStageDesigner, type DesignerConsultResult, type DesignerMode } from "./designer-agent.ts";
import { consultVisualQa, type VisualQaConsultResult } from "./visual-qa-agent.ts";
import { STUDIO_SECTOR_PRESETS, type StudioSectorPreset } from "./sectors.ts";
import type { StudioTransport } from "./subagent-loop.ts";
import { ensureStudioState, type StudioResearchBrief } from "./types.ts";

export type { TrackedIssuePlaceholder };

export type StandaloneStudioOptions = {
  env: JudgeEnv & { BROWSER?: BrowserWorker };
  kind: ArtifactKind;
  ticker: string;
  subject: string;
  title: string;
  lang?: Locale;
  runId?: string;
  state?: ComposerState;
  sectorGuide?: string;
  rubric?: VisualRubric;
  requiredBlocks?: readonly string[];
  viewports?: readonly QaViewport[];
  readSource?: (id: string) => Promise<{ title: string; text: string } | null>;
  saveDraft?: (doc: ArtifactDocument, css: string) => Promise<{ version: number; hash: string }>;
  renderUrl?: (version: number) => Promise<string>;
  probeFn?: (
    url: string,
    blocks: readonly string[],
    options: { viewports: readonly QaViewport[]; expectedHash?: string; strict?: boolean; rubric?: VisualRubric; focusBlocks?: readonly string[] },
  ) => Promise<ProbeResult>;
  compileCss?: (classes: readonly string[]) => Promise<string>;
  validateClasses?: (classes: readonly string[]) => Promise<string[]>;
  designerTransport?: StudioTransport;
  qaTransport?: StudioTransport;
};

export type StandaloneStudio = {
  state: ComposerState;
  preset: StudioSectorPreset;
  registerSource(id: string, source: ComposerState["sources"][string]): void;
  setResearchBrief(brief: Omit<StudioResearchBrief, "updatedAt">): StudioResearchBrief;
  talkToDesigner(request: { message: string; mode: DesignerMode; focusBlocks?: string[] }): Promise<DesignerConsultResult>;
  talkToVisualQa(request?: { message?: string; focusBlocks?: string[]; strict?: boolean }): Promise<VisualQaConsultResult>;
  compile(): Promise<{
    document: ArtifactDocument;
    html: string;
    css: string;
    staticIssues: ReturnType<typeof runStaticArtifactAudit>;
    missingRequired: string[];
  }>;
};

/**
 * Sector-agnostic Studio facade for any domain agent (`business-guide`, `macro-brief`, `industry-report`,
 * `capital-flow-brief`, `valuation-report`, `portfolio-risk-report`, `filing-report`) to collaborate directly
 * with Stage Designer & Visual QA subagents on a shared `ComposerState` workspace.
 */
export function createStandaloneStudio(options: StandaloneStudioOptions): StandaloneStudio {
  const preset = STUDIO_SECTOR_PRESETS[options.kind];
  const requiredBlocks = options.requiredBlocks ?? preset.requiredBlocks;
  const state: ComposerState = options.state ?? openComposer({
    kind: options.kind,
    ticker: options.ticker,
    subject: options.subject,
    title: options.title,
    lang: options.lang ?? "en",
  });
  ensureStudioState(state);

  const validateClassesFn = options.validateClasses ?? (async (classes: readonly string[]) => {
    const { unknownClasses } = await import("../publishing/artifact/theme.ts");
    return unknownClasses(classes);
  });
  const compileCssFn = options.compileCss ?? (async (classes: readonly string[]) => {
    const { compileArtifactCss } = await import("../publishing/artifact/theme.ts");
    return compileArtifactCss(classes);
  });

  const saveBlock = async (
    id: string,
    html: string,
    afterId: string,
    _via: string,
    requireFactLock: boolean,
  ): Promise<{ ok: boolean; observation: string }> => {
    if (!ARTIFACT_BLOCK_ID.test(id)) {
      return { ok: false, observation: `Block id "${id}" must be a lowercase slug.` };
    }
    const check = checkBlock(html, {
      sourceUrl: ref => (state.sources[ref] === undefined ? undefined : state.sources[ref]!.url),
      sourceLabel: ref => state.sources[ref]?.title,
      charts: new Set(Object.keys(state.charts)),
      diagrams: new Set(Object.keys(state.diagrams ?? {})),
    });
    const classErrors = check.classes.length ? await validateClassesFn(check.classes) : [];
    const errors = [...check.errors, ...classErrors];
    if (errors.length) {
      return { ok: false, observation: `"${id}" not saved:\n${errors.map(e => `- ${e}`).join("\n")}` };
    }
    const existingIndex = state.blocks.findIndex(b => b.id === id);
    const before = existingIndex >= 0 ? state.blocks[existingIndex]! : null;
    const candidate = {
      id,
      title: check.title || id,
      sources: check.sources,
      html: check.html,
      state: "draft" as const,
    };
    if (requireFactLock) {
      if (!before) {
        return { ok: false, observation: `Fact-Lock rejected new block "${id}" in polish_layout_only mode.` };
      }
      const lock = checkFactLock(before, candidate);
      if (!lock.ok) {
        return { ok: false, observation: `Fact-Lock rejected edits to "${id}": ${lock.reasons.join("; ")}.` };
      }
    }
    if (before && JSON.stringify(blockContentSignature(before)) === JSON.stringify(blockContentSignature(candidate))) {
      candidate.state = before.state as typeof candidate.state;
    }
    if (existingIndex >= 0) {
      state.blocks[existingIndex] = candidate;
    } else {
      const afterIndex = state.blocks.findIndex(b => b.id === afterId);
      state.blocks.splice(afterIndex >= 0 ? afterIndex + 1 : state.blocks.length, 0, candidate);
    }
    return { ok: true, observation: `Saved "${id}" (${candidate.html.length} chars).` };
  };

  const compile = async () => {
    const diagrams = new Set(Object.keys(state.diagrams ?? {}));
    const classes = state.blocks.flatMap(b =>
      checkBlock(b.html, {
        sourceUrl: ref => state.sources[ref]?.url ?? null,
        sourceLabel: ref => state.sources[ref]?.title,
        charts: new Set(Object.keys(state.charts)),
        diagrams,
      }).classes,
    );
    const css = await compileCssFn(classes);
    const document = toDocument(state, state.published?.version ?? 0);
    const html = documentHtml(document);
    const staticIssues = runStaticArtifactAudit(state);
    const missingRequired = requiredBlocks.filter(id => !state.blocks.some(b => b.id === id));
    return { document, html, css, staticIssues, missingRequired };
  };

  return {
    state,
    preset,
    registerSource(id, source) {
      state.sources[id] = source;
    },
    setResearchBrief(briefInput) {
      const brief: StudioResearchBrief = {
        ...briefInput,
        updatedAt: new Date().toISOString(),
      };
      ensureStudioState(state).brief = brief;
      return brief;
    },
    talkToDesigner(request) {
      return consultStageDesigner(
        {
          env: options.env,
          state,
          ledger: { ticker: options.ticker, ...(options.runId ? { runId: options.runId } : {}) },
          sectorGuide: options.sectorGuide ?? preset.sectorGuide,
          requiredBlocks,
          readSource: id => options.readSource ? options.readSource(id) : Promise.resolve(null),
          saveBlock,
          transport: options.designerTransport,
        },
        request,
      );
    },
    talkToVisualQa(request = {}) {
      return consultVisualQa(
        {
          env: options.env,
          state,
          ledger: { ticker: options.ticker, ...(options.runId ? { runId: options.runId } : {}) },
          rubric: options.rubric ?? preset.rubric,
          viewports: options.viewports,
          ...(options.saveDraft && options.renderUrl
            ? {
                saveDraft: () => options.saveDraft!(toDocument(state, state.published?.version ?? 0), ""),
                renderUrl: options.renderUrl,
              }
            : {
                inlineDocument: async () => {
                  const built = await compile();
                  return { html: built.html, css: built.css, lang: state.artifact.lang };
                },
              }),
          probeFn: options.probeFn,
          transport: options.qaTransport,
        },
        request,
      );
    },
    compile,
  };
}
