import { earningsReleasePeriod, latestEarningsHandoff } from "./earnings-handoff.ts";
import { buildEventTopicBundle, buildQuarterBundle, QUARTER_ALIAS_PREFIX, readReportTopics, sameQuarterEnd, type QuarterBundleSpec, type TopicSourceInput } from "./quarter-bundle.ts";
import { readyTranscripts } from "./transcripts/library.ts";
import { extractMaterialExcerpt, routeIncomingSource, type TopicRouteDecision } from "./topic-router.ts";
import type { FilingReportBundleMeta, ReportTopicKind } from "./filings-contract.ts";
import { disclosureCutoff, freezeFilingExpectations, type FilingExpectations } from "./expectations.ts";
import { isPilotMaterial, materialSnapshotKey } from "../../../foundation/filing-material/store.ts";
import { artifactId, readArtifactHead } from "../../../foundation/publishing/artifact/store.ts";
import { sha256 } from "../../../lib/sha256.ts";
import { freezeCompanyResearch } from "../../market/shared/index.ts";
import { requireDb, scheduledAnalysisAllowed } from "../../../core.ts";
import { filingSessions } from "../../../ai/durable-runs/binding.ts";
import { getFilingMaterial, readMaterialSnapshot, requestFilingMaterial } from "../../../foundation/filing-material/index.ts";
import { filingMaterialMeta } from "../../../foundation/filing-material/read.ts";
import type { MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";
import { createAnalysisOperations, type AnalysisEnv } from "../../../operations.ts";
import { D1SecRepository } from "./sec/d1.ts";
import type { SecFiling } from "./sec/sec.ts";
import { jobAnalysisVersionFor, selectLatestWorkflowFilings, type AnalysisOperations } from "../../../lib/workflow-core.ts";
import { profileById, profileFor, type FilingProfile } from "./profiles.ts";
import type { FilingMode, FilingOperatorContext, FilingSpec } from "./filing-spec.ts";
import { dueFilings, registerFilings, updateFiling, type FilingRow } from "./store.ts";
import { prepareOperatorSupplements, type OperatorSourceRecord, type OperatorSupplementInput } from "../../../ai/computer/index.ts";
import type { PiResumeResult } from "../../../ai/pi/runtime.ts";

export function filingOpening(
  filing: SecFiling,
  _material: MaterialSnapshot,
  mode: NonNullable<FilingMode["mode"]>,
  expectations?: FilingExpectations,
  flow?: FilingSpec["copyFlow"],
  quarterBundle?: QuarterBundleSpec | null,
  operatorContext?: FilingOperatorContext,
): string {
  const hasOp = Boolean(
    operatorContext?.guidance?.trim()
    || operatorContext?.fetchUrls?.length
    || operatorContext?.webSearchQueries?.length
    || operatorContext?.supplements?.length,
  );
  return JSON.stringify({
    filing: {
      ticker: filing.ticker,
      companyName: filing.companyName,
      form: filing.form,
      filingDate: filing.filingDate,
      reportDate: filing.reportDate,
      accession: filing.accessionNumber,
      items: filing.items,
    },
    mode,
    runtime: "pi",
    ...(quarterBundle ? {
      topic: {
        topicId: quarterBundle.meta.topicId,
        topicKind: quarterBundle.meta.topicKind,
        artifactSubject: quarterBundle.meta.artifactSubject,
        periodEnd: quarterBundle.meta.periodEnd,
        companionFilings: quarterBundle.companionMaterials.map(m => ({
          accession: m.accession,
          dir: `/workspace/in/prior/${m.accession}/`,
        })),
        sources: quarterBundle.meta.sources.map(s => ({
          sourceId: s.sourceId ?? s.accessionNumber,
          form: s.form,
          filingDate: s.filingDate,
          disclosureKind: s.disclosureKind,
        })),
      },
    } : {}),
    ...(flow ? { releasePeriod: flow.releasePeriod } : {}),
    ...(expectations ? { expectations } : {}),
    ...(hasOp ? {
      operatorDirectives: {
        ...(operatorContext?.guidance?.trim() ? { guidance: operatorContext.guidance.trim() } : {}),
        ...(operatorContext?.fetchUrls?.length ? { fetchUrls: operatorContext.fetchUrls } : {}),
        ...(operatorContext?.webSearchQueries?.length ? { webSearchQueries: operatorContext.webSearchQueries } : {}),
        ...(operatorContext?.supplements?.length
          ? {
              supplements: operatorContext.supplements.map(s => ({
                ref: s.ref,
                title: s.title,
                url: s.url ?? null,
                path: s.path,
              })),
            }
          : {}),
      },
    } : {}),
    workspace: {
      contract: "/workspace/CONTRACT.md",
      inDir: "/workspace/in/filing/",
      manifest: "/workspace/in/filing/manifest.json",
      facts: "/workspace/in/filing/facts.jsonl",
      sources: "/workspace/in/filing/sources.json",
      outDir: "/workspace/out/",
    },
    first: "Read /workspace/CONTRACT.md and /workspace/in/filing/manifest.json using native read/ls/grep tools (in parallel), write and execute /workspace/out/calc.js via exec (importing parseCsv/round/pctChange from codemode:utils), author HTML blocks with data-origin=\"source|computed\", validate and inspect rendered screenshots via codemode:spontra (verify() and preview()), then end your turn concisely to submit.",
  });
}

export type StartOptions = {
  requestedBy: "scheduled" | "manual";
  accession?: string;
  runId?: string;
  operatorContext?: FilingOperatorContext;
} & FilingMode;
type SessionStarter = {
  start: (id: string, kind: string, spec: unknown, opening: string, operationId: string) => Promise<void>;
  resume?: (id: string, operationId: string, opts: import("../../../ai/pi/runtime.ts").PiResumeRequest) => Promise<PiResumeResult>;
};

/**
 * Hands every report-worthy filing whose text is ready to a Pi session of its own. Nothing waits on the session: it reads
 * the filing, publishes the report through its last tool, and records how it ended. A filing that fails stays failed
 * until the admin runs it again.
 */
export async function startFilingRuns(env: AnalysisEnv, ticker: string, options: StartOptions, deps: { operations?: Pick<AnalysisOperations, "discover" | "publishFeed" | "loadFiling">; sessions?: SessionStarter } = {}): Promise<{ started: string[]; waiting: string[] }> {
  const db = requireDb(env);
  const now = new Date();
  const at = now.toISOString();
  const runId = options.runId ?? `filings-${ticker}-${now.getTime()}`;
  const manual = options.requestedBy === "manual" ? options.accession ?? null : null;
  const operations = deps.operations ?? createAnalysisOperations(env, fetch, runId);
  const repository = new D1SecRepository(db);
  const requestKey = (accession: string) => `filing-material:analysis-request:v1:${ticker}:${accession}`;
  let filings: SecFiling[];
  if (manual) {
    const filing = await operations.loadFiling!(ticker, manual);
    if (!filing) throw new Error("Requested filing is no longer available");
    filings = [filing];
    await repository.setCache(requestKey(manual), { filing, options }, at);
  } else {
    const found = await operations.discover(ticker);
    await operations.publishFeed(found.feed);
    filings = found.filings;
  }
  // The company's latest report and current reports that have none yet.
  const analysed = new Set((await db.prepare("SELECT accession_number a FROM sec_filing_summaries WHERE ticker = ?").bind(ticker).all<{ a: string }>()).results.map(r => r.a));
  const wanted = manual ? filings : selectLatestWorkflowFilings(filings).filter(f => !analysed.has(f.accessionNumber));
  await registerFilings(db, wanted.flatMap(f => {
    const profile = profileFor(f.form);
    return profile ? [{ ticker, accession: f.accessionNumber, form: f.form, filedAt: f.filingDate, profile: profile.id }] : [];
  }), at);
  const due = await dueFilings(db, ticker, manual);
  const byAccession = new Map(filings.map(f => [f.accessionNumber, f]));
  const result = { started: [] as string[], waiting: [] as string[] };
  const sessions = deps.sessions ?? filingSessions(env);
  // Serialize evolution runs that target the same living topic so concurrent filings never fork versions.
  const activeTopics = new Set<string>();
  const runningRows = (await db.prepare("SELECT accession_number FROM filing_analyses WHERE ticker = ? AND status = 'running'")
    .bind(ticker).all<{ accession_number: string }>().catch(() => ({ results: [] as Array<{ accession_number: string }> }))).results;
  if (runningRows.length) {
    const topicsByKey = await readReportTopics(db, ticker).catch(() => new Map());
    for (const r of runningRows) {
      const hit = topicsByKey.get(r.accession_number);
      if (hit) activeTopics.add(hit.topicId);
      const aliasRow = await repository.getCache<{ topicId?: string }>(`${QUARTER_ALIAS_PREFIX}${ticker}:${r.accession_number}`).catch(() => null);
      if (aliasRow?.payload?.topicId) activeTopics.add(aliasRow.payload.topicId);
    }
  }
  const start = async (row: FilingRow, profile: FilingProfile, filing: SecFiling, material: MaterialSnapshot, request: StartOptions) => {
    const sessionId = request.requestedBy === "manual" && request.runId ? request.runId : `${runId}-${row.accession}`;
    const jobVersion = jobAnalysisVersionFor(row.form);
    const jobId = `${ticker}:${row.accession}:${jobVersion}:${sessionId}`;
    const [publicResearch, expectations, initialBundle] = await Promise.all([
      freezeCompanyResearch(env, ticker, disclosureCutoff(filing)),
      freezeFilingExpectations(env, filing, material),
      buildQuarterBundle(env, ticker, filing, material).catch(() => null),
    ]);
    let quarterBundle = initialBundle;
    if (!quarterBundle && request.mode !== "resume") {
      const excerpt = await extractMaterialExcerpt(env, material).catch(() => "");
      const decision = await routeIncomingSource(env, {
        ticker,
        companyName: filing.companyName,
        sourceId: filing.accessionNumber,
        form: filing.form,
        filingDate: filing.filingDate,
        reportDate: filing.reportDate,
        items: filing.items,
        excerpt,
      }, { runId: sessionId }).catch(() => null);
      if (decision?.action === "ignore") {
        await updateFiling(db, ticker, row.accession, {
          status: "published",
          reason: `router_ignored: ${decision.reason.slice(0, 700)}`,
          publishedAt: at,
        }, at);
        await db.prepare("DELETE FROM sec_cache WHERE cache_key = ?").bind(requestKey(row.accession)).run();
        return;
      }
      if (decision) {
        const secSource: TopicSourceInput = {
          sourceId: filing.accessionNumber,
          form: filing.form,
          filingDate: filing.filingDate,
          disclosureKind: decision.action === "attach_earnings" ? "earnings-release" : "non-earnings-event",
          edgarUrl: filing.indexUrl,
          material: material.ref,
        };
        quarterBundle = await buildEventTopicBundle(env, {
          ticker,
          topicId: decision.topicId,
          topicKind: decision.action === "attach_earnings" ? "earnings" : "event",
          periodEnd: decision.action === "attach_earnings" ? decision.periodEnd : filing.filingDate.slice(0, 10),
          ...(decision.action === "attach_earnings" ? { fiscalPeriod: decision.fiscalPeriod } : {}),
          ...(decision.action === "create_event" ? { title: decision.title } : {}),
          incomingSources: [secSource],
        }).catch(() => null);
      }
    }
    if (quarterBundle && activeTopics.has(quarterBundle.meta.topicId)) {
      await updateFiling(db, ticker, row.accession, { status: "waiting", reason: `waiting for active topic revision: ${quarterBundle.meta.topicId}`, runId }, at);
      result.waiting.push(row.accession);
      return;
    }
    if (quarterBundle) activeTopics.add(quarterBundle.meta.topicId);
    const targetSubject = quarterBundle?.meta.artifactSubject ?? row.accession;
    const targetHead = await readArtifactHead(db, artifactId("filing-report", ticker, targetSubject));
    const published = request.mode === "revise" && profile.id === "periodic" && targetHead.version !== null;
    const mode: FilingMode = request.mode === "resume"
      ? { mode: "resume", checkpoint: request.checkpoint }
      : quarterBundle?.priorArtifactSubject && request.mode !== "rewrite"
        ? { mode: "evolve" }
        : { mode: published ? "revise" : "rewrite" };
    const copyFlow = mode.mode === "resume" ? undefined : { releasePeriod: earningsReleasePeriod(filing, material), handoff: await latestEarningsHandoff(env, filing) };
    const spec: FilingSpec = {
      copyFlow,
      quarterBundle: quarterBundle ?? undefined,
      artifactSubject: targetSubject,
      targetVersion: targetHead.version,
      priorArtifactSubject: quarterBundle?.priorArtifactSubject ?? null,
      priorVersion: quarterBundle?.priorVersion ?? null,
      publicResearch,
      expectations,
      ticker,
      profile: profile.id,
      filing,
      sessionId,
      jobId,
      jobVersion,
      requestedBy: request.requestedBy,
      material: material.ref,
      runtimeMode: "pi",
      ...(request.operatorContext ? { operatorContext: request.operatorContext } : {}),
      ...mode,
    };
    await updateFiling(db, ticker, row.accession, { status: "running", reason: null, runId }, at);
    await new D1SecRepository(db).upsertAnalysisJob({ jobId, ticker, accessionNumber: row.accession, analysisVersion: jobVersion, status: "running", currentStage: "analysis", attempt: 1, requestedBy: request.requestedBy, workflowInstanceId: sessionId, updatedAt: at });
    await sessions!.start(sessionId, "filing", spec, filingOpening(filing, material, mode.mode ?? "rewrite", expectations, copyFlow, quarterBundle, request.operatorContext), `${sessionId}:report`);
    await db.prepare("DELETE FROM sec_cache WHERE cache_key = ?").bind(requestKey(row.accession)).run();
    result.started.push(row.accession);
  };
  for (const row of due) {
    if (await isPilotMaterial(env, ticker, row.accession)) {
      await updateFiling(db, ticker, row.accession, { status: "waiting", reason: "Material reserved for explicit shadow review", runId }, at);
      result.waiting.push(row.accession);
      continue;
    }
    const pending = (await repository.getCache<{ filing: SecFiling; options: StartOptions }>(requestKey(row.accession)))?.payload;
    const material = await getFilingMaterial(env, ticker, row.accession);
    let filing = byAccession.get(row.accession) ?? pending?.filing;
    if (!filing && material) {
      const meta = material.filing;
      filing = { ticker: meta.ticker, cik: meta.cik, cikNumber: Number(meta.cik), companyName: meta.companyName, form: meta.form,
        filingDate: meta.filedAt, acceptedAt: meta.acceptedAt, reportDate: meta.reportDate, accessionNumber: meta.accession, primaryDocument: meta.primaryDocument,
        documentUrl: meta.documentUrl, indexUrl: meta.indexUrl, description: meta.form, items: meta.items ?? "" };
    }
    if (!filing) { await updateFiling(db, ticker, row.accession, { status: "waiting", reason: "not in the company's filing list yet", runId }, at); result.waiting.push(row.accession); continue; }
    if (material?.status !== "ready") {
      if (!material) await requestFilingMaterial(env, filingMaterialMeta(filing));
      await updateFiling(db, ticker, row.accession, { status: "waiting", reason: material?.status === "blocked" ? material.issues.join("; ") : "waiting for complete filing material", runId }, at);
      result.waiting.push(row.accession); continue;
    }
    try { await start(row, profileById(row.profile), filing, await readMaterialSnapshot(env, material.ref), pending?.options ?? options); }
    catch (error) { await updateFiling(db, ticker, row.accession, { status: "failed", reason: error instanceof Error ? error.message : String(error), runId }, at); }
  }
  return result;
}

/** Builds a structured operator follow-up prompt when resuming a run with new guidance, URLs, search topics, or supplements. */
export function buildResumeFollowUpPrompt(input: {
  guidance?: string;
  fetchUrls?: readonly string[];
  webSearchQueries?: readonly string[];
  mountedSupplements?: ReadonlyArray<OperatorSourceRecord>;
}): string | undefined {
  const guidance = input.guidance?.trim() ?? "";
  const fetchUrls = (input.fetchUrls ?? []).map(u => u.trim()).filter(Boolean);
  const webSearchQueries = (input.webSearchQueries ?? []).map(q => q.trim()).filter(Boolean);
  const mountedSupplements = input.mountedSupplements ?? [];
  if (!guidance && !fetchUrls.length && !webSearchQueries.length && !mountedSupplements.length) {
    return undefined;
  }

  const sections: string[] = [
    "Operator Resume Instructions (existing files in `/workspace/out/` and prior context are preserved; revise only what these updates require unless a broader update is requested):",
  ];
  if (guidance) {
    sections.push(`## 1. New Guidance\n${guidance}`);
  }
  if (fetchUrls.length) {
    sections.push(
      `## Articles to Fetch via \`codemode:web.read(url)\`\nInside \`exec\`, call \`import { read } from "codemode:web";\` for each URL below (each fetched page is automatically saved to \`/workspace/in/operator/web_<id>.md\` and registered in \`sources.json\` for citation):\n${fetchUrls.map(u => `- ${u}`).join("\n")}`,
    );
  }
  if (webSearchQueries.length) {
    sections.push(
      `## Web Searches via \`codemode:web.search(query)\`\nInside \`exec\`, run \`import { search, read } from "codemode:web";\` for these topics, then read relevant hits so they become citable sources:\n${webSearchQueries.map(q => `- ${q}`).join("\n")}`,
    );
  }
  if (mountedSupplements.length) {
    sections.push(
      `## Operator-Provided Supplemental Information\nMounted inside \`/workspace/in/operator/\` and registered in \`/workspace/in/operator/sources.json\`. Read them with \`read\` and cite using \`<a data-source="op_...">\` or \`<data data-ref="op_..." data-origin="source">\`:\n${mountedSupplements.map(s => `- \`${s.ref}\` — ${s.title}${s.url ? ` (${s.url})` : ""} -> \`${s.path}\``).join("\n")}`,
    );
  }
  sections.push(
    "After applying any updates to `/workspace/out/calc.js`, blocks, charts, or `meta.json`, run `codemode:spontra.verify()` and `codemode:spontra.preview()` until clean, inspect rendered screenshots, and submit concisely.",
  );
  return sections.join("\n\n");
}

/** Resumes a historical Pi filing run along its exact `runId`, keeping its DO transcript and `/workspace/` files intact. */
export async function resumeFilingRun(
  env: AnalysisEnv,
  input: {
    ticker: string;
    accession: string;
    runId: string;
    resumeId: string;
    guidance?: string;
    fetchUrls?: string[];
    webSearchQueries?: string[];
    supplements?: OperatorSupplementInput[];
  },
  deps: { sessions?: ReturnType<typeof filingSessions> } = {},
): Promise<
  | {
      ok: true;
      runId: string;
      resumeOperationId: string;
      mode: "continue" | "submit";
      model: string;
      provider: string;
      mountedSupplements: Array<{ ref: string; title: string; path: string }>;
    }
  | { ok: false; code: "not_found" | "already_running" | "already_done_needs_input" | "unsupported"; error: string }
> {
  const db = requireDb(env);
  const now = new Date().toISOString();
  const job = await db
    .prepare(
      `SELECT job_id AS jobId, analysis_version AS analysisVersion, attempt, requested_by AS requestedBy, status
       FROM sec_analysis_jobs
       WHERE ticker = ? AND accession_number = ? AND workflow_instance_id = ?
       ORDER BY updated_at DESC LIMIT 1`,
    )
    .bind(input.ticker, input.accession, input.runId)
    .first<{ jobId: string; analysisVersion: string; attempt: number; requestedBy: "scheduled" | "manual"; status: string }>();
  if (!job) {
    return { ok: false, code: "not_found", error: "未找到对应 runId 的分析任务记录。" };
  }
  if (job.status === "running" || job.status === "queued") {
    return { ok: false, code: "already_running", error: "该运行任务仍在进行中，请等待其结束后再续跑。" };
  }

  const sessions = deps.sessions ?? filingSessions(env);
  if (!sessions) {
    return { ok: false, code: "unsupported", error: "当前环境未配置持久会话绑定（TASK_RUNS）。" };
  }

  const mountedSupplements = await prepareOperatorSupplements(input.supplements ?? [], now);
  const followUpPrompt = buildResumeFollowUpPrompt({
    guidance: input.guidance,
    fetchUrls: input.fetchUrls,
    webSearchQueries: input.webSearchQueries,
    mountedSupplements,
  });

  const nextAttempt = (Number(job.attempt) || 1) + 1;
  const baseOperationId = `${input.runId}:report`;
  const resumeOperationId = `${baseOperationId}:resume:${input.resumeId}`;
  const res = await sessions.resume(input.runId, baseOperationId, {
    resumeOperationId,
    followUpPrompt,
    operatorSources: mountedSupplements,
    specPatch: { targetVersion: undefined, attempt: nextAttempt },
  });

  if (!res.ok) return res;

  await updateFiling(db, input.ticker, input.accession, { status: "running", reason: null, runId: input.runId }, now);
  await new D1SecRepository(db).upsertAnalysisJob({
    jobId: job.jobId,
    ticker: input.ticker,
    accessionNumber: input.accession,
    analysisVersion: job.analysisVersion,
    status: "running",
    currentStage: "analysis",
    attempt: nextAttempt,
    requestedBy: job.requestedBy ?? "manual",
    workflowInstanceId: input.runId,
    errorCode: undefined,
    errorDetail: undefined,
    completedAt: undefined,
    updatedAt: now,
  });

  return {
    ok: true,
    runId: input.runId,
    resumeOperationId: res.resumeOperationId,
    mode: res.mode,
    model: res.model,
    provider: res.provider,
    mountedSupplements: mountedSupplements.map(s => ({ ref: s.ref, title: s.title, path: s.path })),
  };
}

/**
 * General entry point for evolving a living Artifact on any incoming information stream
 * (non-US disclosures, transcripts, follow-up news, Web Search findings, or ongoing events).
 */
export async function startTopicEvolution(
  env: AnalysisEnv,
  input: {
    ticker: string;
    companyName?: string;
    topicId: string;
    topicKind?: ReportTopicKind;
    title?: string | null;
    periodEnd?: string;
    fiscalPeriod?: string | null;
    incomingSources: TopicSourceInput[];
    requestedBy?: "scheduled" | "manual";
    runId?: string;
  },
  deps: { sessions?: SessionStarter } = {},
): Promise<{ sessionId: string; topicId: string; mode: "evolve" | "rewrite"; version: number }> {
  const db = requireDb(env);
  const now = new Date();
  const at = now.toISOString();
  const ticker = input.ticker.trim().toUpperCase();
  const requestedBy = input.requestedBy ?? "scheduled";
  const bundle = await buildEventTopicBundle(env, {
    ticker,
    topicId: input.topicId,
    topicKind: input.topicKind,
    title: input.title,
    periodEnd: input.periodEnd,
    fiscalPeriod: input.fiscalPeriod,
    incomingSources: input.incomingSources,
  });

  const firstMaterial = input.incomingSources.find(s => s.material)?.material;
  let snapshot: MaterialSnapshot | null = null;
  let companionRefs: typeof bundle.companionMaterials = [...bundle.companionMaterials];
  if (firstMaterial) {
    snapshot = await readMaterialSnapshot(env, firstMaterial);
  } else if (bundle.meta.topicKind === "earnings") {
    const candidateAccs = [...new Set([
      bundle.meta.canonicalAccession,
      ...bundle.meta.sources
        .filter(s => s.accessionNumber && /^(?:10-[QK]|20-F|40-F)(?:\/A)?$/i.test(s.form))
        .map(s => s.accessionNumber!),
      ...bundle.meta.sources
        .filter(s => s.accessionNumber)
        .map(s => s.accessionNumber!),
    ].filter(Boolean))];
    const readyStates = await Promise.all(candidateAccs.map(acc => getFilingMaterial(env, ticker, acc).catch(() => null)));
    const readyMaterials = readyStates.filter((m): m is Extract<NonNullable<typeof m>, { status: "ready" }> => m?.status === "ready");
    const primaryMat = readyMaterials.find(m => /^(?:10-[QK]|20-F|40-F)(?:\/A)?$/i.test(m.filing.form)) ?? readyMaterials[0];
    if (primaryMat) {
      snapshot = await readMaterialSnapshot(env, primaryMat.ref);
      companionRefs = [
        ...companionRefs,
        ...readyMaterials.filter(m => m.ref.accession !== primaryMat.ref.accession).map(m => m.ref),
      ];
    }
  }
  if (!snapshot) {
    const version = await sha256(JSON.stringify(input.incomingSources.map(s => [s.sourceId, s.filingDate, s.text ?? ""])));
    const syntheticRef = { ticker, accession: input.topicId, version };
    const markdown = input.incomingSources.map(s => `# ${s.title ?? s.form} (${s.filingDate})\n\n${s.text ?? ""}`).join("\n\n---\n\n");
    const mdKey = `filing-materials/${ticker}/${input.topicId.replace(/[^A-Za-z0-9._-]/g, "_")}/${version}.md`;
    await env.SEC_FILINGS.put(mdKey, markdown, { httpMetadata: { contentType: "text/markdown; charset=utf-8" } });
    const blocks: MaterialSnapshot["blocks"] = await Promise.all(
      input.incomingSources.map(async (s, i) => ({
        id: s.sourceId || `ext-${i + 1}`,
        documentId: `doc-${i + 1}`,
        filename: `${s.sourceId || `ext-${i + 1}`}.txt`,
        sourceUrl: s.url ?? s.edgarUrl ?? "",
        title: s.title ?? s.form,
        path: [s.title ?? s.form],
        kind: "paragraph" as const,
        tableId: null,
        locator: { start: null, end: null, page: null },
        range: null,
        storage: "inline" as const,
        text: s.text ?? s.title ?? s.form,
      })),
    );
    snapshot = {
      format: "filing-material.index.v2",
      ref: syntheticRef,
      filing: {
        ticker,
        accession: input.topicId,
        cik: "",
        form: input.incomingSources[0]?.form ?? "EVENT",
        filedAt: input.incomingSources[0]?.filingDate ?? at.slice(0, 10),
        reportDate: bundle.meta.periodEnd,
        companyName: input.companyName ?? ticker,
        primaryDocument: "topic.md",
        documentUrl: input.incomingSources[0]?.url ?? input.incomingSources[0]?.edgarUrl ?? "",
        indexUrl: input.incomingSources[0]?.edgarUrl ?? input.incomingSources[0]?.url ?? "",
      },
      createdAt: at,
      documents: [],
      blocks,
      tables: [],
      facts: [],
      markdown: { key: mdKey, bytes: markdown.length, chars: markdown.length },
      toc: blocks.map(b => ({ anchor: b.id, title: b.title, chars: (b.text ?? "").length, offset: 0, kind: "primary" as const })),
      coverage: {
        expectedDocuments: blocks.length,
        archivedDocuments: blocks.length,
        documents: [],
        sourceBlocks: blocks.length,
        retainedBlocks: blocks.length,
        duplicates: [],
        excluded: [],
        tableCells: 0,
        checkedCells: 0,
        issues: [],
      },
    };
    await env.SEC_FILINGS.put(materialSnapshotKey(syntheticRef), JSON.stringify(snapshot), { httpMetadata: { contentType: "application/json" } });
  }

  const effectiveBundle: QuarterBundleSpec = {
    ...bundle,
    companionMaterials: [...new Map(companionRefs.map(m => [`${m.accession}:${m.version}`, m])).values()],
  };

  const filing: SecFiling = {
    ticker,
    cik: snapshot.filing.cik,
    cikNumber: Number(snapshot.filing.cik) || 0,
    companyName: input.companyName ?? snapshot.filing.companyName ?? ticker,
    form: snapshot.filing.form,
    filingDate: snapshot.filing.filedAt,
    reportDate: snapshot.filing.reportDate,
    accessionNumber: snapshot.filing.accession || effectiveBundle.meta.canonicalAccession,
    primaryDocument: snapshot.filing.primaryDocument,
    description: snapshot.filing.form,
    items: snapshot.filing.items ?? "",
    documentUrl: snapshot.filing.documentUrl,
    indexUrl: snapshot.filing.indexUrl,
  };

  const profile = profileFor(filing.form)?.id ?? "current";
  const sessionId = input.runId ?? `topic-${ticker}-${input.topicId.replace(/[^A-Za-z0-9._-]/g, "-")}-${now.getTime()}`;
  const mode: "evolve" | "rewrite" = effectiveBundle.priorArtifactSubject ? "evolve" : "rewrite";
  const [publicResearch, expectations] = await Promise.all([
    freezeCompanyResearch(env, ticker, disclosureCutoff(filing)),
    snapshot.documents.length ? freezeFilingExpectations(env, filing, snapshot).catch(() => undefined) : Promise.resolve(undefined),
  ]);
  const jobVersion = jobAnalysisVersionFor(filing.form);
  const jobId = `${ticker}:${effectiveBundle.meta.canonicalAccession}:${jobVersion}:${sessionId}`;
  const spec: FilingSpec = {
    quarterBundle: effectiveBundle,
    artifactSubject: effectiveBundle.meta.artifactSubject,
    targetVersion: (await readArtifactHead(db, artifactId("filing-report", ticker, effectiveBundle.meta.artifactSubject))).version,
    priorArtifactSubject: effectiveBundle.priorArtifactSubject,
    priorVersion: effectiveBundle.priorVersion,
    incomingSources: input.incomingSources,
    publicResearch,
    ...(expectations ? { expectations } : {}),
    ticker,
    profile,
    filing,
    sessionId,
    jobId,
    jobVersion,
    requestedBy,
    material: snapshot.ref,
    runtimeMode: "pi",
    mode,
  };
  const sessions = deps.sessions ?? filingSessions(env);
  await new D1SecRepository(db).upsertAnalysisJob({ jobId, ticker, accessionNumber: effectiveBundle.meta.canonicalAccession, analysisVersion: jobVersion, status: "running", currentStage: "analysis", attempt: 1, requestedBy, workflowInstanceId: sessionId, updatedAt: at });
  await sessions!.start(sessionId, "filing", spec, filingOpening(filing, snapshot, mode, expectations, undefined, effectiveBundle), `${sessionId}:report`);
  return { sessionId, topicId: effectiveBundle.meta.topicId, mode, version: effectiveBundle.meta.version };
}

/**
 * Automatically attaches newly arrived ready earnings call transcripts to their matching published
 * Living Topic (`earnings:<periodEnd>`) and starts incremental evolution when not already incorporated.
 */
export async function startPendingTranscriptEvolutions(
  env: AnalysisEnv,
  rawTicker: string,
  options: { periodEnd?: string; requestedBy?: "scheduled" | "manual"; runId?: string; force?: boolean } = {},
  deps: { sessions?: SessionStarter } = {},
): Promise<{ started: Array<{ topicId: string; transcriptId: string; sessionId: string }>; skipped: Array<{ transcriptId: string; reason: string }> }> {
  const db = requireDb(env);
  const ticker = rawTicker.trim().toUpperCase();
  const requestedBy = options.requestedBy ?? "scheduled";
  if (requestedBy === "scheduled" && !scheduledAnalysisAllowed(env, { ticker, requestedBy: "scheduled" })) {
    return { started: [], skipped: [{ transcriptId: "*", reason: "filings_disabled" }] };
  }
  const targetPeriod = options.periodEnd?.slice(0, 10) || null;
  const since = targetPeriod
    ? new Date(Date.parse(`${targetPeriod}T00:00:00Z`) - 20 * 86_400_000).toISOString().slice(0, 10)
    : new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
  const calls = await readyTranscripts(db, ticker, since).catch(() => []);
  const matchingCalls = targetPeriod ? calls.filter(c => sameQuarterEnd(c.periodEnd, targetPeriod)) : calls;
  if (!matchingCalls.length) {
    return { started: [], skipped: [{ transcriptId: targetPeriod ? `${ticker}-${targetPeriod}` : "*", reason: "no_ready_transcript" }] };
  }

  const topics = await readReportTopics(db, ticker).catch(() => new Map<string, FilingReportBundleMeta>());
  const earningsTopics = [...new Map(
    [...topics.values()]
      .filter((t): t is FilingReportBundleMeta => t.topicKind === "earnings" && t.status !== "closed")
      .map(t => [t.topicId, t] as const),
  ).values()];

  const runningCut = new Date(Date.now() - 4 * 60 * 60_000).toISOString();
  const activeJobs = (await db.prepare(`SELECT accession_number FROM sec_analysis_jobs WHERE ticker = ? AND status IN ('queued','running') AND updated_at >= ?`)
    .bind(ticker, runningCut).all<{ accession_number: string }>().catch(() => ({ results: [] }))).results.map(r => r.accession_number);
  const activeSet = new Set(activeJobs);

  const started: Array<{ topicId: string; transcriptId: string; sessionId: string }> = [];
  const skipped: Array<{ transcriptId: string; reason: string }> = [];

  for (const call of matchingCalls) {
    const topic = earningsTopics.find(t => sameQuarterEnd(t.periodEnd, call.periodEnd));
    if (!topic) {
      skipped.push({ transcriptId: call.id, reason: "no_published_earnings_topic" });
      continue;
    }
    const sourceId = `transcript:${call.id}`;
    const alreadyChecked = topic.sources.some(s => (s.sourceId === sourceId || s.accessionNumber === sourceId) && (s.incorporatedInVersion != null || Boolean(s.checkedAt)));
    if (alreadyChecked && !options.force) {
      skipped.push({ transcriptId: call.id, reason: "already_incorporated" });
      continue;
    }
    const topicAccs = [topic.canonicalAccession, ...topic.sources.map(s => s.accessionNumber).filter((v): v is string => Boolean(v))];
    if (topicAccs.some(acc => activeSet.has(acc))) {
      skipped.push({ transcriptId: call.id, reason: "topic_run_active" });
      continue;
    }
    const head = await readArtifactHead(db, artifactId("filing-report", ticker, topic.artifactSubject)).catch(() => null);
    const legacyHead = !head?.version && topic.canonicalAccession
      ? await readArtifactHead(db, artifactId("filing-report", ticker, topic.canonicalAccession)).catch(() => null)
      : null;
    if (!head?.version && !legacyHead?.version) {
      skipped.push({ transcriptId: call.id, reason: "no_published_artifact_yet" });
      continue;
    }

    const callDate = (call.fetchedAt ?? call.filedAt).slice(0, 10);
    const run = await startTopicEvolution(env, {
      ticker,
      topicId: topic.topicId,
      topicKind: "earnings",
      periodEnd: topic.periodEnd,
      fiscalPeriod: topic.fiscalPeriod ?? `FY${call.fiscalYear} Q${call.fiscalQuarter}`,
      incomingSources: [{
        sourceId,
        form: "TRANSCRIPT",
        filingDate: callDate,
        disclosureKind: "transcript",
        title: call.title,
        ...(call.sourceUrl ? { url: call.sourceUrl } : {}),
        text: call.content,
      }],
      requestedBy,
      runId: options.runId,
    }, deps);
    started.push({ topicId: run.topicId, transcriptId: call.id, sessionId: run.sessionId });
    break; // Start one transcript evolution at a time per ticker to serialize topic versions cleanly.
  }

  return { started, skipped };
}

/**
 * Unified ingestion entry point for non-SEC filings, transcripts, follow-up news, and web-search items:
 * classifies the incoming source into an existing or new living topic via `topic-router.ts`, then launches evolution.
 */
export async function ingestAndRouteTopicSource(
  env: AnalysisEnv,
  input: {
    ticker: string;
    companyName?: string;
    source: TopicSourceInput;
    reportDate?: string | null;
    items?: string | null;
    knownEarningsPeriodEnd?: string | null;
    requestedBy?: "scheduled" | "manual";
    runId?: string;
  },
  deps: { sessions?: SessionStarter; fetcher?: typeof fetch } = {},
): Promise<{
  decision: TopicRouteDecision;
  started: boolean;
  run?: { sessionId: string; topicId: string; mode: "evolve" | "rewrite"; version: number };
}> {
  const excerpt = input.source.material
    ? await extractMaterialExcerpt(env, await readMaterialSnapshot(env, input.source.material)).catch(() => input.source.text ?? "")
    : (input.source.text ?? input.source.title ?? input.source.form);

  const decision = await routeIncomingSource(env, {
    ticker: input.ticker,
    companyName: input.companyName,
    sourceId: input.source.sourceId,
    form: input.source.form,
    filingDate: input.source.filingDate,
    reportDate: input.reportDate,
    items: input.items,
    title: input.source.title,
    url: input.source.url ?? input.source.edgarUrl,
    excerpt,
    knownEarningsPeriodEnd: input.knownEarningsPeriodEnd,
  }, { fetcher: deps.fetcher, runId: input.runId });

  if (decision.action === "ignore") {
    return { decision, started: false };
  }

  const run = await startTopicEvolution(env, {
    ticker: input.ticker,
    companyName: input.companyName,
    topicId: decision.topicId,
    topicKind: decision.action === "attach_earnings" ? "earnings" : "event",
    title: decision.action === "create_event" ? decision.title : undefined,
    periodEnd: decision.action === "attach_earnings" ? decision.periodEnd : input.source.filingDate.slice(0, 10),
    fiscalPeriod: decision.action === "attach_earnings" ? decision.fiscalPeriod : null,
    incomingSources: [input.source],
    requestedBy: input.requestedBy,
    runId: input.runId,
  }, { sessions: deps.sessions });

  return { decision, started: true, run };
}
