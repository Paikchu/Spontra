import { z } from "zod";
import { ARTIFACT_BLOCK_ID, ARTIFACT_LAYOUT_LIMITS, ARTIFACT_MAX_BLOCKS, ARTIFACT_PATTERNS, ARTIFACT_REQUIRED_BLOCKS, type ArtifactBlock } from "../artifact-contract.ts";
import type { LensChart } from "../lens-contract.ts";
import { checkBlock, figureInText, parseHtml, quoteInText, serializeHtml, shownMatches } from "../artifact-runtime/html.ts";
import { chartHeight, compileChart } from "../lens/compile.ts";
import { renderChartSvg } from "../lens/render.ts";
import type { FindingData } from "../../../lib/findings-runtime.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { AnyTool } from "../../../ai/tools/registry.ts";
import { blockText, conservativeBlock, safeLayoutBlock, sentencesOf, toDocument, type ComposerState, type LadderStep, type TrackedIssue, sameIssue } from "./document.ts";
import { arbitrate, blockReviewInputHashes, buildBlockReviewInput, passedAfterBlockReview, reviewBlock, type BlockReviewInput, type ReviewContext, type SourceReader } from "./review.ts";
import type { QaResult } from "./qa.ts";
import { artifactId, previewToken, isArtifactPublicationConflict, publishStatements, readArtifactVersion, readPublishedDocument, recordCheck, saveVersion } from "./store.ts";
import { judge, JudgeUnavailable } from "./openai.ts";
import { packState } from "../../../ai/pi/state.ts";
import { sha256 } from "../../../lib/sha256.ts";
import {
  blockContentSignature,
  checkFactLock,
  createAddDiagramTool,
  createStudioTools,
  documentContentDigest,
  documentRenderDigest,
  ensureStudioState,
} from "../../artifact-studio/index.ts";
import type { VisualRubric } from "../../visual-qa/index.ts";

/**
 * The composing tools every analysis shares and the harness behind `finish`: the
 * content ladder (§6.3), the visual review and its ladder (§7.6), and publishing. The session's state carries the
 * document; the producer supplies what only it knows: how to read a source back, chart data, what publishing also
 * writes, and the URL that opens a draft in the real stage.
 */
export type ComposerSettlement = "harness" | "agent";
export type ComposerSetup<S extends { composer: ComposerState }> = {
  env: AnalysisEnv;
  /** A cited source's text read back, for the figure, quote and evidence checks. */
  read: (id: string, state: S) => Promise<{ title: string; text: string } | null>;
  chart?: { data: FindingData; periodEnd: string } | null;
  ledger: { ticker: string; runId?: string };
  /** The session's turn budget; harness settlement begins with fewer than six turns left. */
  budgetTurns: number;
  settlement?: ComposerSettlement;
  /** Shadow runs pass every check but save drafts without changing public pointers or downstream jobs. */
  publicationMode?: "shadow";
  /** Server-driven validation uses separate durable phases; never supplied by the composing model. */
  operatorValidation?: boolean;
  onShadow?(state: S, result: { version: number; hash: string; text: string; degraded: string[] }): Promise<void>;
  /** The producer's research tools, named in the instruction to find more material. */
  research: string[];
  /** The stage query that opens this artifact (e.g. "report=0001…" for a filing report), joined with the preview token. */
  previewQuery: string;
  /** Statements committed with the publication (a summary row, an event), and anything to do after it. */
  onPublish(state: S, published: { version: number; hash: string; text: string; degraded: string[] }): Promise<D1PreparedStatement[]>;
  /** Runs once the publication has committed. */
  afterPublish?(state: S): Promise<void>;
  /** A rule of the producer's own the document must meet before review (e.g. quoting an earlier report); the reason when it does not. */
  precheck?(state: S): string | null;
  /** Publication invariants: never skipped for low budgets or harness fallback. */
  hardPrecheck?(state: S): string | null;
  /** A producer's full-document publication audit, independent of incremental block reviews. */
  audit?(state: S): Promise<TrackedIssue[]>;
  /** When true, `setup.audit` already covers per-block evidence & computation checks so `finish()` skips redundant pre-audit `settleContent()`. */
  auditCoversBlocks?: boolean;
  /** Registers a source the document cites but the session has not read by name (a fact, a computed figure); false when there is none. */
  resolve?(id: string, state: S): Promise<boolean>;
  /** The exact numbers a cited source stands for (a fact's value), when it is one figure and not a text; a cited figure must be one of them. */
  figure?(id: string, state: S): Promise<number[] | null>;
  /** The blocks this producer's document must hold beyond the kind's own, checked at finish. */
  required?(state: S): readonly string[];
  /** A new periodic document is submitted whole; revisions keep the normal focused editing tools. */
  completeInitialSubmission?: boolean;
  /** Finds passages in the producer's material for names and figures a block uses that its cited sources do not hold, for the review. */
  find?(terms: string[], state: S): Promise<Array<{ id: string; title: string; text: string }>>;
  /** Enables collaborative Stage Designer & Visual QA subagents sharing this ComposerState workspace. */
  studio?: {
    enabled?: boolean;
    sectorGuide?: string;
    rubric?: VisualRubric;
    maxDesignerCalls?: number;
    maxQaCalls?: number;
    contentDigest?: (state: S) => Promise<string>;
  };
};

/** Harness settlement begins after this many reviews of one block (§4.1). */
const CONTENT_ROUNDS = 3;
/** Harness settlement begins after this many content rounds across the document. */
const CONTENT_ROUNDS_ALL = 6;

const ok = (observation: string) => ({ observation });
const fail = (observation: string) => ({ observation, error: true });
export type ComposerPhaseReceipt = {
  stage: "prepare" | "content" | "semantic" | "render" | "shadow";
  digest: string;
  success: boolean;
  at: string;
  observation: string;
  issues: TrackedIssue[];
  blockId?: string;
  unavailable?: string;
  draft?: { version: number; hash: string };
  scores?: QaResult["scores"];
  covered?: QaResult["covered"];
  measured?: QaResult["measured"];
  metrics?: QaResult["metrics"];
  errors?: string[];
  shots?: number;
  visualReviewed?: boolean;
  visualVerdict?: QaResult["visualVerdict"];
  visualIdentifiersValid?: QaResult["visualIdentifiersValid"];
  invalidVisualIdentifiers?: QaResult["invalidVisualIdentifiers"];
  published?: { version: number; hash: string };
  /** Newly captured actual request identity; absent from historical receipts predating the request builder. */
  inputHash?: string;
  blockHash?: string;
  requestPolicy?: BlockReviewInput["requestPolicy"];
  reusedFrom?: ComposerContentReuseSource;
};
export type ComposerContentReuseUsage = { runId: string; stage: string; model: string; reasoning: string; at: string; outcome: "ok" };
export type ComposerContentReuseSource = {
  reconstruction: "reconstructedLegacy-v1";
  sourceRunId: string;
  sourcePhase: string;
  beforeStateRef: { key: string; hash: string };
  afterStateRef?: { key: string; hash: string };
  receiptHash: string;
  inputHash: string;
  blockHash: string;
  requestPolicy: BlockReviewInput["requestPolicy"];
  usage: ComposerContentReuseUsage;
};
/** Only the operator server constructs this from immutable before/after states and a verified ai_usage row. */
export type ComposerContentReuseProof = Omit<ComposerContentReuseSource, "inputHash" | "blockHash" | "requestPolicy"> & {
  receipt: ComposerPhaseReceipt;
  input: BlockReviewInput;
  passedBefore: string[];
  passedAfter: string[];
};
export type ComposerPhaseResult = { observation: string; error?: boolean; receipt?: ComposerPhaseReceipt };
/** Server-only receipts survive the same packState/R2 checkpoint as the research evidence. */
export type ComposerOperatorValidation = {
  schema: "composer-operator-validation.v1";
  digest: string;
  runId: string | null;
  blockIds: string[];
  prepare: ComposerPhaseReceipt;
  content: Record<string, ComposerPhaseReceipt>;
  semantic?: ComposerPhaseReceipt;
  render?: ComposerPhaseReceipt;
  shadow?: ComposerPhaseReceipt;
};
export type OperatorComposerState = ComposerState & { operatorValidation?: ComposerOperatorValidation };
type Result = ComposerPhaseResult;
type ContentSettlement = { notes: string[]; reviews: Array<{ block: string; issues: TrackedIssue[] | null; input?: BlockReviewInput }> };

const operatorState = (state: ComposerState) => state as OperatorComposerState;

/** Review outputs are excluded; every business input, including frozen context and computed chains, is bound. */
async function operatorDigest<S extends { composer: ComposerState }>(state: S): Promise<string> {
  const input = JSON.parse(packState(state)) as { composer: Record<string, unknown>; periodic?: Record<string, unknown> };
  for (const key of ["operatorValidation", "open", "ladder", "hidden", "phase", "turns", "published", "rounds", "passed", "reviews", "changes", "settledBy", "log"]) delete input.composer[key];
  for (const block of input.composer.blocks as Array<Record<string, unknown>>) delete block.state;
  if (input.periodic) {
    delete input.periodic.semanticAuditReceipt;
    delete input.periodic.omissionAuditPassed;
  }
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])) : value;
  return sha256(JSON.stringify(canonical(input)));
}

function tool<S>(name: string, description: string, properties: Record<string, unknown>, required: string[], run: (args: Record<string, unknown>, state: S) => Promise<Result> | Result, timeoutMs = 60_000): AnyTool<S> {
  return {
    name, description, strict: false, timeoutMs,
    schema: { name, description, input_schema: { type: "object", properties, required } },
    parameters: z.record(z.string(), z.unknown()),
    execute: (args: Record<string, unknown>, ctx: { state: S }) => run(args, ctx.state),
    observe: (_args: unknown, value: Result) => value.observation,
  };
}
const str = (v: unknown) => typeof v === "string" ? v : "";
const parsed = (v: unknown): unknown => { if (typeof v !== "string" || !/^\s*[[{]/.test(v)) return v; try { return JSON.parse(v); } catch { return v; } };

/** How a block's ladder moves (§6.4): the same problem raised again, or two tries at one level, climbs a level. */
function climb(state: ComposerState, key: string, issues: TrackedIssue[]): LadderStep {
  const step = state.ladder[key] ??= { level: 1, attempts: 0, keys: [] };
  const repeated = issues.some(i => step.keys.some(k => sameIssue(k, i.key)));
  step.attempts += 1;
  if (step.attempts > 1 && (repeated || step.attempts > 2)) { step.level += 1; step.attempts = 1; }
  step.keys = issues.map(i => i.key);
  return step;
}
const log = (state: ComposerState, block: string, phase: string, level: number, note: string) => { state.log.push({ at: new Date().toISOString(), block, phase, level, note: note.slice(0, 400) }); if (state.log.length > 200) state.log.splice(0, state.log.length - 200); };

const CONTENT_STEP = (level: number, research: string[]) => [
  "",
  "Correct these points in the block.",
  `The material read so far does not support this. ${research.length ? `Read more with ${research.join(", ")} and rewrite it, or narrow` : "Narrow"} the statement to what the material supports, and say plainly what is not disclosed or not yet known.`,
  "Rewrite this block from scratch: its earlier wording is withdrawn and read_block shows only its title. Write only what the material supports.",
  "If you are sure the material supports what you wrote, contest_issue with quotations from the sources; a ruling is final. Otherwise rewrite the block so it no longer makes the claim.",
][Math.min(level, 4)]!;
const RENDER_STEP = (level: number) => [
  "",
  "Fix the layout of this block; keep its words and figures unchanged.",
  "Lay this block out again from scratch with other components or arrangement; keep its words and figures unchanged.",
  "If a design remark (not a measured problem) is mistaken, contest_issue with your reason; otherwise change the layout.",
][Math.min(level, 3)]!;

export function composerTools<S extends { composer: ComposerState }>(setup: ComposerSetup<S>): AnyTool<S>[] {
  return composerHarness(setup).tools;
}

export function composerHarness<S extends { composer: ComposerState }>(setup: ComposerSetup<S>) {
  const requiredOf = (state: S) => [...new Set([...ARTIFACT_REQUIRED_BLOCKS[state.composer.artifact.kind], ...setup.required?.(state) ?? []])];
  const block = (state: S, id: string) => state.composer.blocks.find(b => b.id === id);
  const ledger = (state: S) => ({ ticker: state.composer.artifact.ticker, kind: "artifact-review", ...(setup.ledger.runId ? { runId: setup.ledger.runId } : {}) });

  async function verify(state: S, id: string, html: string): Promise<{ block?: ArtifactBlock; errors: string[] }> {
    const c = state.composer;
    // A source cited by an id the session never read by name (a fact, a computed figure) is looked up before the check.
    if (setup.resolve) for (const m of html.matchAll(/data-(?:ref|source)="([^"]{1,80})"/g)) if (c.sources[m[1]!] === undefined) await setup.resolve(m[1]!, state).catch(() => false);
    const check = checkBlock(html, {
      sourceUrl: ref => c.sources[ref] === undefined ? undefined : c.sources[ref]!.url,
      sourceLabel: ref => c.sources[ref]?.title,
      charts: new Set(Object.keys(c.charts)),
      diagrams: new Set(Object.keys(c.diagrams ?? {})),
    });
    const { unknownClasses } = await import("./theme.ts");
    const errors = [...check.errors, ...await unknownClasses(check.classes)];
    for (const claim of check.claims) {
      const source = await setup.read(claim.kind === "figure" ? claim.ref : claim.source, state);
      if (!source) { errors.push(`${claim.kind === "figure" ? claim.ref : claim.source}: the source's text cannot be read back`); continue; }
      if (claim.kind === "figure") {
        const exact = await setup.figure?.(claim.ref, state) ?? null;
        if (exact) {
          if (!figureInText(claim.value, exact.map(String).join(" "))) errors.push(`<data value="${claim.value}" data-ref="${claim.ref}">: ${claim.ref} is ${source.text.slice(0, 200)} — ${claim.value} is not that number in units, thousands, millions or billions. Cite the fact that holds this figure, or compute it`);
          else if (claim.shown && !shownMatches(claim.value, claim.shown)) errors.push(`<data value="${claim.value}">: the shown text "${claim.shown}" is not this number, even rounded`);
        }
        else if (!figureInText(claim.value, source.text)) errors.push(`<data value="${claim.value}" data-ref="${claim.ref}">: ${claim.value} does not appear in ${source.title}. Cite the source that states this figure; a rate or ratio worked out from figures cites the figures source (d…) that states it, or is written as plain text without <data>`);
        else if (claim.shown && !shownMatches(claim.value, claim.shown)) errors.push(`<data value="${claim.value}">: the shown text "${claim.shown}" is not this number, even rounded`);
      } else if (!quoteInText(claim.text, source.text)) errors.push(`<blockquote data-source="${claim.source}">: the quotation is not in ${source.title} word for word`);
    }
    if (errors.length) return { errors: [...new Set(errors)].slice(0, 20) };
    return { block: { id, title: check.title || id, sources: check.sources, html: check.html, state: "draft" }, errors: [] };
  }

  async function renderUrl(state: S, version: number) {
    const c = state.composer;
    const token = await previewToken(setup.env, c.artifact.kind, c.artifact.ticker, c.artifact.subject, version);
    const origin = (setup.env.SPONTRA_PUBLIC_ORIGIN ?? "").replace(/\/$/, "");
    const query = setup.previewQuery ? `&${setup.previewQuery}` : "";
    return `${origin}/article-preview?token=${encodeURIComponent(token)}${query}`;
  }

  function orderBlocks(state: S) {
    const c = state.composer, declared = [...setup.required?.(state) ?? []];
    if (!declared.length) return;
    let rank = -1;
    const ranks = new Map(c.blocks.map(b => { const at = declared.indexOf(b.id); if (at >= 0) rank = at; return [b.id, at >= 0 ? at : rank] as const; }));
    c.blocks = c.blocks.map((b, i) => ({ b, i })).sort((x, y) => ranks.get(x.b.id)! - ranks.get(y.b.id)! || x.i - y.i).map(x => x.b);
  }

  const documentCss = async (state: S) => {
    const { compileArtifactCss } = await import("./theme.ts");
    const diagrams = new Set(Object.keys(state.composer.diagrams ?? {}));
    return compileArtifactCss(state.composer.blocks.flatMap(b => checkBlock(b.html, { sourceUrl: ref => state.composer.sources[ref]?.url ?? null, sourceLabel: ref => state.composer.sources[ref]?.title, charts: new Set(Object.keys(state.composer.charts)), diagrams }).classes));
  };
  const saveDraft = async (state: S) => saveVersion(setup.env, toDocument(state.composer, 0), await documentCss(state), "draft", setup.ledger.runId ?? null);

  async function auditDocument(state: S): Promise<TrackedIssue[]> {
    if (!setup.audit) return [];
    const issues = await setup.audit(state), c = state.composer;
    for (const id of Object.keys(c.open)) {
      c.open[id] = c.open[id]!.filter(issue => issue.origin !== "semantic");
      if (!c.open[id]!.length) delete c.open[id];
    }
    for (const issue of issues) (c.open[issue.block] ??= []).push(issue);
    return issues;
  }

  async function publish(state: S, reviewedDraft?: { version: number; hash: string }): Promise<Result> {
    const invariant = setup.hardPrecheck?.(state);
    if (invariant) return fail(`Not published: ${invariant}`);
    const c = state.composer;
    if (setup.settlement === "agent") {
      const degraded = c.blocks.filter(b => b.state === "conservative" || b.state === "safe-layout");
      if (degraded.length) return fail(`Rewrite the degraded blocks before publishing: ${degraded.map(b => b.id).join(", ")}.`);
    }
    const css = await documentCss(state);
    const doc = toDocument(c, reviewedDraft?.version ?? 0);
    if (reviewedDraft) {
      if (setup.operatorValidation && operatorState(c).operatorValidation?.digest !== await operatorDigest(state)) return fail("Not published: the final invariant check changed the research inputs. Run prepare again.");
      const stored = await readArtifactVersion(setup.env, artifactId(c.artifact.kind, c.artifact.ticker, c.artifact.subject), reviewedDraft.version);
      if (!stored || stored.hash !== reviewedDraft.hash || stored.css !== css || JSON.stringify(stored.document) !== JSON.stringify(doc) || await sha256(`${stored.html}\n${stored.css}`) !== reviewedDraft.hash) return fail("Not published: the saved draft no longer matches the exact document and charts that passed rendering.");
    }
    // What this version changes against the published one, by block: the note a reader of versions starts from (§4.6).
    const prior = await readPublishedDocument(setup.env, c.artifact.kind, c.artifact.ticker, c.artifact.subject).catch(() => null);
    const before = new Map((prior?.blocks ?? []).map(b => [b.id, b.html]));
    c.changes = { from: prior?.version ?? null, added: c.blocks.filter(b => !before.has(b.id)).map(b => b.id), changed: c.blocks.filter(b => before.has(b.id) && before.get(b.id) !== b.html).map(b => b.id),
      removed: [...before.keys()].filter(id => !c.blocks.some(b => b.id === id)), unchanged: c.blocks.filter(b => before.get(b.id) === b.html).map(b => b.id) };
    // A strictly reviewed shadow reuses the immutable draft the browser actually checked, including its HTML hash.
    const saved = reviewedDraft ?? await saveVersion(setup.env, doc, css, setup.publicationMode === "shadow" ? "draft" : "published", setup.ledger.runId ?? null);
    await recordCheck(setup.env, c.artifact.kind, c.artifact.ticker, c.artifact.subject, saved.version, "changes", 0, c.changes);
    const degraded = c.blocks.filter(b => b.state === "conservative" || b.state === "safe-layout").map(b => b.id);
    const at = new Date().toISOString();
    const text = c.blocks.map(b => { const body = blockTextOf(b.html).trim(); return `## ${b.title}\n${body.startsWith(b.title) ? body.slice(b.title.length).trim() : body}`; }).join("\n\n");
    if (setup.publicationMode === "shadow") {
      await recordCheck(setup.env, c.artifact.kind, c.artifact.ticker, c.artifact.subject, saved.version, "shadow-validated", 0, { hash: saved.hash, runId: setup.ledger.runId, checkedAt: at });
      await setup.onShadow?.(state, { version: saved.version, hash: saved.hash, text, degraded });
      c.published = { version: saved.version, hash: saved.hash };
      c.phase = "published";
      return ok(`Validated shadow version ${saved.version}; public report unchanged.`);
    }
    const extra = await setup.onPublish(state, { version: saved.version, hash: saved.hash, text, degraded });
    try {
      await setup.env.DB!.batch([
        ...publishStatements(setup.env, c.artifact.kind, c.artifact.ticker, c.artifact.subject, saved.version, saved.hash, degraded, at, c.publicationBases ?? []),
        ...extra,
      ]);
    } catch (error) {
      if (!isArtifactPublicationConflict(error)) throw error;
      c.publicationConflict = true;
      return fail("The published report changed during this run. Start a new revision from the current report.");
    }
    c.published = { version: saved.version, hash: saved.hash };
    c.phase = "published";
    await setup.afterPublish?.(state);
    return ok(`Published version ${saved.version}.${degraded.length ? ` Settled by the harness: ${degraded.join(", ")}.` : ""}`);
  }

  /** Shared verbatim by the real reviewer and historical-input reconstruction. */
  function contentContexts(state: S): (b: ArtifactBlock) => ReviewContext {
    const c = state.composer;
    // What the other blocks already hold, checked by code at their write: a block that restates it needs no second proof.
    const diagrams = new Set(Object.keys(c.diagrams ?? {}));
    const claims = new Map(c.blocks.map(b => [b.id, checkBlock(b.html, { sourceUrl: ref => c.sources[ref]?.url ?? null, sourceLabel: ref => c.sources[ref]?.title, charts: new Set(Object.keys(c.charts)), diagrams }).claims.map(claim =>
      claim.kind === "figure" ? `[${b.id}] ${claim.shown || claim.value} (value ${claim.value}, source ${claim.ref})` : `[${b.id}] "${claim.text.slice(0, 300)}" (source ${claim.source})`)]));
    return b => ({
      ...(setup.operatorValidation ? { requireComplete: true } : {}),
      passed: new Set(c.passed?.[b.id] ?? []),
      established: c.blocks.filter(x => x.id !== b.id).flatMap(x => claims.get(x.id) ?? []),
      ...(setup.find ? { find: (terms: string[]) => setup.find!(terms, state) } : {}),
    });
  }

  /** Does not send a model request; the supplied state's exact readers and review context are used. */
  async function contentInput(state: S, blockId: string): Promise<BlockReviewInput | null> {
    const b = block(state, blockId);
    if (!b) throw new Error(`No block "${blockId}".`);
    return buildBlockReviewInput(setup.env, b, id => setup.read(id, state), { ...contentContexts(state)(b), strictEvidence: true });
  }

  /** Reviews the blocks written since their last review and moves each open block up its ladder; true when content is settled. */
  async function settleContent(state: S, force: boolean, onlyBlock?: string): Promise<ContentSettlement> {
    const c = state.composer;
    const written = c.blocks.filter(b => b.state === "draft" && (onlyBlock === undefined || b.id === onlyBlock));
    const advice: string[] = [], unavailable: string[] = [];
    const reader: SourceReader = id => setup.read(id, state);
    const rounds = c.rounds ??= { content: 0, render: 0 };
    const passed = c.passed ??= {}, reviews = c.reviews ??= {};
    const openIn = (b: ArtifactBlock) => { const kept = new Set(passed[b.id] ?? []); return sentencesOf(blockText(b.html)).filter(s => !kept.has(s.key)); };
    // A block whose every sentence an earlier review let stand needs no second one: its words were only moved or laid out again.
    const drafts = written.filter(b => { if (onlyBlock !== undefined || openIn(b).length) return true; b.state = "passed"; delete c.open[b.id]; return false; });
    if (drafts.length) rounds.content += 1;
    for (const b of drafts) reviews[b.id] = (reviews[b.id] ?? 0) + 1;
    const last = (b: ArtifactBlock) => force || (reviews[b.id] ?? 0) >= CONTENT_ROUNDS || rounds.content >= CONTENT_ROUNDS_ALL;
    const context = contentContexts(state), inputs = new Map<string, BlockReviewInput>();
    const reviewed = await pool(drafts, 8, b => reviewBlock(setup.env, b, reader, ledger(state), { ...context(b), ...(setup.operatorValidation ? { onInput: (input: BlockReviewInput) => { inputs.set(b.id, input); } } : {}) }).catch(() => null));
    drafts.forEach((b, i) => {
      if (reviewed[i] === null && (setup.settlement === "agent" || onlyBlock !== undefined)) {
        unavailable.push(`Block "${b.id}": the evidence review was unavailable. Retry finish to complete its review.`);
        return;
      }
      // A review that could not run leaves the block as written: the write checks already held its figures and quotes.
      // Only major problems hold a block back; minor ones are passed on once as advice and the block stands.
      const issues = reviewed[i] ?? [];
      // The sentences this review judged and did not fault stand from now on; a fault without a quote faults the whole block.
      if (reviewed[i] && issues.every(x => x.quote)) {
        passed[b.id] = passedAfterBlockReview(b, passed[b.id] ?? [], issues);
      }
      const major = issues.filter(x => x.severity !== "minor");
      const minor = issues.filter(x => x.severity === "minor");
      if (minor.length) advice.push(`Block "${b.id}" stands; minor points you may still fix: ${minor.map(x => `${x.quote ? `"${x.quote}" — ` : ""}${x.problem}`).join(" | ")}`);
      if (!major.length) { b.state = "passed"; delete c.open[b.id]; }
      else c.open[b.id] = major;
    });
    await recordCheck(setup.env, c.artifact.kind, c.artifact.ticker, c.artifact.subject, 0, "content", c.log.length, drafts.map((b, i) => ({ block: b.id, issues: reviewed[i] })));
    const notes: string[] = [];
    for (const b of c.blocks) {
      if (onlyBlock !== undefined && b.id !== onlyBlock) continue;
      const issues = (c.open[b.id] ?? []).filter(i => i.kind === "content" && i.origin !== "semantic");
      if (!issues.length) continue;
      const step = climb(c, `content:${b.id}`, issues);
      if (onlyBlock === undefined && setup.settlement !== "agent" && (last(b) || step.level >= 5)) {
        const { empty, ...settled } = conservativeBlock(b, issues);
        delete c.open[b.id];
        c.hidden = c.hidden.filter(h => h !== b.id);
        // A section with nothing established is left out, unless the document cannot stand without it: a headline over
        // a list of what could not be shown tells the reader nothing the other sections do not.
        if (empty && !requiredOf(state).includes(b.id)) {
          c.blocks = c.blocks.filter(x => x !== b);
          log(c, b.id, "content", 5, `left out, nothing established: ${settled.note ?? ""}`);
          continue;
        }
        Object.assign(b, settled);
        log(c, b.id, "content", 5, `conservative version: ${settled.note ?? ""}`);
        continue;
      }
      if (step.level === 3 && !c.hidden.includes(b.id)) c.hidden.push(b.id);
      log(c, b.id, "content", step.level, issues.map(i => i.problem).join(" | "));
      notes.push(`Block "${b.id}" (step ${step.level}): ${CONTENT_STEP(step.level, setup.research)}\n${issues.map((i, n) => `  ${n + 1}. ${i.quote ? `"${i.quote}" — ` : ""}${i.problem}${i.replacement ? ` Correction: ${/^delete\.?$/i.test(i.replacement) ? "remove the sentence" : i.replacement}` : i.suggestion ? ` Suggestion: ${i.suggestion}` : ""}`).join("\n")}`);
    }
    return { notes: notes.length || unavailable.length ? [...notes, ...unavailable, ...advice] : [], reviews: drafts.map((b, i) => ({ block: b.id, issues: reviewed[i]!, ...(inputs.has(b.id) ? { input: inputs.get(b.id)! } : {}) })) };
  }

  async function settleRendering(state: S, force: boolean): Promise<string[]> {
    const { reviewRendering, visualPasses } = await import("./qa.ts");
    const c = state.composer;
    for (let pass = 0; pass < 3; pass++) {
      (c.rounds ??= { content: 0, render: 0 }).render += 1;
      const draft = await saveDraft(state);
      let qa = await reviewRendering(setup.env, await renderUrl(state, draft.version), c.blocks.map(b => b.id), setup.ledger, ...(setup.studio?.rubric ? [{ rubric: setup.studio.rubric }] : [{}]));
      // A rendering that could not be looked at is asked for once more before the blocks give up their layout for it.
      if (qa.unavailable) { await new Promise(resolve => setTimeout(resolve, 5000)); qa = await reviewRendering(setup.env, await renderUrl(state, draft.version), c.blocks.map(b => b.id), setup.ledger, ...(setup.studio?.rubric ? [{ rubric: setup.studio.rubric }] : [{}])); }
      await recordCheck(setup.env, c.artifact.kind, c.artifact.ticker, c.artifact.subject, draft.version, "render", pass, { scores: qa.scores, unavailable: qa.unavailable, shots: qa.shots, covered: qa.covered ?? {}, issues: qa.issues, errors: qa.errors ?? [] });
      if (qa.unavailable) {
        if (setup.settlement === "agent") return [`The rendering review was unavailable (${qa.unavailable}). Retry finish to complete the rendering checks.`];
        // Without a rendering to look at, every block takes the layout that is known to pass (§6.5).
        for (const b of c.blocks) if (b.state !== "safe-layout") { Object.assign(b, safeLayoutBlock(b)); log(c, b.id, "render", 4, `safe layout: review unavailable (${qa.unavailable})`); }
        return [];
      }
      const visualOk = qa.scores === null || visualPasses(qa.scores);
      // What was measured holds a block back every time and, unrepaired for two rounds, costs it its layout. The design
      // review only advises (§4.7): its remarks are handed over once, on the first rendering, and never strip a layout.
      const remarks = !force && !visualOk && (c.rounds?.render ?? 1) <= 1;
      const measured = qa.issues.filter(i => i.kind !== "visual" && (i.severity === "blocker" || i.kind === "interaction" || i.severity === "major"));
      const advice = remarks ? qa.issues.filter(i => i.kind === "visual" && i.severity === "major" && block(state, i.block) && block(state, i.block)!.state !== "safe-layout") : [];
      const byBlock = new Map<string, TrackedIssue[]>();
      for (const i of measured) if (block(state, i.block)) byBlock.set(i.block, [...byBlock.get(i.block) ?? [], i]);
      const adviceNotes = [...new Set(advice.map(i => i.block))].map(id => `Block "${id}": the design review suggests, once (change the layout with edit_block if you agree, keeping the words; it will not be raised again):\n${advice.filter(i => i.block === id).map((i, n) => `  ${n + 1}. [${i.viewport ?? ""}] ${i.problem}${i.suggestion ? ` Suggestion: ${i.suggestion}` : ""}`).join("\n")}`);
      if (!byBlock.size) return adviceNotes.length ? [...adviceNotes, ...(qa.scores ? [`Design scores: ${Object.entries(qa.scores).map(([k, v]) => `${k} ${v}`).join(", ")}`] : [])] : [];
      const notes: string[] = [];
      let settled = false;
      for (const [id, issues] of byBlock) {
        const b = block(state, id)!;
        const step = climb(c, `render:${id}`, issues);
        if (setup.settlement !== "agent" && (force || step.level >= 3 || b.state === "safe-layout")) {
          if (b.state !== "safe-layout") { Object.assign(b, safeLayoutBlock(b)); settled = true; }
          delete c.open[id];
          log(c, id, "render", 4, `safe layout: ${issues.map(i => i.problem).join(" | ")}`);
          continue;
        }
        c.open[id] = [...(c.open[id] ?? []).filter(i => i.kind === "content"), ...issues];
        log(c, id, "render", step.level, issues.map(i => i.problem).join(" | "));
        notes.push(`Block "${id}" (layout step ${step.level}): ${RENDER_STEP(step.level)}\n${issues.map((i, n) => `  ${n + 1}. [${i.kind}${i.viewport ? `, ${i.viewport}` : ""}] ${i.problem}${i.suggestion ? ` Suggestion: ${i.suggestion}` : ""}`).join("\n")}${qa.scores ? `\n  Design scores: ${Object.entries(qa.scores).map(([k, v]) => `${k} ${v}`).join(", ")}` : ""}`);
      }
      if (notes.length) return [...notes, ...adviceNotes];
      if (!settled) return [];
      // Blocks just moved to the safe layout are rendered again before publishing, so what is published was looked at.
    }
    return [];
  }

  // The harness settles what is left only when too few turns remain for another round of fixes (§6.4).
  const lowBudget = (state: S) => setup.settlement !== "agent" && state.composer.turns >= setup.budgetTurns - 6;

  async function finish(state: S): Promise<Result> {
    const c = state.composer;
    if (setup.operatorValidation) return fail("Operator validation uses the server-driven prepare, content, semantic, render and shadow stages; finish cannot bypass them.");
    if (c.phase === "published") return ok("Already published.");
    const invariant = setup.hardPrecheck?.(state);
    if (invariant) return fail(`Not published: ${invariant}`);
    c.settledBy ??= "agent";
    const missing = requiredOf(state).filter(id => !block(state, id));
    if (missing.length && !lowBudget(state)) return fail(`Write the required blocks first: ${missing.join(", ")}.`);
    const unmet = lowBudget(state) ? null : setup.precheck?.(state) ?? null;
    if (unmet) return fail(`Not published yet: ${unmet}`);
    for (const id of missing) { const { empty: _, ...placeholder } = conservativeBlock({ id, title: id, sources: [], html: `<h2>${id}</h2>`, state: "draft" }, [{ block: id, kind: "content", severity: "major", problem: "This section was not written within the session's budget.", key: id }]); void _; c.blocks.push(placeholder); }
    // A recipe that names its sections names their order too: the blocks are read in that order however they were
    // written, and a block the recipe does not name stays behind the one it followed.
    orderBlocks(state);
    c.phase = "content";
    if (!setup.auditCoversBlocks || !setup.audit) {
      const { notes: content } = await settleContent(state, lowBudget(state));
      if (content.length) return fail(`Not published yet. The evidence review found problems. ${reviewInstructions(setup.settlement ?? "harness")}\n\n${content.join("\n\n")}\n\nCall apply_fixes with no arguments to accept every correction at once, change what it could not apply with edit_block, then call finish again.`);
    }
    const studioActive = Boolean(setup.studio?.enabled && !setup.operatorValidation);
    if (setup.audit) {
      const semanticDigest = studioActive
        ? (setup.studio?.contentDigest ? await setup.studio.contentDigest(state) : await documentContentDigest(c))
        : null;
      const hasOpenSemantic = Object.values(c.open).some(list => list.some(i => i.origin === "semantic"));
      const canReuseSemantic = Boolean(studioActive && semanticDigest && c.studio?.semanticPassDigest === semanticDigest && !hasOpenSemantic);
      if (!canReuseSemantic) {
        const issues = await auditDocument(state);
        if (issues.length) {
          if (c.studio) c.studio.semanticPassDigest = null;
          return fail(`Not published yet. The independent filing audit found problems:\n\n${issues.map(issue => `Block "${issue.block}": ${issue.quote ? `"${issue.quote}". ` : ""}${issue.problem}${issue.replacement ? ` Correction: ${issue.replacement}` : issue.suggestion ? ` Suggestion: ${issue.suggestion}` : ""}`).join("\n\n")}\n\nUse view_issue and the normal research and editing tools to correct the report, then call finish again.`);
        }
        if (studioActive && semanticDigest) ensureStudioState(c).semanticPassDigest = semanticDigest;
      }
      if (setup.auditCoversBlocks) {
        for (const b of c.blocks) {
          if (b.state === "draft") {
            b.state = "passed";
            delete c.open[b.id];
          }
        }
      }
    }
    c.phase = "render";
    if (setup.publicationMode === "shadow") {
      const round = ++(c.rounds ??= { content: 0, render: 0 }).render;
      const draft = await saveDraft(state);
      const ids = c.blocks.map(b => b.id);
      const { reviewRendering } = await import("./qa.ts");
      const qa = await reviewRendering(setup.env, await renderUrl(state, draft.version), ids, setup.ledger, { strict: true, requireVisual: true, expectedHash: draft.hash, ...(setup.studio?.rubric ? { rubric: setup.studio.rubric } : {}) });
      await recordCheck(setup.env, c.artifact.kind, c.artifact.ticker, c.artifact.subject, draft.version, "render", round, { shadow: true, hash: draft.hash, ...qa });
      for (const id of Object.keys(c.open)) {
        c.open[id] = c.open[id]!.filter(issue => issue.kind === "content");
        if (!c.open[id]!.length) delete c.open[id];
      }
      for (const issue of qa.issues) if (issue.severity !== "minor" || issue.kind === "interaction") (c.open[issue.block] ??= []).push(issue);
      const problems = await renderingProblems(qa, ids);
      if (problems.length) return fail(`Not published yet. The rendered report has problems:\n${problems.join("\n")}${qa.scores ? `\nDesign scores: ${Object.entries(qa.scores).map(([key, value]) => `${key} ${value}`).join(", ")}` : ""}\nCorrect the named problems, then call finish again.`);
      return publish(state, draft);
    }
    const currentRenderDigest = studioActive ? await documentRenderDigest(c) : null;
    const hasOpenRender = Object.values(c.open).some(list => list.some(i => i.kind !== "content"));
    const canReuseRender = Boolean(studioActive && currentRenderDigest && c.studio?.renderPassDigest === currentRenderDigest && !hasOpenRender);
    if (!canReuseRender) {
      const rendering = await settleRendering(state, lowBudget(state));
      if (rendering.length) {
        if (c.studio) c.studio.renderPassDigest = null;
        return fail(`Not published yet. The rendered report has problems:\n\n${rendering.join("\n\n")}\n\n${studioActive ? "Forward these visual/layout defects to `talk_to_designer(mode=\"polish_layout_only\")`, verify with `talk_to_visual_qa()`, then call finish again." : "Use view_issue for details, change the layout with edit_block keeping the words exactly, then call finish again."}`);
      }
      if (studioActive && currentRenderDigest) ensureStudioState(c).renderPassDigest = currentRenderDigest;
    }
    return publish(state);
  }

  /** Checks a block's HTML and saves it; identical semantic/text signatures keep the prior review standing (§4.2). */
  async function save(state: S, id: string, html: string, afterId: string, via: string, requireFactLock = false): Promise<Result> {
    const c = state.composer;
    if (!ARTIFACT_BLOCK_ID.test(id)) return fail(`Block ids are lowercase slugs such as "revenue" or "risks-2".`);
    if (c.phase === "published") return fail("The document is published.");
    if (!block(state, id) && c.blocks.length >= ARTIFACT_MAX_BLOCKS) return fail(`A document holds at most ${ARTIFACT_MAX_BLOCKS} blocks.`);
    const { block: written, errors } = await verify(state, id, html);
    if (!written) return fail(`"${id}" not saved. Fix and write again:\n${errors.map(e => `- ${e}`).join("\n")}`);
    const at = c.blocks.findIndex(b => b.id === id);
    const before = at >= 0 ? c.blocks[at]! : null;
    if (requireFactLock) {
      if (!before) return fail(`Fact-Lock rejected new block "${id}" in layout-only polish mode.`);
      const lock = checkFactLock(before, written);
      if (!lock.ok) {
        return fail(`Fact-Lock rejected edits to "${id}": ${lock.reasons.join("; ")}. Keep prose, numbers, citations, tooltips, and charts identical.`);
      }
    }
    const sameWords = !!before && JSON.stringify(blockContentSignature(before)) === JSON.stringify(blockContentSignature(written));
    if (sameWords && before!.state === "conservative") Object.assign(written, { state: "conservative", ...(before!.note ? { note: before!.note } : {}) });
    else if (sameWords && before!.state !== "draft") written.state = "passed";
    // Every edit that lands is on record: the tool, the block, and what it held before and after (§4.6).
    const mark = (text: string) => { let h = 5381; for (let i = 0; i < text.length; i++) h = (h * 33 ^ text.charCodeAt(i)) >>> 0; return `${h.toString(16)}/${text.length}`; };
    log(c, id, "edit", 0, `${via}: ${before ? mark(before.html) : "new"} -> ${mark(written.html)}`);
    if (at >= 0) c.blocks[at] = written;
    else {
      const after = c.blocks.findIndex(b => b.id === afterId);
      c.blocks.splice(after >= 0 ? after + 1 : c.blocks.length, 0, written);
    }
    c.hidden = c.hidden.filter(h => h !== id);
    if (sameWords && c.open[id]) c.open[id] = c.open[id]!.filter(i => i.kind === "content"); else delete c.open[id];
    if (c.open[id] && !c.open[id]!.length) delete c.open[id];
    return ok(`Saved "${id}" (${written.html.length} chars).${sameWords ? " The words are unchanged, so the evidence review is not repeated." : ""}`);
  }

  const phaseResult = (receipt: ComposerPhaseReceipt): ComposerPhaseResult => ({ observation: receipt.observation, ...(!receipt.success ? { error: true } : {}), receipt });
  const receiptOf = (validation: Pick<ComposerOperatorValidation, "digest">, stage: ComposerPhaseReceipt["stage"], success: boolean, observation: string, detail: Partial<ComposerPhaseReceipt> = {}): ComposerPhaseReceipt => ({ ...detail, stage, digest: validation.digest, success, at: new Date().toISOString(), observation, issues: detail.issues ?? [] });
  const sameReceipt = (validation: ComposerOperatorValidation, receipt: ComposerPhaseReceipt | undefined, stage: ComposerPhaseReceipt["stage"]) => receipt?.stage === stage && receipt.success && receipt.digest === validation.digest;
  const contentComplete = (validation: ComposerOperatorValidation, state: S) => validation.blockIds.every(id => sameReceipt(validation, validation.content[id], "content") && validation.content[id]!.blockId === id && block(state, id)?.state === "passed");
  const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 2000);

  async function currentValidation(state: S): Promise<ComposerOperatorValidation | string> {
    if (!setup.operatorValidation) return "Operator validation is not enabled for this composer.";
    const validation = operatorState(state.composer).operatorValidation;
    if (!validation || validation.schema !== "composer-operator-validation.v1" || validation.runId !== (setup.ledger.runId ?? null) || !sameReceipt(validation, validation.prepare, "prepare")) return "Run prepare before this operator stage.";
    if (validation.digest !== await operatorDigest(state) || JSON.stringify(validation.blockIds) !== JSON.stringify(state.composer.blocks.map(b => b.id))) return "The report, evidence or research state changed after prepare. Run prepare again; prior phase receipts cannot validate different inputs.";
    return validation;
  }

  async function renderingProblems(qa: Pick<QaResult, "unavailable" | "scores" | "visualReviewed" | "issues" | "errors" | "covered" | "measured" | "metrics">, ids: string[]): Promise<string[]> {
    const { VIEWPORTS, visualPasses } = await import("./qa.ts");
    const problems: string[] = [];
    if (qa.unavailable) problems.push(qa.unavailable);
    if (!qa.visualReviewed || !visualPasses(qa.scores)) problems.push("A successful visual review meeting every design score threshold is required.");
    if (qa.errors?.length) problems.push(...qa.errors);
    for (const viewport of VIEWPORTS) {
      const measured = qa.metrics?.[viewport.name];
      if (!measured || !Number.isFinite(measured.stageWidth) || measured.stageWidth <= 0 || ids.some(id => !qa.measured?.[viewport.name]?.includes(id) || !qa.covered?.[viewport.name]?.includes(id))) problems.push(`${viewport.name}: every block must have browser measurements and screenshots actually sent to the visual reviewer.`);
    }
    problems.push(...qa.issues.filter(issue => issue.severity !== "minor" || issue.kind === "interaction").map(issue => `Block "${issue.block}" [${issue.kind}${issue.viewport ? `, ${issue.viewport}` : ""}]: ${issue.problem}`));
    return [...new Set(problems)];
  }

  const stages = {
    async prepare(state: S): Promise<ComposerPhaseResult> {
      if (!setup.operatorValidation) return fail("Operator validation is not enabled for this composer.");
      const c = state.composer;
      const missing = requiredOf(state).filter(id => !block(state, id));
      if (missing.length) return fail(`Write the required blocks first: ${missing.join(", ")}.`);
      const invariant = setup.hardPrecheck?.(state);
      if (invariant) return fail(`Not prepared: ${invariant}`);
      const unmet = setup.precheck?.(state);
      if (unmet) return fail(`Not prepared: ${unmet}`);
      orderBlocks(state);
      const digest = await operatorDigest(state), prior = operatorState(c).operatorValidation;
      if (prior?.schema === "composer-operator-validation.v1" && prior.digest === digest && prior.runId === (setup.ledger.runId ?? null) && sameReceipt(prior, prior.prepare, "prepare")) return phaseResult(prior.prepare);
      // An inherited passed flag or old receipt is not an operator review. Only the server resets it; material,
      // computations, source bindings, frozen research context and the historical edit log remain untouched.
      c.blocks.forEach(b => { b.state = "draft"; });
      c.passed = {}; c.reviews = {}; c.rounds = { content: 0, render: 0 };
      c.open = {}; c.ladder = {}; c.hidden = []; c.published = null; c.phase = "content"; c.settledBy = "agent";
      delete c.changes;
      const research = state as S & { periodic?: { semanticAuditReceipt?: unknown } };
      if (research.periodic) delete research.periodic.semanticAuditReceipt;
      const prepare = receiptOf({ digest }, "prepare", true, `Prepared ${c.blocks.length} blocks for independent operator validation.`);
      operatorState(c).operatorValidation = { schema: "composer-operator-validation.v1", digest, runId: setup.ledger.runId ?? null, blockIds: c.blocks.map(b => b.id), prepare, content: {} };
      return phaseResult(prepare);
    },
    async content(state: S, blockId: string): Promise<ComposerPhaseResult> {
      const validation = await currentValidation(state);
      if (typeof validation === "string") return fail(validation);
      const b = block(state, blockId);
      if (!b) return fail(`No block "${blockId}".`);
      if (sameReceipt(validation, validation.content[blockId], "content")) return phaseResult(validation.content[blockId]!);
      delete validation.semantic; delete validation.render; delete validation.shadow;
      try {
        state.composer.phase = "content";
        const result = await settleContent(state, false, blockId);
        const issues = result.reviews.flatMap(review => review.issues ?? []);
        const input = result.reviews[0]?.input;
        const unchanged = validation.digest === await operatorDigest(state);
        const success = unchanged && result.reviews.length === 1 && result.reviews[0]!.issues !== null && b.state === "passed" && !result.notes.length;
        const observation = !unchanged ? "Content validation changed the research inputs. Run prepare again before continuing."
          : success ? `Evidence review completed for "${blockId}".${issues.length ? ` ${issues.length} minor point(s) recorded.` : ""}`
            : `Evidence review did not pass for "${blockId}":\n${result.notes.join("\n\n") || "No complete independent block review was returned."}`;
        validation.content[blockId] = receiptOf(validation, "content", success, observation, { blockId, issues,
          ...(input ? { inputHash: input.inputHash, blockHash: input.blockHash, requestPolicy: input.requestPolicy } : {}),
          ...(result.reviews.some(review => review.issues === null) ? { unavailable: "The independent block evidence review was unavailable." } : {}) });
      } catch (error) {
        validation.content[blockId] = receiptOf(validation, "content", false, `Evidence review failed for "${blockId}": ${errorText(error)}`, { blockId, unavailable: errorText(error) });
      }
      return phaseResult(validation.content[blockId]!);
    },
    async reuseContent(state: S, blockId: string, proof: ComposerContentReuseProof): Promise<ComposerPhaseResult> {
      const validation = await currentValidation(state);
      if (typeof validation === "string") return fail(validation);
      const b = block(state, blockId);
      if (!b) return fail(`No block "${blockId}".`);
      try {
        const hash = (value: string) => /^[a-f0-9]{64}$/.test(value);
        const original = proof.receipt;
        if (proof.reconstruction !== "reconstructedLegacy-v1" || !proof.sourceRunId || proof.sourcePhase !== `content:${blockId}`
          || !proof.beforeStateRef.key || !hash(proof.beforeStateRef.hash) || (proof.afterStateRef && (!proof.afterStateRef.key || !hash(proof.afterStateRef.hash)))
          || original.stage !== "content" || original.success !== true || original.blockId !== blockId || original.unavailable || original.reusedFrom
          || original.issues.some(issue => issue.kind !== "content" || issue.severity !== "minor")
          || !hash(proof.receiptHash) || await sha256(JSON.stringify(original)) !== proof.receiptHash) return fail(`Historical content proof for "${blockId}" is not an original successful source-bound review.`);
        const oldHashes = await blockReviewInputHashes(proof.input);
        if (proof.input.inputHash !== oldHashes.inputHash || proof.input.requestHash !== oldHashes.inputHash || proof.input.blockHash !== oldHashes.blockHash
          || (original.inputHash && original.inputHash !== oldHashes.inputHash) || (original.blockHash && original.blockHash !== oldHashes.blockHash)
          || (original.requestPolicy && original.requestPolicy !== proof.input.requestPolicy)) return fail(`The reconstructed historical input for "${blockId}" does not match its declared request or block hash.`);
        const usage = proof.usage;
        if (usage.outcome !== "ok" || usage.runId !== proof.sourceRunId || usage.stage !== `artifact-review-${blockId}` || usage.stage !== proof.input.stage
          || usage.model !== proof.input.model || usage.reasoning !== proof.input.effort || !Number.isFinite(Date.parse(usage.at))
          || !Number.isFinite(Date.parse(original.at)) || Date.parse(usage.at) > Date.parse(original.at)) return fail(`The successful historical model usage for "${blockId}" does not match the reconstructed request.`);
        const passedBefore = state.composer.passed?.[blockId] ?? [];
        if (JSON.stringify(passedBefore) !== JSON.stringify(proof.passedBefore)) return fail(`The accepted sentences before "${blockId}" differ from the original before-state.`);
        const input = await contentInput(state, blockId);
        if (!input || input.inputHash !== oldHashes.inputHash || input.blockHash !== oldHashes.blockHash) return fail(`The actual current review request or complete HTML/title/sources for "${blockId}" differs from the successful historical review.`);
        const passedAfter = passedAfterBlockReview(b, passedBefore, original.issues);
        if (JSON.stringify(passedAfter) !== JSON.stringify(proof.passedAfter)) return fail(`The accepted sentences after "${blockId}" cannot be reproduced from the original successful review.`);
        if (validation.digest !== await operatorDigest(state)) return fail("Reconstructing the review input changed the research state. Run prepare again.");
        if (sameReceipt(validation, validation.content[blockId], "content")) return phaseResult(validation.content[blockId]!);
        delete validation.semantic; delete validation.render; delete validation.shadow;
        state.composer.phase = "content";
        (state.composer.passed ??= {})[blockId] = passedAfter;
        b.state = "passed";
        delete state.composer.open[blockId];
        const reusedFrom: ComposerContentReuseSource = {
          reconstruction: proof.reconstruction, sourceRunId: proof.sourceRunId, sourcePhase: proof.sourcePhase,
          beforeStateRef: { ...proof.beforeStateRef }, ...(proof.afterStateRef ? { afterStateRef: { ...proof.afterStateRef } } : {}),
          receiptHash: proof.receiptHash, inputHash: input.inputHash, blockHash: input.blockHash, requestPolicy: input.requestPolicy, usage: { ...usage },
        };
        log(state.composer, blockId, "content", 0, `historical review reused: ${proof.sourceRunId}/${proof.sourcePhase}, request ${input.inputHash}`);
        validation.content[blockId] = receiptOf(validation, "content", true, `Reused the verified successful historical evidence review for "${blockId}"; the actual request and complete block are unchanged. No new model request was sent.`, {
          blockId, issues: original.issues.map(issue => ({ ...issue })), inputHash: input.inputHash, blockHash: input.blockHash, requestPolicy: input.requestPolicy, reusedFrom,
        });
        return phaseResult(validation.content[blockId]!);
      } catch (error) {
        return fail(`Historical content reuse failed for "${blockId}": ${errorText(error)}`);
      }
    },
    async semantic(state: S): Promise<ComposerPhaseResult> {
      const validation = await currentValidation(state);
      if (typeof validation === "string") return fail(validation);
      if (!contentComplete(validation, state)) return fail("Complete a successful independent content stage for every prepared block before the full-document audit.");
      if (sameReceipt(validation, validation.semantic, "semantic")) return phaseResult(validation.semantic!);
      delete validation.render; delete validation.shadow;
      try {
        if (!setup.audit) throw new Error("A full-document independent audit is not configured.");
        const issues = await auditDocument(state);
        const unchanged = validation.digest === await operatorDigest(state);
        const success = unchanged && !issues.length;
        validation.semantic = receiptOf(validation, "semantic", success, !unchanged ? "The independent audit changed the research inputs. Run prepare again."
          : success ? "The full-document independent audit passed for these exact research inputs."
            : `The full-document independent audit found problems:\n${issues.map(issue => `Block "${issue.block}": ${issue.problem}`).join("\n")}`, { issues });
      } catch (error) {
        validation.semantic = receiptOf(validation, "semantic", false, `The full-document independent audit failed: ${errorText(error)}`, { unavailable: errorText(error) });
      }
      return phaseResult(validation.semantic!);
    },
    async render(state: S): Promise<ComposerPhaseResult> {
      const validation = await currentValidation(state);
      if (typeof validation === "string") return fail(validation);
      if (!contentComplete(validation, state) || !sameReceipt(validation, validation.semantic, "semantic")) return fail("Complete every content stage and the full-document independent audit before rendering.");
      if (sameReceipt(validation, validation.render, "render")) return phaseResult(validation.render!);
      delete validation.shadow;
      const c = state.composer;
      try {
        c.phase = "render";
        (c.rounds ??= { content: 0, render: 0 }).render += 1;
        const draft = await saveDraft(state);
        const { reviewRendering } = await import("./qa.ts");
        const qa = await reviewRendering(setup.env, await renderUrl(state, draft.version), validation.blockIds, setup.ledger, { strict: true, requireVisual: true, expectedHash: draft.hash });
        await recordCheck(setup.env, c.artifact.kind, c.artifact.ticker, c.artifact.subject, draft.version, "render", c.rounds.render, { operator: true, digest: validation.digest, ...qa });
        const problems = await renderingProblems(qa, validation.blockIds);
        if (validation.digest !== await operatorDigest(state)) problems.push("The report or research inputs changed during rendering. Run prepare again.");
        for (const id of Object.keys(c.open)) {
          c.open[id] = c.open[id]!.filter(issue => issue.kind === "content");
          if (!c.open[id]!.length) delete c.open[id];
        }
        for (const issue of qa.issues) {
          if (issue.severity !== "minor" || issue.kind === "interaction") (c.open[issue.block] ??= []).push(issue);
          else log(c, issue.block, "render", 0, `minor advice: ${issue.problem}`);
        }
        validation.render = receiptOf(validation, "render", !problems.length, problems.length ? `The rendered report did not pass:\n${problems.join("\n")}` : "Browser measurements and independent visual review passed at every required viewport.", {
          draft: { version: draft.version, hash: draft.hash }, scores: qa.scores, covered: qa.covered, measured: qa.measured, metrics: qa.metrics,
          errors: qa.errors ?? [], shots: qa.shots, visualReviewed: qa.visualReviewed, issues: qa.issues, ...(qa.unavailable ? { unavailable: qa.unavailable } : {}),
          ...(qa.visualVerdict !== undefined ? { visualVerdict: qa.visualVerdict, visualIdentifiersValid: qa.visualIdentifiersValid, invalidVisualIdentifiers: qa.invalidVisualIdentifiers } : {}),
        });
      } catch (error) {
        validation.render = receiptOf(validation, "render", false, `Rendering validation failed: ${errorText(error)}`, { unavailable: errorText(error) });
      }
      return phaseResult(validation.render!);
    },
    async shadow(state: S): Promise<ComposerPhaseResult> {
      if (setup.publicationMode !== "shadow") return fail("The operator shadow stage requires publicationMode=shadow; public publication is not permitted.");
      const validation = await currentValidation(state);
      if (typeof validation === "string") return fail(validation);
      const rendered = validation.render;
      if (!contentComplete(validation, state) || !sameReceipt(validation, validation.semantic, "semantic") || !sameReceipt(validation, rendered, "render") || !rendered?.draft
        || (await renderingProblems({ ...rendered, scores: rendered.scores ?? null, issues: rendered.issues, unavailable: rendered.unavailable ?? null }, validation.blockIds)).length) return fail("A shadow requires successful content, full-document audit and strict rendering receipts for these exact inputs.");
      const invariant = setup.hardPrecheck?.(state);
      if (invariant) return fail(`Not published: ${invariant}`);
      if (validation.digest !== await operatorDigest(state)) return fail("Not published: the final invariant check changed the research inputs. Run prepare again.");
      if (sameReceipt(validation, validation.shadow, "shadow") && state.composer.published?.version === rendered.draft.version && state.composer.published.hash === rendered.draft.hash) return phaseResult(validation.shadow!);
      try {
        const result = await publish(state, rendered.draft);
        validation.shadow = receiptOf(validation, "shadow", !result.error, result.observation, { ...(state.composer.published ? { published: { ...state.composer.published } } : {}) });
      } catch (error) {
        validation.shadow = receiptOf(validation, "shadow", false, `Shadow validation failed: ${errorText(error)}`, { unavailable: errorText(error) });
      }
      return phaseResult(validation.shadow!);
    },
  };

  const tools: AnyTool<S>[] = [
    tool<S>("outline", "List the document's blocks: id, title, state, length and open problems, and the required blocks still missing.", {}, [], (_a, state) => {
      const c = state.composer;
      const rows = c.blocks.map(b => `- ${b.id} "${b.title}" [${b.state}] ${b.html.length} chars${c.open[b.id]?.length ? `, ${c.open[b.id]!.length} open problem(s)` : ""}`);
      const missing = requiredOf(state).filter(id => !block(state, id));
      return ok(`${rows.join("\n") || "No blocks yet."}${missing.length ? `\nRequired blocks still missing: ${missing.join(", ")}` : ""}\nSources: ${Object.keys(c.sources).length}; charts: ${Object.keys(c.charts).join(", ") || "none"}`);
    }),
    tool<S>("read_block", "Read one block's current HTML.", { id: { type: "string" } }, ["id"], (a, state) => {
      const b = block(state, str(a.id));
      if (!b) return fail(`No block "${str(a.id)}".`);
      if (state.composer.hidden.includes(b.id)) return ok(`Block "${b.id}" ("${b.title}") is being rewritten from scratch; its earlier wording is withdrawn.`);
      return ok(b.html);
    }),
    tool<S>("write_blocks", `${setup.completeInitialSubmission ? "Submit the complete new report in one call after its sources, facts, computations and research context are ready. Include every required section exactly once. Valid sections are kept as private drafts; a failed section is not saved, so repair only the named failed sections. Finish still requires every required section and all reviews before publication. For an existing report, " : "Create or replace blocks, several at once: "}each block has its id (lowercase slug) and inner HTML, and optionally the block id it goes after. Each is checked against the component rules, the theme's classes and the sources before it is saved; the reply lists every problem, block by block. To change part of a block that exists, use edit_block instead.`, {
      blocks: { type: "array", items: { type: "object", properties: { id: { type: "string" }, html: { type: "string" }, after: { type: "string", description: "Place a new block after this block id; omit to keep its place or append." } }, required: ["id", "html"] } },
    }, ["blocks"], async (a, state) => {
      const list = Array.isArray(parsed(a.blocks)) ? parsed(a.blocks) as Array<Record<string, unknown>> : [];
      if (!list.length) return fail("write_blocks needs blocks: [{id, html}].");
      const complete = setup.completeInitialSubmission && !state.composer.blocks.length;
      if (complete) {
        const ids = list.map(item => str(item?.id).trim());
        const missing = requiredOf(state).filter(id => !ids.includes(id));
        if (ids.some(id => !ARTIFACT_BLOCK_ID.test(id)) || new Set(ids).size !== ids.length || missing.length) return fail(`Submit the complete report with unique valid section ids in one write_blocks call.${missing.length ? ` Required sections missing: ${missing.join(", ")}.` : ""} No sections were saved.`);
      }
      const out: Result[] = [];
      for (const item of list) out.push(await save(state, str(item?.id).trim(), str(item?.html), str(item?.after), "write_blocks"));
      const failed = out.some(r => r.error);
      return { observation: out.map(r => r.observation).join("\n"), ...(failed ? { error: true } : {}) };
    }, 3 * 60_000),
    tool<S>("edit_block", "Change parts of one block and keep the rest: each edit replaces a piece of the block's HTML (old, copied exactly from read_block, long enough to occur once) with new HTML. The sentences you do not touch keep the review they passed. Send several edits at once.", {
      id: { type: "string" }, edits: { type: "array", items: { type: "object", properties: { old: { type: "string" }, new: { type: "string" } }, required: ["old", "new"] } },
    }, ["id", "edits"], async (a, state) => {
      const b = block(state, str(a.id));
      if (!b) return fail(`No block "${str(a.id)}".`);
      if (state.composer.hidden.includes(b.id)) return fail(`Block "${b.id}" is being rewritten from scratch; write it whole with write_blocks.`);
      const edits = Array.isArray(parsed(a.edits)) ? parsed(a.edits) as Array<Record<string, unknown>> : [];
      if (!edits.length) return fail("edit_block needs edits: [{old, new}].");
      let html = b.html;
      for (const [n, edit] of edits.entries()) {
        const old = str(edit?.old), next = str(edit?.new);
        if (!old) return fail(`Edit ${n + 1}: old is empty.`);
        const count = html.split(old).length - 1;
        if (count === 1) { html = html.replace(old, () => next); continue; }
        if (count > 1) return fail(`Edit ${n + 1}: old occurs ${count} times in the block; copy more of the HTML around it. Nothing was saved.`);
        // The same piece with its spacing written differently is still the piece meant.
        const loose = new RegExp(old.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"));
        const found = loose.exec(html);
        if (!found) { const head = old.trim().slice(0, 24), near = html.indexOf(head); return fail(`Edit ${n + 1}: old is not in the block${near >= 0 ? `; the nearest piece reads: ${html.slice(Math.max(0, near - 40), near + 200)}` : "; read_block shows its current HTML"}. Nothing was saved.`); }
        html = html.slice(0, found.index) + next + html.slice(found.index + found[0].length);
      }
      return save(state, b.id, html, "", "edit_block");
    }),
    tool<S>("apply_fixes", "Accept the review's own corrections. With no arguments, every correction of every block is applied in this one call; with id (and optionally numbers, as finish or view_issue list them), only those of one block. A problem whose correction is to remove the sentence has it removed; one with a replacement sentence has it put in, when the faulted words stand alone in the block's HTML. A problem it cannot apply is named, for you to change with edit_block.", {
      id: { type: "string" }, numbers: { type: "array", items: { type: "number" } },
    }, [], async (a, state) => {
      const c = state.composer;
      const ids = str(a.id) ? [str(a.id)] : c.blocks.map(b => b.id).filter(id => c.open[id]?.some(i => i.kind === "content"));
      if (!ids.length) return fail("No open problems to correct; see view_issue.");
      const lines: string[] = [];
      let applied = 0, failed = false;
      for (const id of ids) {
        const b = block(state, id), issues = c.open[id] ?? [];
        if (!b || !issues.length) { lines.push(`"${id}": no open problems; see view_issue.`); continue; }
        const given = a.numbers === undefined ? [] : (Array.isArray(parsed(a.numbers)) ? parsed(a.numbers) as unknown[] : [a.numbers]).map(Number);
        const numbers = (given.length ? given : issues.map((_, i) => i + 1)).filter(n => Number.isInteger(n) && issues[n - 1]);
        let html = b.html;
        const done: string[] = [], left: string[] = [];
        for (const n of numbers) {
          const issue = issues[n - 1]!;
          const replacement = issue.replacement?.trim();
          if (issue.kind !== "content" || !issue.quote || !replacement) { left.push(`${n}: the review gave no correction to apply`); continue; }
          if (/^delete\.?$/i.test(replacement)) {
            const cut = conservativeBlock({ ...b, html }, [issue]);
            if (cut.empty) { left.push(`${n}: removing it would leave the block empty`); continue; }
            html = serializeHtml(parseHtml(cut.html).nodes.slice(0, -1));
            done.push(`${n}: sentence removed`);
          } else if (html.split(issue.quote).length - 1 === 1 && !/[<>]/.test(replacement)) {
            html = html.replace(issue.quote, () => replacement.replace(/&/g, "&amp;"));
            done.push(`${n}: replaced`);
          } else left.push(`${n}: the faulted words carry figures or links, so the replacement is yours to write with edit_block: ${replacement.slice(0, 300)}`);
        }
        if (!done.length) { lines.push(`"${id}": nothing applied.\n${left.join("\n")}`); continue; }
        const saved = await save(state, b.id, html, "", "apply_fixes");
        if (saved.error) failed = true; else applied += done.length;
        lines.push(`${saved.observation}\n${[...done, ...left].join("\n")}`);
      }
      return { observation: lines.join("\n\n"), ...(failed || !applied ? { error: true } : {}) };
    }),
    tool<S>("remove_block", "Remove a block that is not required, with the reason.", { id: { type: "string" }, reason: { type: "string" } }, ["id", "reason"], (a, state) => {
      const c = state.composer, id = str(a.id);
      if (requiredOf(state).includes(id)) return fail(`"${id}" is required and cannot be removed; rewrite it instead.`);
      if (!block(state, id)) return fail(`No block "${id}".`);
      c.blocks = c.blocks.filter(b => b.id !== id);
      delete c.open[id];
      log(c, id, "compose", 0, `removed: ${str(a.reason)}`);
      return ok(`Removed "${id}".`);
    }),
    tool<S>("move_block", "Move a block after another block (or to the top with after \"\").", { id: { type: "string" }, after: { type: "string" } }, ["id", "after"], (a, state) => {
      const c = state.composer, b = block(state, str(a.id));
      if (!b) return fail(`No block "${str(a.id)}".`);
      c.blocks = c.blocks.filter(x => x !== b);
      const after = c.blocks.findIndex(x => x.id === str(a.after));
      c.blocks.splice(after + 1, 0, b);
      return ok(`Order: ${c.blocks.map(x => x.id).join(", ")}`);
    }),
    ...(setup.chart ? [tool<S>("add_chart", "Compile a chart from series the data holds (the lens chart grammar: id, title, aspect, span, series refs, marks). On success, place it in a block with <figure data-chart=\"id\"></figure>.", {
      chart: { type: "object", description: "A chart spec: {id, title, aspect: wide|square|tall, span: quarter|fiscal_year (required), series:[{id, ref, transform?}], marks:[{type, series:[…]}]}; refs are the ones company_overview and read_series list" },
    }, ["chart"], (a, state) => {
      const spec = parsed(a.chart) as LensChart;
      if (!spec || typeof spec !== "object" || typeof spec.id !== "string" || !ARTIFACT_BLOCK_ID.test(spec.id)) return fail("A chart needs an id (lowercase slug) and the chart grammar's fields.");
      const result = compileChart(spec, setup.chart!.data, setup.chart!.periodEnd);
      if (!result.chart) return fail(`The chart did not compile:\n${result.errors.map(e => `- ${e}`).join("\n")}`);
      const width = 720, svg = renderChartSvg(result.chart, { width, height: chartHeight(width, result.chart.aspect) }, { still: true });
      state.composer.charts[spec.id] = { id: spec.id, title: result.chart.title ?? spec.title ?? "", svg, points: [], compiled: result.chart };
      return ok(`Chart "${spec.id}" compiled${result.notes.length ? ` (${result.notes.join("; ")})` : ""}. Place it with <figure data-chart="${spec.id}"></figure>.`);
    })] : []),
    createAddDiagramTool<S>(),
    ...(setup.studio?.enabled && !setup.operatorValidation
      ? createStudioTools<S>({
          env: setup.env,
          ledger: setup.ledger,
          sectorGuide: setup.studio.sectorGuide,
          rubric: setup.studio.rubric,
          requiredBlocks: state => requiredOf(state),
          maxDesignerCalls: setup.studio.maxDesignerCalls,
          maxQaCalls: setup.studio.maxQaCalls,
          readSource: (id, state) => setup.read(id, state),
          resolveSource: setup.resolve,
          saveBlock: async (state, id, html, afterId, via, requireFactLock) => {
            const res = await save(state, id, html, afterId, via, requireFactLock);
            return { ok: !res.error, observation: res.observation };
          },
          ...(setup.chart
            ? {
                compileChart: (specRaw, state) => {
                  const spec = specRaw as unknown as LensChart;
                  if (!spec || typeof spec !== "object" || typeof spec.id !== "string" || !ARTIFACT_BLOCK_ID.test(spec.id)) {
                    return { ok: false, observation: "A chart needs an id (lowercase slug) and chart grammar fields." };
                  }
                  const result = compileChart(spec, setup.chart!.data, setup.chart!.periodEnd);
                  if (!result.chart) {
                    return { ok: false, observation: `The chart did not compile:\n${result.errors.map(e => `- ${e}`).join("\n")}` };
                  }
                  const width = 720;
                  const svg = renderChartSvg(result.chart, { width, height: chartHeight(width, result.chart.aspect) }, { still: true });
                  state.composer.charts[spec.id] = { id: spec.id, title: result.chart.title ?? spec.title ?? "", svg, points: [], compiled: result.chart };
                  return { ok: true, id: spec.id, observation: `Chart "${spec.id}" compiled. Place it with <figure data-chart="${spec.id}"></figure>.` };
                },
              }
            : {}),
          saveDraft: state => saveDraft(state),
          renderUrl: (state, version) => renderUrl(state, version),
          recordQaCheck: (state, version, round, payload) =>
            recordCheck(setup.env, state.composer.artifact.kind, state.composer.artifact.ticker, state.composer.artifact.subject, version, "studio-qa", round, payload),
        })
      : []),
    tool<S>("view_issue", "Show the open problems of one block, with the viewport and design scores where they came from the rendering.", { id: { type: "string" } }, ["id"], (a, state) => {
      const issues = state.composer.open[str(a.id)] ?? [];
      return ok(issues.length ? issues.map((i, n) => `${n + 1}. [${i.kind}, ${i.severity}${i.viewport ? `, ${i.viewport}` : ""}] ${i.quote ? `"${i.quote}" — ` : ""}${i.problem}${i.suggestion ? ` Suggestion: ${i.suggestion}` : ""}`).join("\n") : "No open problems.");
    }),
    tool<S>("contest_issue", "Contest one open problem of a block (its number from view_issue) with your argument and quotations from the sources. An independent arbiter rules, and the ruling is final. Measured rendering problems cannot be contested.", {
      id: { type: "string" }, number: { type: "number" }, argument: { type: "string" },
      quotes: { type: "array", items: { type: "object", properties: { source: { type: "string" }, text: { type: "string" } }, required: ["source", "text"] } },
    }, ["id", "number", "argument"], async (a, state) => {
      const c = state.composer, id = str(a.id), b = block(state, id);
      const issues = c.open[id] ?? [];
      const issue = issues[Number(a.number) - 1];
      if (!b || !issue) return fail("No such open problem; see view_issue.");
      if (issue.contested) return fail("This problem was already ruled on.");
      if (issue.kind === "render" || issue.kind === "interaction") return fail("Measured rendering problems cannot be contested; change the layout.");
      issue.contested = true;
      const quotes = (Array.isArray(parsed(a.quotes)) ? parsed(a.quotes) as Array<Record<string, unknown>> : []).map(q => ({ source: str(q.source), text: str(q.text) }));
      let ruling: { issueStands: boolean; reason: string } | null;
      if (issue.kind === "content") ruling = await arbitrate(setup.env, issue, b, str(a.argument), quotes, ref => setup.read(ref, state), ledger(state));
      else {
        try {
          ruling = await judge<{ issueStands: boolean; reason: string }>(setup.env, {
            tool: "artifact-arbiter",
            stage: `artifact-arbiter-${id}`, effort: "high", ledger: { kind: "artifact-arbiter", ticker: c.artifact.ticker, ...(setup.ledger.runId ? { runId: setup.ledger.runId } : {}) },
            system: "You arbitrate one design remark about a research report block. The remark stands unless the author's reason shows it is mistaken for this block as written. Judge only this remark.",
            schema: { type: "object", additionalProperties: false, required: ["issueStands", "reason"], properties: { issueStands: { type: "boolean" }, reason: { type: "string" } } },
            text: JSON.stringify({ remark: { problem: issue.problem, suggestion: issue.suggestion ?? null, viewport: issue.viewport ?? null }, block: b.html.slice(0, 20_000), argument: str(a.argument).slice(0, 3000) }),
          });
        } catch (error) { if (!(error instanceof JudgeUnavailable)) throw error; ruling = null; }
      }
      log(c, id, issue.kind, 4, `contested: ${ruling ? (ruling.issueStands ? "stands" : "withdrawn") : "no ruling"} ${ruling?.reason ?? ""}`);
      if (!ruling) return ok("No ruling could be had; the problem stands. Change the block.");
      if (ruling.issueStands) return ok(`The problem stands: ${ruling.reason}`);
      c.open[id] = issues.filter(i => i !== issue);
      if (!c.open[id]!.length) { delete c.open[id]; if (issue.kind === "content" && b.state === "draft") b.state = "passed"; }
      return ok(`Withdrawn: ${ruling.reason}`);
    }, 6 * 60_000),
    tool<S>("finish", "Finish the document: the harness reviews every block against its sources, renders the report in the real page and reviews its design, then publishes or returns the problems to fix.", {}, [], (_a, state) => finish(state), 14 * 60_000),
  ];
  return { tools, stages, contentInput };
}

/** Producers that allow harness settlement can publish when their session ends without finishing. */
export async function deliverComposer<S extends { composer: ComposerState }>(state: S, setup: ComposerSetup<S>): Promise<boolean> {
  if (state.composer.phase === "published" || !state.composer.blocks.length) return state.composer.phase === "published";
  if (setup.settlement === "agent" || setup.hardPrecheck?.(state)) return false;
  state.composer.turns = Number.MAX_SAFE_INTEGER;
  state.composer.settledBy = "harness";
  const finish = composerTools(setup).find(t => t.name === "finish")!;
  const result = await finish.execute({}, { state, signal: new AbortController().signal, recipe: "artifact", stage: (_n: string, work: () => Promise<unknown>) => work() } as never) as Result;
  return (state.composer.phase as string) === "published" && !result.error;
}

async function pool<T, R>(items: T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await work(items[i]!); } }));
  return out;
}
const blockTextOf = (html: string) => checkBlock(html, { sourceUrl: () => null, charts: new Set() }).text;

/** What the composing session is told about the document it builds. */
const reviewInstructions = (settlement: ComposerSettlement) => settlement === "agent"
  ? "Correct every unresolved major issue with the editing tools and call finish again. Publication waits for the required blocks, evidence checks and rendering checks; the harness does not fill missing blocks, remove unresolved sentences or replace the layout for you. Sentences the review let stand are not judged again, so change only what is faulted."
  : `A block is reviewed ${CONTENT_ROUNDS} times at most, and after its last review the harness removes the sentences still open; sentences the review let stand are not judged again, so change only what is faulted.`;

export const COMPOSER_GUIDE = composerGuide("harness");
export function composerGuide(settlement: ComposerSettlement, studioEnabled = false): string { return `You build the report as an HTML document of blocks, one block per section, with the tools outline, read_block, write_blocks, edit_block, apply_fixes, remove_block, move_block, add_diagram, view_issue, contest_issue and finish. The document is a file you edit: write several blocks in one write_blocks call, and change a block that exists with edit_block rather than writing it again.${studioEnabled ? "\n\nStudio 3-Agent Collaboration (Option-A Recommended Workflow):\nYou are the Lead Research Agent sharing this live ArtifactDocument with two specialist subagents:\n1) Complete domain research, verify numbers/sources, build quantitative data charts (`chart_facts` / `add_chart`), and call `set_research_brief(headline, thesis, visualDirection, sections)` with structured section intents, priorities (`hero`/`core`/`supporting`/`appendix`), `keyFigures`, `tables`, `chartIdeas`, `diagramIdeas`, and verified `sourceIds`.\n2) Call `talk_to_designer(message, mode='draft')` so the Stage Designer subagent authors ALL HTML blocks, bespoke Tailwind layouts, and custom conceptual theme-safe SVG diagrams (`add_diagram`) directly into the shared workspace.\n3) Review what Stage Designer built via `outline` / `read_block` (use `talk_to_designer(mode='revise')` or `edit_block` for any factual/emphasis adjustment).\n4) Call `talk_to_visual_qa(message?, focusBlocks?)` to run L0 static checks, headless Chromium multi-viewport measurements, and visual screenshot review.\n5) Forward layout/visual/diagram fixes back to `talk_to_designer(mode='polish_layout_only', focusBlocks?)` (strict Fact-Lock preserves your audited prose/numbers so semantic audit is skipped/preserved!), re-verify via `talk_to_visual_qa()`, then call `finish()`." : ""}
Markup: shadcn/ui data-display components, written as their HTML with data-slot and Tailwind classes. Use whatever makes the point clearest: headings (h2 for the block title, h3 inside), paragraphs, lists, tables (<div data-slot="table-container"><table data-slot="table"><thead data-slot="table-header"><tr data-slot="table-row"><th data-slot="table-head">…), charts (<figure data-chart="id"></figure> after add_chart), custom conceptual/causal SVG diagrams (<figure data-diagram="id"></figure> after add_diagram, using site CSS theme variables such as var(--foreground), var(--chart-1), var(--gain), var(--loss)), tabs (<div data-slot="tabs"><div data-slot="tabs-list"><button data-slot="tabs-trigger" data-value="a">…</button></div><div data-slot="tabs-content" data-value="a">…</div></div>), accordions (accordion, accordion-item, accordion-trigger as a button, accordion-content), collapsible, tooltip (<span data-slot="tooltip" data-content="plain text">term</span>), progress (<div data-slot="progress" data-value="62" data-max="100"></div>), badge, alert, item, card, separator.
Classes: Tailwind utilities from the site theme only. Colours are theme names (foreground, muted-foreground, primary, border, card, muted, chart-1…chart-5, gain, loss, caution, brand, highlight); no palette colours and no arbitrary values in brackets. For responsive layout use container variants (@md:grid-cols-2), never sm:/md:/lg:; no dark: variants, no style attribute, no scripts.
Layouts: where one fits, use a layout the theme styles at every width instead of arranging classes yourself — ${Object.entries(ARTIFACT_PATTERNS).map(([name, p]) => `${name}: ${p.markup}`).join("; ")}. Organise periodic reports as a four-layer reading pyramid rather than a flat wall of paragraphs: (1) open with a concise verdict paragraph plus a 3–4 figure metrics strip and compact focus-grid (Positive vs Risks) so core judgment and tensions land in the first screen; (2) present core financial evidence visually first via compare tables (use th[data-sort] on numeric/percent columns and always include a YoY/Change column), figure-note charts, and tabs when switching perspectives; (3) show prior-quarter and guidance tracking visually with compare tables and progress-row completion bars; (4) fold 3+ secondary risk items or dense footnote/balance-sheet clauses into a default-collapsed disclosure-list accordion whose triggers carry a scannable headline and key numeric anchor in <small>, leaving full details inside accordion-content for on-demand expansion. Never stack more than two plain prose paragraphs without a table, chart, focus-grid, progress-row, or disclosure break.
Limits checked when a block is saved: an h2 under ${ARTIFACT_LAYOUT_LIMITS.headingChars} characters, at most ${ARTIFACT_LAYOUT_LIMITS.tableColumns} table columns, table cells under ${ARTIFACT_LAYOUT_LIMITS.cellChars} characters (prose goes in a qa list or accordion-content, not a table), at most ${ARTIFACT_LAYOUT_LIMITS.cards} cards and ${ARTIFACT_LAYOUT_LIMITS.badges} badges, no card inside a card.
House style: a research report, not a dashboard, read in one column at most 760px wide and on phones. Tables are for figures and short labels; a comparison made in sentences reads better as a list or short headed paragraphs. Separate sections with headings, text, thin rules and space; use tables, charts, tabs and other components freely where they carry the content; avoid wrapping content in many rounded bordered boxes, decorative badges, gradients and colour fills; use the highlight colour sparingly and gain/loss only for direction.
Evidence: every block cites the sources it rests on. Write figures as <data value="2876.8" data-ref="SOURCE_ID">$2,876.8m</data>, quotes as <blockquote data-source="SOURCE_ID">exact words</blockquote>, links as <a data-source="SOURCE_ID">text</a>. Write only what the material supports; where it does not settle a question, say what is not disclosed and what to look for next — that is part of the analysis.
Plan the document before writing: a periodic report reads best in four to eight blocks. Write each block once, carefully, from material you have read in this session; when you are no longer sure of a figure or a name, read it again before writing it. Call finish as soon as every block is written, leaving turns for the fixes it may ask for: finish reviews all the blocks at once against their sources, which no tool does before it, and returns the problems that would mislead a reader, block by block. ${reviewInstructions(settlement)} When finish asks for a change of layout, keep the words exactly: the same words laid out again are not reviewed a second time.`; }
