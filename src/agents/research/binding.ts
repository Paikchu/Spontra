import type { ResearchPlan, ResearchRunLaunchSpec, ResearchRunRecord, ResearchSkillId } from "./contract.ts";
import { createResearchRunRow, findActiveRunBySubject, getResearchRun, syncResearchRunProjection } from "./store/runs.ts";
import { getActiveResearchSkill } from "./store/skills.ts";
import { getResearchSkill, renderObjectiveTemplate } from "./skills/registry.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { aiToolEnvironment } from "../../ai/config.ts";
import { readFiscalFocus } from "../../foundation/sec-filings/index.ts";
import { issuerNewsSubject, isFreshPublication, newsArticleFingerprint, type NewsLead } from "./news-contract.ts";
import { parseNewsLead } from "./skills/news/index.ts";
import { businessInputs } from "./skills/business/index.ts";
import { earningsTarget, EarningsInputError } from "./skills/earnings/target.ts";
import { flushOutbox } from "../../pipeline/outbox.ts";
import { findAutomaticNewsRun, getNewsRunResult, reusableNewsRun } from "./store/news.ts";

export type ResearchAgentRpcStub = {
  startRun(spec: ResearchRunLaunchSpec): Promise<{ ok: boolean; status: string }>;
  updatePlan(
    patch: unknown,
    expectedPlanRevision?: number,
  ): Promise<{ ok: boolean; plan?: ResearchPlan; planRevision?: number; conflict?: boolean; error?: string }>;
  confirmAndStart(
    expectedPlanRevision?: number,
  ): Promise<{ ok: boolean; status?: string; conflict?: boolean; error?: string }>;
  steer(instruction: string): Promise<{ ok: boolean; error?: string }>;
  cancel(): Promise<{ ok: boolean }>;
  reportState(): Promise<{ status: string | null; updatedAt: string | null }>;
};

export type ResearchAgentNamespace = {
  idFromName(name: string): unknown;
  get(id: never): unknown;
};

export async function getResearchAgentStub(
  env: { RESEARCH_AGENTS?: ResearchAgentNamespace },
  runId: string,
): Promise<ResearchAgentRpcStub | null> {
  if (!env.RESEARCH_AGENTS) return null;
  const { getAgentByName } = await import("agents");
  return (await getAgentByName(env.RESEARCH_AGENTS as never, `RESEARCH:${runId}`)) as unknown as ResearchAgentRpcStub;
}

export async function launchResearchRun(
  env: AnalysisEnv,
  input: {
    skillId: ResearchSkillId;
    news?: NewsLead;
    ticker: string;
    accessionNumber?: string | null;
    form?: string | null;
    periodEnd?: string | null;
    triggerMode: "admin" | "auto";
    pauseForPlanApproval?: boolean;
    objective?: string;
    referenceInputs?: Array<{ kind: "url" | "text"; label?: string; content: string }>;
    sourceFingerprint?: string | null;
    parentRunId?: string | null;
  },
): Promise<{ run: ResearchRunRecord; reused?: boolean }> {
  if (!env.DB) throw new Error("D1 binding unavailable");
  const ticker = input.ticker.trim().toUpperCase();
  const skillDef = getResearchSkill(input.skillId);
  if (input.skillId === "earnings" && (input.triggerMode === "admin" || !input.accessionNumber)) {
    const target = await earningsTarget(env.DB, ticker, input.accessionNumber);
    if (!target) throw new EarningsInputError(input.accessionNumber
      ? "找不到该公司指定的 SEC 申报，请核对编号。" : "尚未收录该公司的财报。");
    const { filing, fingerprint } = target;
    if (!fingerprint) {
      await flushOutbox(env);
      throw new EarningsInputError(target.status === "blocked"
        ? "财报原文准备受阻，请检查原始披露。" : "正在准备财报原文，请待材料就绪后再试。");
    }
    input = { ...input, accessionNumber: filing.accessionNumber, sourceFingerprint: fingerprint,
      form: filing.form, periodEnd: filing.reportDate };
  }
  if (input.skillId === "business" && input.triggerMode === "admin") {
    // Manual reports use the same financial snapshot key as the automatic
    // refresh. A later collection event should not pay for the same work twice.
    const inputs = await businessInputs(env.DB, ticker).catch(() => null);
    input = { ...input, sourceFingerprint: inputs?.fingerprint ?? null };
  }
  const news = input.skillId === "news" ? parseNewsLead(ticker, input.news, input.referenceInputs, input.triggerMode === "auto") : null;
  const sourceFingerprint = news ? await newsArticleFingerprint(news) : input.sourceFingerprint ?? null;
  const key = skillDef.subjectKey({ ticker, accessionNumber: input.accessionNumber, sourceFingerprint });
  // An operator's prompt and typed excerpt must not seed the automatic delivery cache.
  const subjectKey = news && input.triggerMode === "admin"
    ? `manual:${issuerNewsSubject(ticker, sourceFingerprint!)}` : key;
  const automaticArticle = news && input.triggerMode === "auto" ? { ticker, sourceFingerprint: sourceFingerprint! } : null;

  const active = automaticArticle
    ? await findAutomaticNewsRun(env.DB, automaticArticle)
    : await findActiveRunBySubject(env.DB, subjectKey);
  if (automaticArticle) {
    if (active) return { run: active, reused: true };
    if (news && !isFreshPublication(news.publishedAt, Date.now())) throw new Error("该报道已超过自动调研的时效窗口。");
  } else if (news) {
    if (active && (await getNewsRunResult(env.DB, active.runId))?.status !== "failed") {
      return { run: active, reused: true };
    }
    if (!input.parentRunId) {
      const existing = await reusableNewsRun(env.DB, subjectKey);
      if (existing) return { run: existing, reused: true };
    }
  } else if (active) {
    return { run: active, reused: true };
  }

  const aiEnv = env.AI_PROVIDERS ? env : await aiToolEnvironment(env);
  const skillConfig = await getActiveResearchSkill(env.DB, aiEnv, input.skillId);
  const fiscal = await readFiscalFocus(env.DB, ticker).catch(() => null);
  const companyName = fiscal?.issuers.get(ticker)?.name || ticker;

  const objective = input.objective?.trim()
    || renderObjectiveTemplate(skillConfig.defaultObjective, {
      ticker,
      companyName,
      form: input.form ?? "财报",
      periodEnd: input.periodEnd ?? "最新报告期",
    });

  const basePubRow = news
    ? null
    : await env.DB
        .prepare("SELECT publication_id FROM research_current_publications WHERE subject_key = ? LIMIT 1")
        .bind(subjectKey)
        .first<{ publication_id: string }>()
        .catch(() => null);

  const runId = `res_${input.skillId}_${ticker}_${crypto.randomUUID().slice(0, 12)}`;
  const spec: ResearchRunLaunchSpec = {
    runId,
    skillId: input.skillId,
    skillVersion: skillConfig.version,
    triggerMode: input.triggerMode,
    pauseForPlanApproval: !news && input.triggerMode === "admin" && Boolean(input.pauseForPlanApproval),
    subjectKey,
    ticker,
    accessionNumber: input.skillId === "earnings" ? input.accessionNumber ?? null : null,
    sourceFingerprint,
    objective,
    referenceInputs: news ? [{ kind: "text", label: "news", content: JSON.stringify(news) }] : input.referenceInputs ?? [],
    parentRunId: automaticArticle ? null : input.parentRunId ?? null,
    ...(!news ? { basePublicationId: basePubRow?.publication_id ?? null } : {}),
  };

  let run: ResearchRunRecord;
  try {
    run = await createResearchRunRow(env.DB, spec, skillConfig.maxFollowupRounds);
  } catch (error) {
    if (String(error).includes("UNIQUE constraint failed")) {
      const raced = automaticArticle
        ? await findAutomaticNewsRun(env.DB, automaticArticle)
        : await findActiveRunBySubject(env.DB, subjectKey);
      if (raced) return { run: raced, reused: true };
      if (news && !automaticArticle) {
        const completed = await reusableNewsRun(env.DB, subjectKey);
        if (completed) return { run: completed, reused: true };
      }
    }
    throw error;
  }
  try {
    const stub = await getResearchAgentStub(env, runId);
    if (!stub) throw new Error("RESEARCH_AGENTS Durable Object binding is not configured");
    const started = await stub.startRun(spec);
    if (!started.ok) throw new Error(news ? "新闻调研未能启动" : "研究任务未能启动");
  } catch (error) {
    const current = await getResearchRun(env.DB, runId);
    if (current?.status === "planning") {
      await syncResearchRunProjection(env.DB, runId, {
        status: "failed",
        errorMessage: String(error).slice(0, 500),
        completedAt: new Date().toISOString(),
      });
    }
    throw error;
  }
  return { run: (await getResearchRun(env.DB, runId)) ?? run };
}
