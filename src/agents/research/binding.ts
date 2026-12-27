import type { ResearchPlan, ResearchRunLaunchSpec, ResearchRunRecord, ResearchSkillId } from "./contract.ts";
import { createResearchRunRow, findActiveRunBySubject, getResearchRun, syncResearchRunProjection } from "./store/runs.ts";
import { getActiveResearchSkill } from "./store/skills.ts";
import { getResearchSkill, renderObjectiveTemplate } from "./skills/registry.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { aiToolEnvironment } from "../../ai/config.ts";
import { readFiscalFocus } from "../../foundation/sec-filings/index.ts";

export type ResearchAgentRpcStub = {
  startRun(spec: ResearchRunLaunchSpec): Promise<{ ok: boolean; status: string }>;
  updatePlan(patch: unknown): Promise<{ ok: boolean; plan?: ResearchPlan; error?: string }>;
  confirmAndStart(): Promise<{ ok: boolean; status?: string; error?: string }>;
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
  const subjectKey = skillDef.subjectKey({ ticker, accessionNumber: input.accessionNumber });

  const active = await findActiveRunBySubject(env.DB, subjectKey);
  if (active && (!input.parentRunId || input.skillId === "valuation")) {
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

  const runId = `res_${input.skillId}_${ticker}_${crypto.randomUUID().slice(0, 12)}`;
  const spec: ResearchRunLaunchSpec = {
    runId,
    skillId: input.skillId,
    skillVersion: skillConfig.version,
    triggerMode: input.triggerMode,
    pauseForPlanApproval: input.triggerMode === "admin" && Boolean(input.pauseForPlanApproval),
    subjectKey,
    ticker,
    accessionNumber: input.skillId === "earnings" ? input.accessionNumber ?? null : null,
    sourceFingerprint: input.sourceFingerprint ?? null,
    objective,
    referenceInputs: input.referenceInputs ?? [],
    parentRunId: input.parentRunId ?? null,
  };

  let run: ResearchRunRecord;
  try {
    run = await createResearchRunRow(env.DB, spec, skillConfig.maxFollowupRounds);
  } catch (error) {
    if (input.skillId === "valuation" && String(error).includes("UNIQUE constraint failed")) {
      const raced = await findActiveRunBySubject(env.DB, subjectKey);
      if (raced) return { run: raced, reused: true };
    }
    throw error;
  }
  try {
    const stub = await getResearchAgentStub(env, runId);
    if (!stub) throw new Error("RESEARCH_AGENTS Durable Object binding is not configured");
    await stub.startRun(spec);
  } catch (error) {
    if (spec.skillId === "valuation") {
      const current = await getResearchRun(env.DB, runId);
      if (current?.status === "planning" && !current.plan) {
        await syncResearchRunProjection(env.DB, runId, {
          status: "failed",
          errorMessage: String(error).slice(0, 500),
          completedAt: new Date().toISOString(),
        });
      }
    }
    throw error;
  }
  return { run: (await getResearchRun(env.DB, runId)) ?? run };
}
