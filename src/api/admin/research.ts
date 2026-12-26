import {
  getResearchAgentStub,
  getResearchRun,
  getResearchRunDetail,
  isResearchSkillId,
  launchResearchRun,
  listPublishedResearch,
  listResearchRuns,
  listResearchSkills,
  readPublishedResearch,
  saveResearchSkill,
  type ResearchReferenceInput,
  type ResearchRunStatus,
  type ResearchSkillId,
  type ResearchSkillPatch,
} from "../../agents/research/index.ts";
import { aiToolEnvironment } from "../../ai/config.ts";
import { normalizeTicker } from "../../foundation/financials/runtime/policy.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { authenticateAdmin } from "./auth.ts";
import { json } from "./http.ts";

const VALID_RUN_STATUSES = new Set<ResearchRunStatus>([
  "planning",
  "awaiting_plan_approval",
  "running",
  "writing",
  "completed",
  "failed",
  "cancelled",
]);

function sanitizeReferences(raw: unknown): ResearchReferenceInput[] {
  if (!Array.isArray(raw)) return [];
  const out: ResearchReferenceInput[] = [];
  for (const item of raw.slice(0, 12)) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const kind = rec.kind === "url" ? "url" : rec.kind === "text" ? "text" : null;
    const content = typeof rec.content === "string" ? rec.content.trim().slice(0, 20_000) : "";
    if (!kind || !content) continue;
    if (kind === "url" && !/^https:\/\//i.test(content)) continue;
    const label = typeof rec.label === "string" && rec.label.trim() ? rec.label.trim().slice(0, 120) : undefined;
    out.push({ kind, ...(label ? { label } : {}), content });
  }
  return out;
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (!text.trim()) return {};
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SyntaxError("Expected JSON object");
  }
  return parsed as Record<string, unknown>;
}

/** Unified Admin handler for `/admin/research/*` (Skills, Runs, Publications). */
export async function handleResearchAdminRequest(request: Request, env: AnalysisEnv): Promise<Response> {
  if (!await authenticateAdmin(request, env.REPORT_ADMIN_PASSWORD, Date.now())) {
    return json({ error: "请登录管理后台。" }, 401);
  }
  if (!env.DB) return json({ error: "数据服务尚未连接。" }, 503);
  const db = env.DB;
  const aiEnv = await aiToolEnvironment(env);
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "");

  try {
    // 1. Skills configuration.
    if (path === "/admin/research/skills" && request.method === "GET") {
      const skills = await listResearchSkills(db, aiEnv);
      return json({ skills });
    }

    const skillMatch = /^\/admin\/research\/skills\/(earnings|business)$/.exec(path);
    if (skillMatch && request.method === "PUT") {
      const skillId = skillMatch[1] as ResearchSkillId;
      const body = await readJsonBody(request);
      const patch: ResearchSkillPatch = {
        ...(body.resetToDefault === true ? { resetToDefault: true } : {}),
        ...(body.providerId === null || typeof body.providerId === "string" ? { providerId: body.providerId } : {}),
        ...(typeof body.modelId === "string" ? { modelId: body.modelId } : {}),
        ...(typeof body.reasoningEffort === "string" ? { reasoningEffort: body.reasoningEffort } : {}),
        ...(typeof body.webSearchEnabled === "boolean" ? { webSearchEnabled: body.webSearchEnabled } : {}),
        ...(typeof body.maxWallMs === "number" ? { maxWallMs: body.maxWallMs } : {}),
        ...(typeof body.maxTokens === "number" ? { maxTokens: body.maxTokens } : {}),
        ...(typeof body.maxSearches === "number" ? { maxSearches: body.maxSearches } : {}),
        ...(typeof body.maxFollowupRounds === "number" ? { maxFollowupRounds: body.maxFollowupRounds } : {}),
        ...(typeof body.defaultObjective === "string" ? { defaultObjective: body.defaultObjective } : {}),
        ...(typeof body.instructionsMd === "string" ? { instructionsMd: body.instructionsMd } : {}),
      };
      const skill = await saveResearchSkill(db, aiEnv, skillId, patch, "admin");
      return json({ ok: true, skill });
    }

    // 2. Research runs list & create.
    if (path === "/admin/research/runs" && request.method === "GET") {
      const skillRaw = url.searchParams.get("skill");
      const skillId = skillRaw && isResearchSkillId(skillRaw) ? skillRaw : undefined;
      const tickerRaw = url.searchParams.get("ticker");
      const ticker = tickerRaw ? normalizeTicker(tickerRaw) || undefined : undefined;
      const statusRaw = url.searchParams.get("status");
      const status = statusRaw && VALID_RUN_STATUSES.has(statusRaw as ResearchRunStatus) ? (statusRaw as ResearchRunStatus) : undefined;
      const limit = Number(url.searchParams.get("limit")) || 50;
      const runs = await listResearchRuns(db, { skillId, ticker, status, limit });
      return json({ runs });
    }

    if (path === "/admin/research/runs" && request.method === "POST") {
      const body = await readJsonBody(request);
      if (!isResearchSkillId(body.skillId)) return json({ error: "无效的 Skill 类型（仅支持 earnings 或 business）。" }, 400);
      const ticker = typeof body.ticker === "string" ? normalizeTicker(body.ticker) : "";
      if (!ticker) return json({ error: "请提供有效的公司代码。" }, 400);
      const accessionNumber = typeof body.accessionNumber === "string" && body.accessionNumber.trim()
        ? body.accessionNumber.trim()
        : null;
      const objective = typeof body.objective === "string" ? body.objective.trim().slice(0, 4000) : undefined;
      const referenceInputs = sanitizeReferences(body.referenceInputs);
      const pauseForPlanApproval = body.pauseForPlanApproval === true;
      const result = await launchResearchRun(aiEnv, {
        skillId: body.skillId,
        ticker,
        accessionNumber,
        triggerMode: "admin",
        pauseForPlanApproval,
        objective,
        referenceInputs,
      });
      return json({ ok: true, run: result.run, reused: Boolean(result.reused) }, result.reused ? 200 : 202);
    }

    // 3. Single run detail + incremental steps polling.
    const runMatch = /^\/admin\/research\/runs\/([A-Za-z0-9._:-]{1,128})$/.exec(path);
    if (runMatch && request.method === "GET") {
      const runId = runMatch[1]!;
      const afterSeq = Math.max(0, Number(url.searchParams.get("afterSeq")) || 0);
      const detail = await getResearchRunDetail(db, runId, afterSeq);
      if (!detail) return json({ error: "研究任务不存在。" }, 404);
      if (detail.run.status === "running") {
        // Trigger DO health/alarm self-heal lazily on poll.
        const stub = await getResearchAgentStub(env, runId).catch(() => null);
        await stub?.reportState().catch(() => undefined);
      }
      return json(detail);
    }

    // 4. Plan edit (only valid while awaiting_plan_approval).
    const planMatch = /^\/admin\/research\/runs\/([A-Za-z0-9._:-]{1,128})\/plan$/.exec(path);
    if (planMatch && request.method === "PATCH") {
      const runId = planMatch[1]!;
      const stub = await getResearchAgentStub(env, runId);
      if (!stub) return json({ error: "研究引擎未配置。" }, 503);
      const body = await readJsonBody(request);
      const res = await stub.updatePlan(body);
      if (!res.ok) return json({ error: res.error || "更新研究计划失败。" }, 409);
      return json({ ok: true, plan: res.plan });
    }

    // 5. Run actions: start / cancel / retry.
    const actionMatch = /^\/admin\/research\/runs\/([A-Za-z0-9._:-]{1,128})\/(start|cancel|retry)$/.exec(path);
    if (actionMatch && request.method === "POST") {
      const runId = actionMatch[1]!;
      const action = actionMatch[2]!;
      const run = await getResearchRun(db, runId);
      if (!run) return json({ error: "研究任务不存在。" }, 404);

      if (action === "start") {
        const stub = await getResearchAgentStub(env, runId);
        if (!stub) return json({ error: "研究引擎未配置。" }, 503);
        const res = await stub.confirmAndStart();
        if (!res.ok) return json({ error: res.error || "启动研究失败。" }, 409);
        return json({ ok: true, run: await getResearchRun(db, runId) }, 202);
      }

      if (action === "cancel") {
        const stub = await getResearchAgentStub(env, runId);
        if (!stub) return json({ error: "研究引擎未配置。" }, 503);
        await stub.cancel();
        return json({ ok: true, run: await getResearchRun(db, runId) });
      }

      if (action === "retry") {
        const launched = await launchResearchRun(aiEnv, {
          skillId: run.skillId,
          ticker: run.ticker,
          accessionNumber: run.accessionNumber,
          triggerMode: "admin",
          pauseForPlanApproval: false,
          objective: run.objective,
          referenceInputs: run.referenceInputs,
          sourceFingerprint: run.sourceFingerprint,
          parentRunId: run.runId,
        });
        return json({ ok: true, run: launched.run, reused: Boolean(launched.reused) }, 202);
      }
    }

    // 6. Publications (shared read service).
    if (path === "/admin/research/publications" && request.method === "GET") {
      const skillRaw = url.searchParams.get("skill");
      const skillId = skillRaw && isResearchSkillId(skillRaw) ? skillRaw : undefined;
      const tickerRaw = url.searchParams.get("ticker");
      const ticker = tickerRaw ? normalizeTicker(tickerRaw) || undefined : undefined;
      const includeVersions = url.searchParams.get("includeVersions") === "1" || url.searchParams.get("includeVersions") === "true";
      const limit = Number(url.searchParams.get("limit")) || 50;
      const publications = await listPublishedResearch(db, { skillId, ticker, includeVersions, limit });
      return json({ publications });
    }

    const pubMatch = /^\/admin\/research\/publications\/([A-Za-z0-9._:-]{1,128})$/.exec(path);
    if (pubMatch && request.method === "GET") {
      const versionRaw = url.searchParams.get("version");
      const versionNumber = versionRaw && /^[1-9]\d{0,5}$/.test(versionRaw) ? Number(versionRaw) : undefined;
      const publication = await readPublishedResearch(env, pubMatch[1]!, versionNumber);
      if (!publication) return json({ error: "报告不存在。" }, 404);
      return json(publication);
    }

    return json({ error: "Not found" }, 404);
  } catch (error) {
    if (error instanceof SyntaxError) return json({ error: "请求参数格式无效。" }, 400);
    return json({ error: error instanceof Error ? error.message : String(error) }, 500);
  }
}
