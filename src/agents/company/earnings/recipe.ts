import {handoffStatement, reviewReleaseQuestions, followupSchema, type EarningsQuestion, type EarningsHandoff} from "./earnings-handoff.ts";
import { topicRecordStatements, type QuarterBundleSpec, type TopicSourceInput } from "./quarter-bundle.ts";
import { excerpts } from "./research.ts";
import { openPeriodic } from "./periodic.ts";
import { isPilotMaterial } from "../../../foundation/filing-material/store.ts";
import type { AiEffort } from "../../../ai/models.ts";
import { resolveModelTarget } from "../../../ai/providers/index.ts";
import { companyResearchDependencyStatements } from "../../market/shared/index.ts";
import type { FrozenCompanyResearch } from "../../market/shared/contract.ts";
import { publicResearchTools, PUBLIC_RESEARCH_GUIDE, type ResearchContextState } from "../../market/shared/index.ts";
import { z } from "zod";
import { effectiveProviderFor, modelFor, reasoningFor } from "../../../ai/config.ts";
import { webTools, type WebToolState } from "../../../ai/compose/tools.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { handPolicy, handTool, type HandResult } from "../../../ai/pi/hand-tools.ts";
import type { PiLoaded } from "../../../ai/pi/host.ts";
import { unpackState } from "../../../ai/pi/state.ts";
import { auxCallsFromUsageRows, buildArticleTrace, saveArticleTrace, type AiUsageTraceRow } from "../../../ai/runs/article-trace.ts";
import type { TracePromptContext } from "../../../ai/runs/article-trace-contract.ts";
import { enrichFilingAuxCalls, filingExtraRules } from "./trace-prompts.ts";
import { defaultBudgetLine, type Recipe } from "../../../lib/recipe.ts";
import { D1SecRepository } from "./sec/d1.ts";
import { SEC_SUMMARY_VERSION, type SecFiling, type SecFilingSummary } from "./sec/sec.ts";
import type { FilingCardHighlight, FilingOverallSignal } from "./report-contract.ts";
import type { AnyTool } from "../../../ai/tools/registry.ts";
import type { MaterialRef, MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";
import { readMaterialSnapshot } from "../../../foundation/filing-material";
import { materialBlockId, readFilingMarkdown, searchFilingMarkdown, sourceText, withPreparedMaterialReadCache } from "../../../foundation/filing-material/read.ts";
import { FILING_SYSTEM, profileById, type FilingProfile, type ProfileId } from "./profiles.ts";
import { recordRunSummary, recordRunTurn, updateFiling } from "./store.ts";
import { filingMemoryStatements } from "./memory-source.ts";
import { composerGuide, composerTools, composerHarness, type ComposerSetup } from "../../../foundation/publishing/artifact/compose.ts";
import { PERIODIC_BLOCKS, periodicTools, type PeriodicState } from "./periodic.ts";
import { PERIODIC_EVIDENCE, PERIODIC_SYSTEM, EXPECTATIONS_GUIDE } from "./prompts.ts";
import { blockText, openComposer, registerSource, sentencesOf, type ComposerState } from "../../../foundation/publishing/artifact/document.ts";
import { artifactHeadGuard, artifactId, isArtifactPublicationConflict, readArtifactHead, readArtifactVersion, readWorkState, recordCheck, saveWorkState, type ArtifactHead } from "../../../foundation/publishing/artifact/store.ts";
import type { ArtifactDocument } from "../../../foundation/publishing/artifact-contract.ts";
import type { FilingExpectations } from "./expectations.ts";
import { filingSemanticAudit } from "./semantic-audit.ts";
import { createDoSandboxExecutor, type SandboxRpcStub } from "../../../ai/sandbox/index.ts";
import { createBashPiLoaded } from "./bash-recipe.ts";
import { shadowResumeEnvironment } from "./shadow-budget.ts";
import { SHADOW_RESUME_CALLS } from "./shadow-resume.ts";
import { sha256 } from "../../../lib/sha256.ts";
import { documentContentDigest, studioConfigForSector } from "../../../foundation/artifact-studio/index.ts";
import { saveFilingImpact } from "./impact-publication.ts";
import type { ShadowContextExtension } from "./shadow-context.ts";

/** What the session is rebuilt from after an eviction. */
export type FilingMode = { mode?: "revise" | "rewrite" | "evolve" } | { mode: "resume"; checkpoint: string; checkpointHash?: string };
export type FilingReviewerCorrectionReview={sourcePhase?:"semantic";semanticReceiptHash:string}|{sourcePhase:`content:${typeof PERIODIC_BLOCKS[number]}`;contentReceiptHash:string};
export type FilingReviewerCorrection={sourceOperatorRunId:string;failedStateHash:string;correctionsHash:string;reviewCallsInherited:number}&FilingReviewerCorrectionReview;
export type FilingOperatorAuthor = {sourceRunId:string;checkpointHash:string;planHash:string;author:{model:"gpt-6.1-sol";effort:"max";runId:string;promptVersion:string};authorUsage:{status:"unavailable";tokens:null;cost:null};reviewerCorrection?:FilingReviewerCorrection};
export type FilingSpec = { runtimeMode?: "legacy" | "bash"; copyFlow?:{releasePeriod:string|null;handoff:EarningsHandoff|null;deadline?:number}; quarterBundle?: QuarterBundleSpec; artifactSubject?: string; targetVersion?: number | null; priorArtifactSubject?: string | null; priorVersion?: number | null; incomingSources?: TopicSourceInput[]; expectations?: FilingExpectations; operatorCompletion?:FilingOperatorAuthor; shadow?: boolean; shadowModel?: string; shadowEffort?: AiEffort; shadowContextExtension?: ShadowContextExtension; publicResearch?: FrozenCompanyResearch; ticker: string; profile: ProfileId; filing: SecFiling; sessionId: string; jobId: string; jobVersion: string; requestedBy: "scheduled" | "manual"; material: MaterialRef } & FilingMode;
/** What a session keeps beside the published document, for the session that revises it and for a recheck. */
export type FilingWork = { material: MaterialRef; periodic?: PeriodicState; web: Record<string, string>; read: string[] };
export type FilingState = WebToolState & ResearchContextState & { copy?:{questions:EarningsQuestion[]}; composer: ComposerState; candidates: unknown[]; read?: string[]; web: Record<string, string>; category?: string; periodic?: PeriodicState; noRevision?: { reason: string; checkedSources: string[]; at: string } };

export async function readFilingCheckpoint(env: Pick<AnalysisEnv, "SEC_FILINGS">, key: string, material: MaterialRef, expectedHash?: string): Promise<FilingState> {
  const object = await env.SEC_FILINGS.get(key);
  if (!object) throw new Error(`FILING_CHECKPOINT_MISSING:${key}`);
  const body = await object.text();
  if (expectedHash && await sha256(body) !== expectedHash) throw new Error("FILING_CHECKPOINT_HASH_MISMATCH");
  const checkpoint = z.object({ material: z.object({ ticker: z.string(), accession: z.string(), version: z.string() }), state: z.string() }).parse(JSON.parse(body));
  if (checkpoint.material.ticker !== material.ticker || checkpoint.material.accession !== material.accession || checkpoint.material.version !== material.version) throw new Error("FILING_CHECKPOINT_MATERIAL_MISMATCH");
  return unpackState<FilingState>(checkpoint.state);
}

const ok = (observation: string): HandResult => ({ observation });
const CATEGORIES = ["earnings_update", "guidance", "m&a", "executive", "legal", "other"] as const;

function job(spec: FilingSpec, status: "complete" | "failed", at: string, errorDetail?: string) {
  return { jobId: spec.jobId, ticker: spec.ticker, accessionNumber: spec.filing.accessionNumber, analysisVersion: spec.jobVersion, attempt: 1, requestedBy: spec.requestedBy, workflowInstanceId: spec.sessionId,
    status, currentStage: status === "complete" ? "published" : "analysis", updatedAt: at, completedAt: at, ...(errorDetail ? { errorCode: "analysis_failed", errorDetail } : {}) };
}

/** The report as the filings list and the readers before artifacts store it: the summary block's title and the document's text. */
export function filingSummary(filing: SecFiling, report: { headline: string; text: string; category?: string; overallSignal?: FilingOverallSignal | null; highlights?: FilingCardHighlight[]; operatorCompletion?: FilingOperatorAuthor; source?: "deepseek" | "openrouter" }, at: string): SecFilingSummary {
  return { ticker: filing.ticker, form: filing.form, filingDate: filing.filingDate, accessionNumber: filing.accessionNumber, headline: report.headline, bullets: [], ...(report.overallSignal !== undefined ? { overallSignal: report.overallSignal } : {}), ...(report.highlights?.length ? { highlights: report.highlights } : {}), analystView: "", report: report.text,
    ...(report.category ? { eventCategory: report.category as SecFilingSummary["eventCategory"] } : {}), version: SEC_SUMMARY_VERSION, source: report.operatorCompletion ? "external" : (report.source ?? "deepseek"), generatedBy: report.operatorCompletion ? "operator" : "pi", ...(report.operatorCompletion ? { generation: report.operatorCompletion } : {}), generatedAt: at };
}

const artifactSubjectOf = (spec: Pick<FilingSpec, "artifactSubject" | "filing">) => spec.artifactSubject ?? spec.filing.accessionNumber;

const openState = (spec: FilingSpec): ComposerState => openComposer({ kind: "filing-report", ticker: spec.ticker, subject: artifactSubjectOf(spec), title: `${spec.ticker} ${spec.filing.form} ${spec.filing.reportDate || spec.filing.filingDate}`, lang: "en" });

function filingRecipe(env: AnalysisEnv, spec: FilingSpec, profile: FilingProfile, snapshot: MaterialSnapshot, base: { document: ArtifactDocument; work: FilingWork | null } | null, resumed: FilingState | null, priorSnapshots: MaterialSnapshot[],operator?:{onShadow:NonNullable<ComposerSetup<FilingState>["onShadow"]>}): Recipe<FilingSpec, boolean, FilingState> & {operatorStages?:ReturnType<typeof composerHarness<FilingState>>["stages"];operatorContentInput?:ReturnType<typeof composerHarness<FilingState>>["contentInput"]} {
  const db = env.DB!;
  const repository = new D1SecRepository(db);
  const { ticker, filing } = spec;
  const accession = filing.accessionNumber;
  const subject = artifactSubjectOf(spec);
  const isEvolution = spec.mode === "evolve" && Boolean(base);
  const incomingAccessions = new Set([accession, ...(spec.quarterBundle?.incomingSourceIds ?? []), ...(spec.incomingSources?.map(s => s.sourceId) ?? [])]);
  const externalSources = [...(spec.quarterBundle?.externalSources ?? []), ...(spec.incomingSources ?? [])]
    .filter((src, idx, all) => typeof src.text === "string" && all.findIndex(x => x.sourceId === src.sourceId) === idx);
  const readTopicSource = (source: QuarterBundleSpec["meta"]["sources"][number], readIds: ReadonlySet<string>) =>
    !!((source.sourceId && readIds.has(source.sourceId)) || (source.accessionNumber && readIds.has(source.accessionNumber)));
  const checkedTopicSources = (state: FilingState, version: number, now: string, checkedIds?: ReadonlySet<string>) => {
    const readIds = new Set(state.periodic?.incomingReadIds);
    return spec.quarterBundle?.meta.sources.map(source =>
      readTopicSource(source, incomingAccessions) && readTopicSource(source, readIds) && (!checkedIds || readTopicSource(source, checkedIds))
        ? { ...source, checkedAt: now, incorporatedInVersion: source.incorporatedInVersion ?? version }
        : source) ?? [];
  };
  const continueWaitingTopicRuns = async () => {
    if (spec.shadow) return;
    const waiting = await db.prepare("SELECT 1 FROM filing_analyses WHERE ticker = ? AND status = 'waiting' AND reason LIKE 'waiting for active topic%' LIMIT 1")
      .bind(ticker).first().catch(() => null);
    if (!waiting) return;
    const { startFilingRuns } = await import("./start.ts");
    await startFilingRuns(env, ticker, { requestedBy: "scheduled", runId: `topic-drain-${ticker}-${Date.now()}` }).catch(() => undefined);
  };
  const flow = !operator && spec.mode !== "resume" ? spec.copyFlow : undefined;
  const checklistStatement=(state:FilingState,edition:{version:number;hash:string},at:string)=>{
    const questions=state.copy?.questions;
    return flow?.releasePeriod && questions?.length ? handoffStatement(db,filing,flow.releasePeriod,snapshot.ref,edition,questions,at):null;
  };
  const web = webTools<FilingState>({ env, ticker, now: new Date().toISOString(), periodEnd: filing.reportDate, budget: { searches: 8, webReads: 8 }, register: (state, passage) => {
    const id = `w${state.used.webReads}`;
    state.web[id] = passage.text.slice(0, 30_000);
    registerSource(state.composer, id, { title: passage.title, url: /^https:\/\//.test(passage.url) ? passage.url : null, kind: "web" });
    return id;
  } });
  const find = async (terms: string[]) => {
    const matches = new Map<string, { id: string; title: string; text: string }>();
    for (const term of terms) {
      const found = await searchFilingMarkdown(env, snapshot, { query: term, limit: 3 });
      for (const match of found.matches) {
        const page = await readFilingMarkdown(env, snapshot, { anchor: match.anchor, maxChars: 12_000 });
        for (const id of page.blockIds.filter(id => materialBlockId(id) === match.anchor)) {
          const source = await sourceText(env, snapshot, id);
          if (source) matches.set(id, { id, title: `${filing.form} ${filing.reportDate || filing.filingDate}, ${source.title}`, text: source.text });
        }
      }
    }
    return [...matches.values()];
  };
  const publicContext = publicResearchTools<FilingState>(spec.publicResearch, env.SPONTRA_PUBLIC_ORIGIN);
  const companionAccessions = new Set(spec.quarterBundle?.companionMaterials.map(m => m.accession) ?? []);
  const periodic = periodicTools<FilingState>({ env, ticker, filing, snapshot, priorSnapshots, companionAccessions, isEvolution, incomingAccessions, expectations: spec.expectations, runId: spec.sessionId });
  const summarise = (state: FilingState, status: "published" | "failed") => recordRunSummary(db, {
    runId: spec.sessionId, ticker, accession, profile: profile.id, status, settledBy: state.composer.settledBy ?? null,
    reviewRounds: state.composer.rounds?.content ?? 0, renderRounds: state.composer.rounds?.render ?? 0, sectionsRead: state.read ?? [],
    charsRead: (state.read ?? []).reduce((sum, id) => sum + (state.periodic?.texts[id]?.length ?? 0), 0),
    blocks: state.composer.blocks.length, degraded: state.composer.blocks.filter(b => b.state === "conservative" || b.state === "safe-layout").map(b => b.id),
    detail: { ...(periodic ? periodic.detail(state) : {}), mode: spec.mode === "resume" ? "resume" : base ? "revise" : "rewrite", ...(state.composer.changes ? { changes: state.composer.changes } : {}), edits: state.composer.log.filter(l => l.phase === "edit").length },
  }).catch(error => console.error(JSON.stringify({ event: "filing-run-summary", ticker, accession, error: error instanceof Error ? error.message : String(error) })));
  const own: AnyTool<FilingState>[] = [
    ...(profile.id === "current" ? [handTool<FilingState>({ name: "set_category", description: `What kind of current report this is: ${CATEGORIES.join(", ")}.`, input_schema: { type: "object", properties: { category: { type: "string", enum: [...CATEGORIES] } }, required: ["category"] } },
      (args, state) => { state.category = CATEGORIES.includes(args.category as never) ? String(args.category) : "other"; return ok(`Category: ${state.category}.`); })] : []),
    ...(externalSources.length ? [handTool<FilingState>({
      name: "read_topic_source",
      description: "Read a newly attached topic source (such as an earnings call transcript or follow-up document). Supports optional focus terms, offset, and maxChars for multi-part reading of prepared remarks and Q&A.",
      input_schema: {
        type: "object",
        properties: {
          sourceId: { type: "string" },
          focus: { type: "array", items: { type: "string" } },
          offset: { type: "number" },
          maxChars: { type: "number" },
        },
        required: ["sourceId"],
      },
    }, (args, state) => {
      const id = String(args.sourceId ?? "").trim();
      const text = state.web[id];
      if (!id || text === undefined) return { observation: `Unknown external topic source: ${id}.`, error: true };
      if (!externalSources.some(source => source.sourceId === id) || !text.trim()) return { observation: `Unknown external topic source: ${id}.`, error: true };
      const periodicState = state.periodic ??= openPeriodic();
      periodicState.incomingRead = true;
      periodicState.texts[id] = text;
      if (!(periodicState.incomingReadIds ??= []).includes(id)) periodicState.incomingReadIds.push(id);
      if (!(state.read ??= []).includes(id)) state.read.push(id);
      const focus = Array.isArray(args.focus) ? args.focus.map(v => String(v).trim()).filter(Boolean) : [];
      const maxChars = Math.min(40_000, Math.max(4_000, Number(args.maxChars) > 0 ? Number(args.maxChars) : 28_000));
      if (focus.length) {
        return ok(`[source ${id} | focused excerpts | total ${text.length} chars]\n${excerpts(text, focus, maxChars)}`);
      }
      const offset = Math.max(0, Number(args.offset) > 0 ? Math.floor(Number(args.offset)) : 0);
      const slice = text.slice(offset, offset + maxChars);
      const nextOffset = offset + slice.length < text.length ? offset + slice.length : null;
      const qaMatch = offset === 0 ? /\b(?:question[-\s]and[-\s]answer|questions?\s+and\s+answers?|q\s*&\s*a\s*(?:session|portion))\b/i.exec(text) : null;
      return ok(`[source ${id} | offset ${offset}-${offset + slice.length} of ${text.length} chars${nextOffset !== null ? ` | nextOffset ${nextOffset}` : " | end"}${qaMatch ? ` | qaOffset ${qaMatch.index}` : ""}]\n${slice}`);
    })] : []),
    ...(isEvolution ? [handTool<FilingState>({
      name: "confirm_no_revision",
      description: "After inspecting the existing published Artifact and reading the newly arrived source(s), confirm that the new material adds no material change, detail, or refinement needing an Artifact edit. Records the checked sources into the topic ledger while preserving the current published Artifact version.",
      input_schema: {
        type: "object",
        properties: {
          reason: { type: "string", description: "Grounded explanation of why the newly read source(s) require no revision to the existing Artifact." },
          checkedSources: { type: "array", items: { type: "string" }, description: "Source ids / accessions verified during this check." },
        },
        required: ["reason", "checkedSources"],
      },
    }, async (args, state) => {
      const reason = typeof args.reason === "string" ? args.reason.trim() : "";
      const checkedSources = Array.isArray(args.checkedSources) ? args.checkedSources.map(v => String(v).trim()).filter(Boolean) : [];
      const readIds = new Set(state.periodic?.incomingReadIds);
      const allowedIds = new Set((spec.quarterBundle?.meta.sources ?? []).flatMap(source =>
        readTopicSource(source, incomingAccessions) && readTopicSource(source, readIds)
          ? [source.sourceId, source.accessionNumber].filter(id => id !== undefined) : []));
      if (checkedSources.some(id => !allowedIds.has(id))) return { observation: "List only incoming sources read in this run.", error: true };
      if (spec.incomingSources?.length) {
        if (spec.incomingSources.some(s => !checkedSources.includes(s.sourceId))) {
          return { observation: "Read and check the incoming topic source(s) that started this run before settling it.", error: true };
        }
      } else if (spec.quarterBundle?.meta.sources.some(source => source.accessionNumber === accession) && !checkedSources.includes(accession)
          && !spec.quarterBundle.meta.sources.some(source => source.accessionNumber === accession && source.sourceId && checkedSources.includes(source.sourceId))) {
        return { observation: "Read and check the filing that started this run before settling it.", error: true };
      }
      if (reason.length < 15) return { observation: "Provide a concise, grounded reason (at least 15 characters).", error: true };
      if (!checkedSources.length) return { observation: "List at least one source id in checkedSources.", error: true };
      const now = new Date().toISOString();
      const keptVersion = spec.priorVersion ?? base!.document.version;
      if (spec.quarterBundle) {
        const updatedMeta = {
          ...spec.quarterBundle.meta,
          version: keptVersion,
          artifactSubject: spec.priorArtifactSubject ?? subject,
          updatedAt: now,
          sources: checkedTopicSources(state, keptVersion, now, new Set(checkedSources)),
        };
        if (!spec.shadow) {
          try {
            await db.batch([
              ...(state.composer.publicationBases ?? []).map(head => artifactHeadGuard(db, head)),
              ...topicRecordStatements(db, ticker, updatedMeta, now),
            ]);
          } catch (error) {
            if (!isArtifactPublicationConflict(error)) throw error;
            state.composer.publicationConflict = true;
            return { observation: "The published report changed during this run. Start a new revision from the current report.", error: true };
          }
        }
      }
      if (!spec.shadow) {
        await recordCheck(env, "filing-report", ticker, subject, keptVersion, "no-revision", 0, {
          reason,
          checkedSources,
          incomingSourceIds: spec.quarterBundle?.incomingSourceIds ?? [accession],
          runId: spec.sessionId,
        });
        await updateFiling(db, ticker, accession, { status: "published", reason: `no_revision_needed: ${reason.slice(0, 800)}`, publishedAt: now }, now);
        await repository.upsertAnalysisJob(job(spec, "complete", now));
        await summarise(state, "published");
      }
      state.noRevision = { reason, checkedSources, at: now };
      await continueWaitingTopicRuns();
      return ok(`Confirmed existing Artifact v${keptVersion} needs no revision; recorded checked sources into topic ledger.`);
    })] : []),
  ];
  if(flow?.releasePeriod) own.push(handTool<FilingState>({name:"record_earnings_questions",description:"Save source-grounded questions from this earnings release for the same-period statutory report. Supply question, disclosure to check, and original source id.",input_schema:{type:"object",properties:{questions:{type:"array",items:{type:"object",properties:{question:{type:"string"},disclosure:{type:"string"},source:{type:"string"}},required:["question","disclosure","source"]}}},required:["questions"]}},async(args,state)=>{
    const questions=z.array(followupSchema).min(1).parse(args.questions);
    const ready=await reviewReleaseQuestions(env,filing,snapshot,questions,spec.sessionId,!!spec.shadow);
    state.copy={questions:ready?.questions??[]};
    return ok(`Recorded ${state.copy.questions.length} reviewed follow-up questions.`);
  }));
  const setup: ComposerSetup<FilingState> = {
    publicationMode: spec.shadow ? "shadow" : undefined,
    ...(operator?{operatorValidation:true}:{}),
    onShadow: async (state, published) => {
      if(operator)return operator.onShadow(state,published);
      const checklist=checklistStatement(state,published,new Date().toISOString());
      if(checklist)await checklist.run();
      await saveFilingImpact(env, { spec, version: published.version, hash: published.hash, work: { material: snapshot.ref, periodic: state.periodic, web: state.web, read: state.read ?? [] } });
      await env.SEC_FILINGS.put(`research-shadow/${spec.sessionId}/validated.json`, JSON.stringify({ spec, ...published, validatedAt: new Date().toISOString(), researchUses: state.researchUses ?? [], work: { material: snapshot.ref, periodic: state.periodic, web: state.web, read: state.read ?? [] } }));
    },
    env, chart: null, ledger: { ticker, runId: spec.sessionId }, budgetTurns: profile.turns, settlement: "agent",
    research: ["read_filing_markdown", "read_filing_attachment", "find_filing_tables", "read_filing_table", "grep", "filing_history", "query_facts", "fact_history", "read_transcript", ...(externalSources.length ? ["read_topic_source"] : [])],
    previewQuery: `report=${encodeURIComponent(subject)}`,
    find: terms => find(terms),
    resolve: periodic.resolve, figure: periodic.figure, ...(profile.id === "periodic" && !isEvolution ? { required: () => PERIODIC_BLOCKS, completeInitialSubmission: !operator } : profile.id === "periodic" ? { required: () => PERIODIC_BLOCKS } : {}), precheck: state => (flow?.releasePeriod && !state.copy ? "Record the outstanding statutory-filing questions first." : periodic.precheck(state)),
    hardPrecheck: state => publicContext.precheck(state) ?? periodic.impactPrecheck(state) ?? (state.periodic?.investmentChains?.length ? null : "Record a supported investment impact chain before publishing."),
    auditCoversBlocks: !operator,
    audit: state => filingSemanticAudit({ env, snapshot, runId: spec.sessionId, required: profile.id === "periodic" ? PERIODIC_BLOCKS : ["summary"], publicResearch: spec.publicResearch, expectations: spec.expectations }, state),
    ...(!operator ? {
      studio: studioConfigForSector<FilingState>("filing-report", {
        contentDigest: async (state: FilingState) => {
          const docDigest = await documentContentDigest(state.composer);
          const p = state.periodic;
          return sha256(JSON.stringify({
            docDigest,
            computed: p?.computed ?? null,
            impactComputations: p?.impactComputations ?? null,
            investmentChains: p?.investmentChains ?? null,
            reportCard: p?.reportCard ?? null,
            chartRefs: p?.chartRefs ?? null,
            evidence: p?.evidence ?? null,
            questions: state.copy?.questions ?? null,
          }));
        },
      }),
    } : {}),
    read: async (id, state) => {
      const publicSource = publicContext.read(id);
      if (publicSource) return publicSource;
      // A fact or paragraph named by a report opened for revision is read again the first time it is needed.
      const held = periodic?.read(id, state) ?? (periodic && await periodic.resolve(id, state).catch(() => false) ? periodic.read(id, state) : null);
      if (held) return held;
      if (state.web[id] !== undefined) return { title: state.composer.sources[id]?.title ?? id, text: state.web[id]! };
      return null;
    },
    onPublish: async (state, published) => {
      if (!spec.shadow && await isPilotMaterial(env, ticker, accession)) throw new Error("Material reserved for explicit shadow review; normal publication blocked");
      if (!spec.shadow) await saveFilingImpact(env, { spec, version: published.version, hash: published.hash, work: { material: snapshot.ref, periodic: state.periodic, web: state.web, read: state.read ?? [] } });
      const now = new Date().toISOString();
      const headline = state.composer.blocks.find(b => b.id === "summary")?.title || state.composer.artifact.title;
      const filingModel = spec.shadow ? spec.shadowModel ?? modelFor(env, "filing") : modelFor(env, "filing");
      const summarySource = resolveModelTarget(env, filingModel, { providerId: spec.shadow ? undefined : effectiveProviderFor(env, "filing") }).thinkingProtocol === "openrouter" ? "openrouter" : "deepseek";
      const summary = filingSummary(filing, { headline, text: published.text, overallSignal: state.periodic?.reportCard?.overallSignal ?? null, highlights: state.periodic?.reportCard?.highlights ?? [], source: summarySource, ...(state.category ? { category: state.category } : {}) }, now);
      // A periodic report is also the company memory's source: the memory job is published with the report.
      const memory = profile.id === "periodic" ? await filingMemoryStatements(env, { filing, summary, sessionId: spec.sessionId, readSectionIds: state.read ?? [], material: snapshot }) : [];
      const dependencies = await companyResearchDependencyStatements(env, { ticker, resultId: `filing-report:${ticker}:${subject}:v${published.version}`, dependencies: (state.researchUses ?? []).filter(use => use.decision === "adopted"), mappingVersions: spec.publicResearch?.mappingVersions ?? [] });
      const checklist=checklistStatement(state,published,now);
      const bundleStmts = spec.quarterBundle
        ? topicRecordStatements(db, ticker, {
            ...spec.quarterBundle.meta,
            version: published.version,
            artifactSubject: subject,
            canonicalAccession: accession,
            updatedAt: now,
            headline,
            overallSignal: state.periodic?.reportCard?.overallSignal ?? null,
            highlights: state.periodic?.reportCard?.highlights ?? [],
            reportText: published.text,
            sources: checkedTopicSources(state, published.version, now),
          }, now)
        : [];
      return [...(checklist?[checklist]:[]), ...bundleStmts, ...repository.summaryStatements({ ticker, accessionNumber: accession, form: filing.form }, summary, memory) as unknown as D1PreparedStatement[], ...dependencies];
    },
    afterPublish: async (state) => {
      const now = new Date().toISOString();
      const spent = await db.prepare("SELECT SUM(input_tokens - COALESCE(cached_tokens, 0) + output_tokens) n FROM ai_usage WHERE run_id = ?").bind(spec.sessionId).first<{ n: number | null }>();
      await updateFiling(db, ticker, accession, { status: "published", reason: null, tokens: spent?.n ?? 0, publishedAt: now }, now);
      await repository.upsertAnalysisJob(job(spec, "complete", now));
      await saveWorkState(env, "filing-report", ticker, subject, { material: snapshot.ref, ...(state.periodic ? { periodic: state.periodic } : {}), web: state.web, read: state.read ?? [] } satisfies FilingWork)
        .catch(error => console.error(JSON.stringify({ event: "filing-work-state", ticker, accession, error: error instanceof Error ? error.message : String(error) })));
      await summarise(state, "published");
      await continueWaitingTopicRuns();
    },
  };
  const harness=operator?composerHarness(setup):null;
  const compose = (harness?.tools??composerTools(setup)).map(tool=>tool.name==="finish" ? {...tool, execute:async(args,ctx)=>{await periodic.restore(ctx.state);return tool.execute(args,ctx);}} satisfies typeof tool : tool);
  const list = [...periodic.tools, ...publicContext.tools, ...own, ...(flow?[]:web), ...compose];
  return {
    ...(harness?{operatorStages:harness.stages,operatorContentInput:harness.contentInput}:{}),
    id: `filing.${spec.profile}.material.v1`,
    budget: { turns: profile.turns, wallMs: profile.wallMs },
    resultChars: 90_000,
    callsPerTurn: Infinity,
    concurrent: ["financial_movers", "diff_prior_filing", "read_filing_markdown", "read_filing_attachment", "find_filing_tables", "read_filing_table", "grep", "filing_history", "query_facts", "fact_history", "read_transcript", ...(externalSources.length ? ["read_topic_source"] : []), "read_evidence", "list_leads", "read_block", "outline", "view_issue"],
    system: () => (flow ? [operator ? "You own the entire report: investigate the filing, write the HTML, build its figures, and repair the rendered layout yourself. For material trends with comparable sourced periods, call chart_facts and insert its figure beside the analytical paragraph. Use the comparison table for precise amounts and the chart for the trend." : "You own the research accuracy and thesis of the report: investigate the filing deeply, compute verified metrics, build quantitative charts via chart_facts, publish your verified narrative and section structure via set_research_brief, partner with talk_to_designer to author bespoke HTML layouts and custom diagrams, verify rendering with talk_to_visual_qa, and finalize with finish.", flow.releasePeriod?"Use record_earnings_questions before finish.":"",flow.handoff?"Close each inherited question and write its evidence-backed finding or remaining gap in versus-prior.":""].join("\n")+"\n" : "") + (spec.expectations ? EXPECTATIONS_GUIDE + "\n" : "") + (profile.id === "periodic" ? `${PERIODIC_SYSTEM(ticker)}\n\n${composerGuide("agent", !operator)}\n${PERIODIC_EVIDENCE}\n${PUBLIC_RESEARCH_GUIDE}` : `${FILING_SYSTEM(ticker)}\n${profile.prompt}\n\n${composerGuide("agent", !operator)}\n${PERIODIC_EVIDENCE}\n${PUBLIC_RESEARCH_GUIDE}`),
    open: () => {
      if (resumed) {
        if (spec.shadow && spec.shadowContextExtension&&!spec.operatorCompletion) {
          resumed.publicResearchRead = false;
          delete resumed.composer.researchContext;
        }
        return resumed;
      }
      const state: FilingState = { composer: openState(spec), candidates: [], hits: [], used: { searches: 0, webReads: 0 }, web: {} };
      if (flow?.handoff || spec.quarterBundle?.companionMaterials.length || isEvolution) {
        const periodicState = state.periodic = openPeriodic();
        const pinnedMats = [
          ...(flow?.handoff ? [flow.handoff.material] : []),
          ...(spec.quarterBundle?.companionMaterials ?? []),
        ];
        periodicState.materials = [...new Map(pinnedMats.map(m => [`${m.accession}:${m.version}`, m])).values()];
        if (flow?.handoff) {
          periodicState.leads = flow.handoff.questions.map((q, i) => ({ id: "release-" + (i + 1), source: "earnings-release", question: q.question, why: q.disclosure, priority: "high", refs: [q.source] }));
        }
      }
      if (base) {
        // The published report is the document the session opens on: its blocks stand as they were reviewed, and only
        // what the session changes is reviewed again.
        const c = state.composer;
        c.artifact.subject = subject;
        c.blocks = base.document.blocks.map(b => ({ ...b }));
        c.charts = Object.fromEntries(base.document.charts.map(chart => [chart.id, chart]));
        c.sources = Object.fromEntries(base.document.sources.map(({ id, ...source }) => [id, source]));
        c.passed = Object.fromEntries(c.blocks.map(b => [b.id, sentencesOf(blockText(b.html)).map(s => s.key)]));
        if (base.work) {
          state.web = { ...(base.work.web ?? {}) };
          state.read = base.work.read ?? [];
          if (base.work.periodic) {
            const inherited = state.periodic?.leads ?? [];
            const mergedMats = [...new Map([...base.work.periodic.materials, ...(state.periodic?.materials ?? []), snapshot.ref].map(m => [m.accession + ":" + m.version, m])).values()];
            state.periodic = {
              ...base.work.periodic,
              ...(isEvolution ? { incomingRead: false, incomingReadIds: [], markdownRead: false, reportCardReviewed: false } : {}),
              materials: mergedMats,
              leads: [...base.work.periodic.leads.filter(lead => lead.source !== "earnings-release"), ...inherited],
            };
          }
        }
      }
      for (const ext of externalSources) {
        if (typeof ext.text !== "string") continue;
        state.web[ext.sourceId] = ext.text.slice(0, 120_000);
        registerSource(state.composer, ext.sourceId, {
          title: ext.title ?? ext.form,
          url: ext.url && /^https:\/\//.test(ext.url) ? ext.url : null,
          kind: "web",
        });
      }
      return state;
    },
    tools: () => list,
    policy: { allow: list.map(t => t.name), post: handPolicy([...periodic.tools, ...own]).post },
    onTurn: (s, turn) => { s.composer.turns = turn; },
    settled: s => s.composer.phase === "published" || !!s.composer.publicationConflict || Boolean(s.noRevision),
    settle: s => s.composer.phase === "published" || !!s.composer.publicationConflict || Boolean(s.noRevision),
    nudge: spec.mode === "resume" ? "Complete only the saved report's targeted repairs, then call finish early. Reuse saved evidence and read an original passage only to resolve a specific gap; independent reviews share the same provider allowance." : isEvolution ? "Inspect the existing published Artifact with outline/read_block, thoroughly read the newly arrived source(s) (Prepared Remarks and Q&A), and either batch surgical updates across affected blocks and call finish OR call confirm_no_revision if no material revision is needed." : profile.id === "periodic" ? (!operator ? "Continue the same research: finish the sources, facts, computations and context, then publish your brief with set_research_brief, collaborate with talk_to_designer(mode=\"draft\") and talk_to_visual_qa(), and call finish. If the report exists, update affected blocks or ask talk_to_designer(mode=\"revise\" / \"polish_layout_only\") before calling finish again." : "Continue the same research: finish the sources, facts, computations and context, then submit the complete report in one write_blocks call and call finish. If the report exists, batch every needed focused correction together before calling finish again.") : "Continue reading and writing blocks, then call finish.",
    budgetLine: (s, left) => `${defaultBudgetLine(left)}${spec.mode === "resume" && s.composer.phase !== "published" ? " Independent reviews, retries and compaction also consume the shared provider-request limit; turns left are not provider requests left." : ""}${periodic && s.composer.phase !== "published" ? periodic.standing(s) : ""}${s.composer.phase === "published" ? "" : !s.composer.blocks.length && s.composer.turns >= (isEvolution ? 20 : 35) ? profile.id === "periodic" ? (!operator ? " Call set_research_brief and talk_to_designer(mode=\"draft\") now to build the report, inspect with talk_to_visual_qa(), and call finish." : " Submit the complete report in one write_blocks call now, then call finish; leave turns for focused corrections.") : " Write the blocks now with write_blocks: the review at finish and its fixes need the turns that are left." : s.composer.blocks.length && s.composer.turns >= (spec.mode === "resume" ? Math.floor(profile.turns / 2) : isEvolution ? 35 : 60) ? " Batch every remaining targeted fix across blocks together before calling finish again so independent audit rounds do not exhaust the budget." : ""}`,
    afterRun: async (s) => {
      if (spec.shadow) {
        if (s.composer.phase !== "published" && !s.noRevision) await env.SEC_FILINGS.put(`research-shadow/${spec.sessionId}/failed.json`, JSON.stringify({ status: "failed", reason: "Session ended without a validated shadow", at: new Date().toISOString() }));
        return;
      }
      if (s.noRevision) {
        if (!s.composer.published) { /* already recorded in confirm_no_revision */ }
        return;
      }
      if (s.composer.phase === "published") { await summarise(s, "published"); return; }
      const now = new Date().toISOString();
      const reason = s.composer.publicationConflict ? "the published report changed during this run; start a new revision" : "the session ended without a report";
      await updateFiling(db, ticker, accession, { status: "failed", reason }, now);
      await repository.upsertAnalysisJob(job(spec, "failed", now, reason));
      await summarise(s, "failed");
    },
  };
}

/** Rebuilds the session from its spec, on start and after an eviction. */
export async function filingLoader(spec: FilingSpec, env: AnalysisEnv): Promise<PiLoaded> {
  if(spec.operatorCompletion)throw new Error("External operator plans execute through the deterministic task, never a Pi author session");
  env = await shadowResumeEnvironment(env, spec);
  if (!spec.shadow && await isPilotMaterial(env, spec.ticker, spec.filing.accessionNumber)) throw new Error("Material reserved for explicit shadow review; normal analysis blocked");
  const baseProfile = profileById(spec.profile);
  const profile = spec.shadow && spec.mode === "resume" ? { ...baseProfile, turns: SHADOW_RESUME_CALLS } : baseProfile;
  const store = env as unknown as Parameters<typeof readArtifactVersion>[0];
  const targetSubject = artifactSubjectOf(spec);
  const loadSubject = spec.priorArtifactSubject ?? targetSubject;
  const shouldLoadBase = spec.mode === "evolve" || (spec.mode === "revise" && profile.id === "periodic");
  const targetId = artifactId("filing-report", spec.ticker, targetSubject);
  const priorId = artifactId("filing-report", spec.ticker, loadSubject);
  const targetHead = spec.targetVersion === undefined
    ? await readArtifactHead(env.DB!, targetId)
    : { id: targetId, version: spec.targetVersion };
  const publicationBases: ArtifactHead[] = [targetHead];
  const priorVersion = spec.mode === "evolve" ? spec.priorVersion ?? targetHead.version : targetHead.version;
  if (shouldLoadBase && (priorId !== targetId || priorVersion !== targetHead.version)) {
    publicationBases.push({ id: priorId, version: priorVersion });
  }
  const document = shouldLoadBase && priorVersion !== null ? (await readArtifactVersion(store, priorId, priorVersion))?.document ?? null : null;
  if (spec.mode === "evolve" && priorVersion !== null && !document) throw new Error("The report edition selected for evolution could not be loaded");
  const snapshot = await readMaterialSnapshot(env, spec.material);
  const resumed = spec.mode === "resume" ? await readFilingCheckpoint(env, spec.checkpoint, snapshot.ref, spec.checkpointHash) : null;
  const work = document ? await readWorkState<FilingWork>(store, "filing-report", spec.ticker, loadSubject) : null;
  const base = document
    ? (spec.mode === "evolve" ? { document, work } : work?.material?.version === spec.material.version ? { document, work } : null)
    : null;
  const priorRefs = [...new Map([
    ...(spec.copyFlow?.handoff ? [spec.copyFlow.handoff.material] : []),
    ...(spec.quarterBundle?.companionMaterials ?? []),
    ...(spec.incomingSources?.flatMap(s => (s.material ? [s.material] : [])) ?? []),
    ...(resumed?.periodic?.materials ?? []),
    ...(base?.work?.periodic?.materials ?? []),
  ].map(ref => [`${ref.accession}:${ref.version}`, ref])).values()];
  const priorSnapshots = await Promise.all(priorRefs.filter(ref => ref.accession !== snapshot.ref.accession || ref.version !== snapshot.ref.version).map(ref => readMaterialSnapshot(env, ref)));
  const useBash = (spec.runtimeMode ?? env.AGENT_RUNTIME_MODE) === "bash" && Boolean(env.SANDBOX);
  if (useBash) {
    const loadMarkdown = async (snap: MaterialSnapshot): Promise<string | undefined> => {
      if (!snap.markdown?.key || !snap.blocks.some(b => b.storage !== "inline")) return undefined;
      const obj = await env.SEC_FILINGS.get(snap.markdown.key).catch(() => null);
      return obj ? await obj.text() : undefined;
    };
    const [snapshotMarkdown, ...priorMarkdownList] = await Promise.all([
      loadMarkdown(snapshot),
      ...priorSnapshots.map(loadMarkdown),
    ]);
    const priorMarkdowns = Object.fromEntries(
      priorSnapshots.flatMap((s, idx) => (priorMarkdownList[idx] ? [[s.ref.accession, priorMarkdownList[idx]!]] : [])),
    );
    const sandboxName = `filing:${spec.sessionId}`;
    const stub = env.SANDBOX!.get(env.SANDBOX!.idFromName(sandboxName)) as unknown as SandboxRpcStub;
    await stub.configureWebProxy(sandboxName, {
      operationId: spec.sessionId,
      ticker: spec.ticker,
      mode: "company",
      maxSearches: 8,
      maxWebReads: 12,
    });
    const exec = createDoSandboxExecutor(stub);
    const shadowReserve = spec.shadow
      ? async () => {
          if (env.MODEL_REQUEST_GATE) {
            try {
              await env.MODEL_REQUEST_GATE();
              return true;
            } catch {
              return false;
            }
          }
          const reserved = await env.DB!.prepare(
            `UPDATE sec_cache SET payload=json_set(payload,'$.callsReserved',COALESCE(json_extract(payload,'$.callsReserved'),0)+1)
             WHERE cache_key=? AND COALESCE(json_extract(payload,'$.callsReserved'),0)<COALESCE(json_extract(payload,'$.maxCalls'),140)
             RETURNING cache_key`,
          )
            .bind(`research-shadow:${spec.sessionId}`)
            .first();
          return Boolean(reserved);
        }
      : undefined;
    return createBashPiLoaded({
      env,
      spec,
      profile,
      snapshot,
      snapshotMarkdown,
      publicationBases,
      priorSnapshots,
      priorMarkdowns,
      baseDocument: base?.document ?? null,
      getExecutor: () => exec,
      shadowReserve,
    });
  }
  return {
    recipe: filingRecipe(env, spec, profile, snapshot, base, resumed, priorSnapshots), input: spec, effort: spec.shadow ? spec.shadowEffort ?? reasoningFor(env, "filing") : reasoningFor(env, "filing"), model: spec.shadow ? spec.shadowModel ?? modelFor(env, "filing") : modelFor(env, "filing"), ...(spec.shadow ? {} : { providerId: effectiveProviderFor(env, "filing") }), ledger: { kind: "filing", ticker: spec.ticker, runId: spec.sessionId },
    ...(spec.shadow ? { strictBudget: true as const, reserve: async () => {
      if (env.MODEL_REQUEST_GATE) {
        try { await env.MODEL_REQUEST_GATE(); return true; } catch { return false; }
      }
      const reserved = await env.DB!.prepare(`UPDATE sec_cache SET payload=json_set(payload,'$.callsReserved',COALESCE(json_extract(payload,'$.callsReserved'),0)+1)
        WHERE cache_key=? AND COALESCE(json_extract(payload,'$.callsReserved'),0)<COALESCE(json_extract(payload,'$.maxCalls'),140)
        RETURNING cache_key`).bind(`research-shadow:${spec.sessionId}`).first();
      return !!reserved;
    } } : {}),
    hydrate: (state: FilingState) => { state.composer ??= openState(spec); state.composer.publicationBases ??= publicationBases; state.web ??= {}; },
    record: entry => { void recordRunTurn(env.DB!, spec.sessionId, entry); },
    onSessionTrace: async (sessionTrace, state: FilingState) => {
      if (spec.shadow || !env.DB) return;
      const subject = artifactSubjectOf(spec);
      const publishedVersion = state.composer.published?.version ?? null;
      const isNoRevision = Boolean(state.noRevision);
      const status = state.composer.phase === "published" ? "published" : isNoRevision ? "no-revision" : "failed";
      const mode = isNoRevision ? "no-revision" : spec.mode === "evolve" ? "evolve" : spec.mode === "resume" ? "resume" : spec.mode === "revise" ? "revise" : "rewrite";
      const articleVersion = publishedVersion !== null
        ? String(publishedVersion)
        : (isNoRevision && spec.priorVersion != null ? `${spec.priorVersion}:check` : null);
      const usageRows = (await env.DB.prepare(
        `SELECT at, stage, provider, model, reasoning, input_tokens, cached_tokens, output_tokens, reasoning_tokens, duration_ms, outcome, search_calls
         FROM ai_usage WHERE run_id = ? ORDER BY at, id`,
      ).bind(spec.sessionId).all<AiUsageTraceRow>().catch(() => ({ results: [] as AiUsageTraceRow[] }))).results;
      const rawAuxCalls = auxCallsFromUsageRows(usageRows, {
        excludeStages: [/^filing-t\d+$/],
        excludeModels: ["search-fetch-api"],
      });
      const { auxCalls, auxPromptContexts } = enrichFilingAuxCalls(rawAuxCalls, "captured");
      const sessionPromptContext: TracePromptContext | undefined = sessionTrace.promptContext
        ? {
            ...sessionTrace.promptContext,
            label: `财报分析主会话 (${spec.profile} · ${mode})`,
            limits: {
              ...sessionTrace.promptContext.limits,
              settlement: "agent",
              extraRules: filingExtraRules(spec.profile, mode, Boolean(!spec.operatorCompletion && spec.mode !== "resume" && spec.copyFlow)),
            },
          }
        : undefined;
      const promptContexts = [
        ...(sessionPromptContext ? [sessionPromptContext] : []),
        ...auxPromptContexts,
      ];
      const charsRead = (state.read ?? []).reduce((sum, id) => sum + (state.periodic?.texts[id]?.length ?? 0), 0);
      const degraded = state.composer.blocks
        .filter(b => b.state === "conservative" || b.state === "safe-layout")
        .map(b => b.id);
      const doc = buildArticleTrace({
        traceId: spec.sessionId,
        runId: spec.sessionId,
        articleKind: "filing-report",
        ticker: spec.ticker,
        articleKey: subject,
        articleVersion,
        subjectLabel: `${spec.filing.form} ${spec.filing.reportDate || spec.filing.filingDate}`,
        profile: spec.profile,
        mode,
        status,
        settledBy: state.composer.settledBy ?? (isNoRevision ? "agent" : null),
        model: sessionTrace.model,
        effort: sessionTrace.effort,
        startedAt: sessionTrace.startedAt,
        endedAt: sessionTrace.endedAt,
        reviewRounds: state.composer.rounds?.content ?? 0,
        renderRounds: state.composer.rounds?.render ?? 0,
        sectionsRead: (state.read ?? []).length,
        charsRead,
        blocks: state.composer.blocks.length,
        degraded,
        promptFidelity: "captured",
        promptContexts,
        steps: sessionTrace.steps,
        auxCalls,
      });
      await saveArticleTrace(env, doc);
    },
  };
}

/** Same filing tools and composer, without opening an author model or its exhausted continuation gate. */
export async function filingOperatorHarness(env:AnalysisEnv,spec:FilingSpec,state:FilingState,onShadow:NonNullable<ComposerSetup<FilingState>["onShadow"]>){
  if(!spec.shadow||!spec.operatorCompletion)throw new Error("An admitted external shadow plan is required");
  const snapshot=await readMaterialSnapshot(env,spec.material),refs=[...new Map((state.periodic?.materials??[]).map(ref=>[`${ref.accession}:${ref.version}`,ref])).values()];
  const prior=await Promise.all(refs.filter(ref=>ref.accession!==snapshot.ref.accession||ref.version!==snapshot.ref.version).map(ref=>readMaterialSnapshot(env,ref)));
  const recipe=filingRecipe(withPreparedMaterialReadCache(env,[snapshot,...prior]),spec,profileById(spec.profile),snapshot,null,state,prior,{onShadow});
  return {recipe,stages:recipe.operatorStages!,contentInput:recipe.operatorContentInput!,state:recipe.open(spec)};
}
