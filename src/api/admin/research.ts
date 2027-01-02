import {
  EarningsInputError,
  getResearchAgentStub,
  getResearchRun,
  getResearchRunDetail,
  isResearchSkillId,
  launchResearchRun,
  listPublishedResearch,
  listResearchRuns,
  listResearchSkills,
  parseNewsLead,
  readNewsResult,
  readPublishedResearch,
  presentValuation,
  saveResearchSkill,
  type ResearchReferenceInput,
  type ResearchRunRecord,
  type ResearchRunStatus,
  type ResearchSkillPatch,
} from "../../agents/research/index.ts";
import { aiToolEnvironment } from "../../ai/config.ts";
import { normalizeTicker } from "../../foundation/financials/runtime/policy.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { authenticateAdmin, isPortfolioOwnerRequest } from "./auth.ts";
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

const isAutomaticNews = (run: ResearchRunRecord) => run.skillId === "news" && run.triggerMode === "auto";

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

export async function handleResearchAdminRequest(request: Request, env: AnalysisEnv): Promise<Response> {
  if (!await authenticateAdmin(request, env.REPORT_ADMIN_PASSWORD, Date.now())) {
    return json({ error: "请登录管理后台。" }, 401);
  }
  if (!env.DB) return json({ error: "数据服务尚未连接。" }, 503);
  const db = env.DB;
  const aiEnv = await aiToolEnvironment(env);
  const includeAutomaticNews = isPortfolioOwnerRequest(request);
  const canAccess = (run: ResearchRunRecord) => includeAutomaticNews || !isAutomaticNews(run);
  const url = new URL(request.url);
  // The gateway encodes the colon in ticker-scoped subject keys as a path segment.
  const path = url.pathname.replace(/%3A/gi, ":").replace(/\/$/, "");

  try {
    if (path === "/admin/research/skills" && request.method === "GET") {
      const skills = await listResearchSkills(db, aiEnv);
      return json({ skills });
    }

    const skillMatch = /^\/admin\/research\/skills\/([^/]+)$/.exec(path);
    if (skillMatch && request.method === "PUT" && isResearchSkillId(skillMatch[1])) {
      const skillId = skillMatch[1];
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

    if (request.method === "GET" && (path === "/admin/research/runs" || path === "/admin/research/publications")) {
      const skillId = url.searchParams.get("skill") || undefined;
      if (skillId !== undefined && !isResearchSkillId(skillId)) return json({ error: "无效的研究类型。" }, 400);
      const tickerRaw = url.searchParams.get("ticker");
      const ticker = tickerRaw ? normalizeTicker(tickerRaw) || undefined : undefined;
      if (tickerRaw && !ticker) return json({ error: "请提供有效的公司代码。" }, 400);
      const limit = Number(url.searchParams.get("limit")) || 50;
      if (path === "/admin/research/publications") {
        if (skillId === "news") return json({ error: "请在研究任务中查看新闻调研结果。" }, 400);
        const includeVersions = url.searchParams.get("includeVersions") === "1" || url.searchParams.get("includeVersions") === "true";
        const publications = await listPublishedResearch(db, { skillId, ticker, includeVersions, limit });
        return json({ publications });
      }
      const statusRaw = url.searchParams.get("status");
      const status = statusRaw && VALID_RUN_STATUSES.has(statusRaw as ResearchRunStatus) ? (statusRaw as ResearchRunStatus) : undefined;
      const runs = await listResearchRuns(db, { skillId, ticker, status, limit, includeAutomaticNews });
      return json({ runs });
    }

    if (path === "/admin/research/runs" && request.method === "POST") {
      const body = await readJsonBody(request);
      if (!isResearchSkillId(body.skillId)) return json({ error: "无效的研究类型。" }, 400);
      const ticker = typeof body.ticker === "string" ? normalizeTicker(body.ticker) : "";
      if (!ticker) return json({ error: "请提供有效的公司代码。" }, 400);
      const accessionNumber = body.skillId === "earnings" && typeof body.accessionNumber === "string" && body.accessionNumber.trim()
        ? body.accessionNumber.trim()
        : null;
      const objective = typeof body.objective === "string" ? body.objective.trim().slice(0, 4000) : undefined;
      let news;
      if (body.skillId === "news") {
        if (body.pauseForPlanApproval === true) return json({ error: "新闻调研直接执行，无需确认计划。" }, 400);
        if (!body.news || typeof body.news !== "object" || Array.isArray(body.news)) {
          return json({ error: "请提供新闻标题、原文链接和发布时间。" }, 400);
        }
        try {
          news = parseNewsLead(ticker, { ticker, ...body.news });
        } catch {
          return json({ error: "请检查标的、新闻标题、公开 HTTPS 链接和发布时间。" }, 400);
        }
      }
      const referenceInputs = news ? [] : sanitizeReferences(body.referenceInputs);
      const pauseForPlanApproval = body.pauseForPlanApproval === true;
      const result = await launchResearchRun(aiEnv, {
        skillId: body.skillId,
        ticker,
        accessionNumber,
        triggerMode: "admin",
        pauseForPlanApproval,
        objective,
        referenceInputs,
        news,
      });
      return json({ ok: true, run: result.run, reused: Boolean(result.reused) }, result.reused ? 200 : 202);
    }

    const runMatch = /^\/admin\/research\/runs\/([A-Za-z0-9._:-]{1,128})$/.exec(path);
    if (runMatch && request.method === "GET") {
      const runId = runMatch[1]!;
      const afterSeq = Math.max(0, Number(url.searchParams.get("afterSeq")) || 0);
      const detail = await getResearchRunDetail(db, runId, afterSeq);
      if (!detail || !canAccess(detail.run)) return json({ error: "研究任务不存在。" }, 404);
      if (detail.run.status === "running") {
        const stub = await getResearchAgentStub(env, runId).catch(() => null);
        await stub?.reportState().catch(() => undefined);
      }
      if (detail.run.skillId === "news" && detail.run.status === "completed") {
        return json({ ...detail, newsResult: await readNewsResult(db, runId) });
      }
      return json(detail);
    }

    const actionMatch = /^\/admin\/research\/runs\/([A-Za-z0-9._:-]{1,128})\/(plan|start|cancel|retry|steer)$/.exec(path);
    if (actionMatch && request.method === (actionMatch[2] === "plan" ? "PATCH" : "POST")) {
      const runId = actionMatch[1]!;
      const action = actionMatch[2]!;
      const run = await getResearchRun(db, runId);
      if (!run || !canAccess(run)) return json({ error: "研究任务不存在。" }, 404);
      if (
        action === "retry"
        && (run.status === "planning" || run.status === "awaiting_plan_approval" || run.status === "running" || run.status === "writing")
      ) {
        return json({ error: "当前研究任务仍在进行中，请先等待完成或取消后再重试。" }, 409);
      }
      if (run.skillId === "news") {
        if (action === "start") return json({ error: "新闻调研无需确认计划。" }, 409);
        if (action === "steer") return json({ error: "新闻调研不支持运行中补充指令。" }, 409);
        if (action === "retry" && run.status !== "failed" && run.status !== "cancelled") {
          return json({ error: "只有已失败或已取消的新闻调研可以重试。" }, 409);
        }
        if (action === "cancel" && (run.status === "completed" || run.status === "failed" || run.status === "cancelled")) {
          return json({ error: "新闻调研已结束。" }, 409);
        }
      }

      if (action === "plan") {
        const stub = await getResearchAgentStub(env, runId);
        if (!stub) return json({ error: "研究引擎未配置。" }, 503);
        const body = await readJsonBody(request);
        const expectedPlanRevision =
          typeof body.expectedPlanRevision === "number" && Number.isInteger(body.expectedPlanRevision)
            ? body.expectedPlanRevision
            : undefined;
        const res = await stub.updatePlan(body, expectedPlanRevision);
        if (!res.ok) return json({ error: res.error || "更新研究计划失败。", conflict: Boolean(res.conflict) }, 409);
        return json({ ok: true, plan: res.plan, planRevision: res.planRevision });
      }

      if (action === "start") {
        const stub = await getResearchAgentStub(env, runId);
        if (!stub) return json({ error: "研究引擎未配置。" }, 503);
        const body = await readJsonBody(request);
        const expectedPlanRevision =
          typeof body.expectedPlanRevision === "number" && Number.isInteger(body.expectedPlanRevision)
            ? body.expectedPlanRevision
            : undefined;
        const res = await stub.confirmAndStart(expectedPlanRevision);
        if (!res.ok) return json({ error: res.error || "启动研究失败。", conflict: Boolean(res.conflict) }, 409);
        return json({ ok: true, run: await getResearchRun(db, runId) }, 202);
      }

      if (action === "cancel") {
        const stub = await getResearchAgentStub(env, runId);
        if (!stub) return json({ error: "研究引擎未配置。" }, 503);
        if (!(await stub.cancel()).ok) return json({ error: "任务已结束或正在提交发布，无法取消。" }, 409);
        return json({ ok: true, run: await getResearchRun(db, runId) });
      }

      if (action === "steer") {
        if (run.status !== "running") return json({ error: "仅在研究执行中可以发送补充指令。" }, 409);
        const body = await readJsonBody(request);
        const instruction = typeof body.instruction === "string" ? body.instruction.trim() : "";
        if (!instruction || instruction.length > 2_000) {
          return json({ error: "补充指令需为 1 至 2000 字。" }, 400);
        }
        const stub = await getResearchAgentStub(env, runId);
        if (!stub) return json({ error: "研究引擎未配置。" }, 503);
        const res = await stub.steer(instruction);
        if (!res.ok) return json({ error: res.error || "发送补充指令失败。" }, 409);
        return json({ ok: true });
      }

      if (action === "retry") {
        const launched = await launchResearchRun(aiEnv, {
          skillId: run.skillId,
          ticker: run.ticker,
          accessionNumber: run.skillId === "earnings" ? run.accessionNumber : null,
          triggerMode: "admin",
          pauseForPlanApproval: false,
          objective: run.objective,
          referenceInputs: run.referenceInputs,
          sourceFingerprint: run.sourceFingerprint,
          // An operator retry is a standalone manual check and must not expose the monitoring run.
          parentRunId: isAutomaticNews(run) ? null : run.runId,
        });
        return json({ ok: true, run: launched.run, reused: Boolean(launched.reused) }, 202);
      }
    }

    const pubMatch = /^\/admin\/research\/publications\/([A-Za-z0-9._:-]{1,128})$/.exec(path);
    if (pubMatch && request.method === "GET") {
      const versionRaw = url.searchParams.get("version");
      const versionNumber = versionRaw && /^[1-9]\d{0,5}$/.test(versionRaw) ? Number(versionRaw) : undefined;
      const publication = await readPublishedResearch(env, pubMatch[1]!, versionNumber);
      if (!publication) return json({ error: "报告不存在。" }, 404);
      return json(publication.valuation ? await presentValuation(db,publication,new Date(),true) : publication);
    }

    return json({ error: "Not found" }, 404);
  } catch (error) {
    if (error instanceof EarningsInputError) return json({ error: error.message }, 409);
    if (error instanceof SyntaxError) return json({ error: "请求参数格式无效。" }, 400);
    return json({ error: error instanceof Error ? error.message : String(error) }, 500);
  }
}
