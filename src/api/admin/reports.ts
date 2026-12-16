import { z } from "zod";
import { backfillFilingReportCard } from "../../agents/company/earnings/report-card-backfill.ts";
import { recheckFiling } from "../../agents/company/earnings/recheck.ts";
import { isSecHost, prepareOperatorSupplements } from "../../ai/computer/index.ts";
import { filingSessions } from "../../ai/durable-runs/binding.ts";
import { resumeFilingRun, startFilingRuns } from "../../agents/company/earnings/start.ts";
import type { FilingOperatorContext } from "../../agents/company/earnings/filing-spec.ts";
import type { AnalysisEnv } from "../../operations.ts";
import type { ReportAdminItem, ReportAdminPage, ReportAdminRunItem } from "./types/admin.ts";
import { normalizeTicker } from "../../foundation/financials/runtime/policy.ts";
import { trackedTickersFor, type SecCronEnv } from "../../core.ts";
import { D1SecRepository, SEC_ANALYSIS_JOB_LEASE_MS } from "../../agents/company/earnings/sec/d1.ts";

import { cleanSecAccession } from "../../agents/company/earnings/sec/sec.ts";
import { jobAnalysisVersionFor } from "../../lib/workflow-core.ts";
import { authenticateAdmin, createAdminSession, matchesAdminKey } from "./auth.ts";
import { json } from "./http.ts";
import { enqueueManualFiling, resolveManualFiling } from "../../pipeline/manual-filing.ts";
import { scheduledAnalysisPauses } from "../../pipeline/scheduled-analysis.ts";
import { isPilotMaterial } from "../../foundation/filing-material/store.ts";

type AdminEnv = SecCronEnv & { REPORT_ADMIN_RATE_LIMIT?: { limit(options: { key: string }): Promise<{ success: boolean }> } };
const reportForms = "'10-K','10-K/A','10-Q','10-Q/A','20-F','20-F/A','40-F','40-F/A','8-K','8-K/A','6-K','6-K/A'";
const REPORTS_CTE = `WITH filings AS (
  SELECT ticker, accession_number, form, report_date, filing_date, 1 AS indexed FROM sec_filings
  WHERE form IN (${reportForms})
  UNION ALL
  SELECT substr(d.cache_key,length('sec:discovery:v1:')+1), json_extract(f.value,'$.accession'), json_extract(f.value,'$.form'),
         COALESCE(json_extract(f.value,'$.reportDate'),''), json_extract(f.value,'$.filingDate'), 0
  FROM sec_cache d, json_each(d.payload,'$.current') f
  WHERE d.cache_key BETWEEN 'sec:discovery:v1:' AND 'sec:discovery:v1:~'
    AND json_extract(f.value,'$.form') IN (${reportForms})
    AND NOT EXISTS (SELECT 1 FROM sec_filings s WHERE s.filing_id=json_extract(f.value,'$.accession')
      AND s.ticker=substr(d.cache_key,length('sec:discovery:v1:')+1))
), entries AS (
  SELECT f.*, f.filing_date AS sort_date,
    (SELECT j.job_id FROM sec_analysis_jobs j WHERE j.ticker = f.ticker AND j.accession_number = f.accession_number
      ORDER BY CASE WHEN j.status IN ('queued','running') AND j.updated_at >= ? THEN 0 ELSE 1 END, j.updated_at DESC LIMIT 1) AS job_id
  FROM filings f
), hydrated AS (
  SELECT f.ticker, f.accession_number AS accessionNumber, f.form,
    coalesce(json_extract(link.payload,'$.periodEnd'),json_extract(topic.payload,'$.periodEnd'),f.report_date) AS reportDate,
    CASE WHEN link.cache_key IS NOT NULL THEN 1 ELSE 0 END AS sharedReport,
    f.filing_date AS filingDate, f.sort_date AS sortDate, coalesce(json_extract(topic.payload,'$.version'),json_extract(link.payload,'$.version')) AS reportVersion, f.indexed,
    COALESCE(json_extract(c.payload, '$.company.name'),json_extract(d.payload,'$.name'), f.ticker) AS companyName,
    s.generated_at AS generatedAt, COALESCE(j.updated_at, s.generated_at, f.filing_date) AS updatedAt,
    j.current_stage AS stage, j.error_code AS errorCode, j.workflow_instance_id AS workflowInstanceId, v.fetched_at AS reviewedAt,
    CASE WHEN j.status IN ('queued','running') AND j.updated_at >= ? THEN 'processing'
      WHEN link.cache_key IS NOT NULL AND s.payload IS NOT NULL THEN CASE WHEN v.cache_key IS NOT NULL THEN 'reviewed' ELSE 'unreviewed' END
      WHEN j.status = 'failed' OR (j.status IN ('queued','running') AND j.updated_at < ?) THEN 'failed'
      WHEN v.cache_key IS NOT NULL THEN 'reviewed'
      WHEN s.payload IS NOT NULL THEN 'unreviewed' ELSE 'pending' END AS status
  FROM entries f
  LEFT JOIN sec_analysis_jobs j ON j.job_id = f.job_id
  LEFT JOIN sec_cache own ON own.cache_key='report-topic:v1:'||f.ticker||':earnings:'||f.accession_number
  LEFT JOIN sec_cache link ON link.cache_key='filing-shared:v1:'||f.ticker||':'||f.accession_number AND own.cache_key IS NULL
  LEFT JOIN sec_cache topic ON topic.cache_key=coalesce(own.cache_key,'report-topic:v1:'||f.ticker||':'||json_extract(link.payload,'$.topicId'))
  LEFT JOIN sec_filing_summaries s ON s.ticker = f.ticker AND s.accession_number = coalesce(json_extract(link.payload,'$.canonicalAccession'), f.accession_number)
  LEFT JOIN sec_cache c ON c.cache_key = 'sec:filings:' || f.ticker
  LEFT JOIN sec_cache d ON d.cache_key = 'sec:discovery:v1:' || f.ticker
  LEFT JOIN sec_cache v ON v.cache_key = 'admin:review:' || f.ticker || ':' || s.accession_number || ':' || json_extract(s.payload, '$.generatedAt')
)`;

export async function listAdminReports(env: AdminEnv, url: URL, now = Date.now()): Promise<ReportAdminPage> {
  const search = (url.searchParams.get("search") ?? "").trim().slice(0, 100);
  const status = url.searchParams.get("status") ?? "";
  const ticker = url.searchParams.get("ticker");
  if (status && !["unreviewed", "reviewed", "processing", "failed", "pending"].includes(status)) throw new Error("INVALID_QUERY");
  let cursor: { date: string; ticker: string; accession: string } | null = null;
  const raw = url.searchParams.get("cursor");
  if (raw) {
    try { cursor = JSON.parse(atob(raw)); } catch { throw new Error("INVALID_QUERY"); }
    if (!cursor || typeof cursor.date !== "string" || typeof cursor.ticker !== "string" || typeof cursor.accession !== "string" || raw.length > 512) throw new Error("INVALID_QUERY");
  }
  const lease = new Date(now - SEC_ANALYSIS_JOB_LEASE_MS).toISOString();
  const clauses: string[] = []; const args: string[] = [lease, lease, lease];
  if (search) { clauses.push("(instr(lower(ticker), lower(?)) > 0 OR instr(lower(companyName), lower(?)) > 0)"); args.push(search, search); }
  if (status) { clauses.push("status = ?"); args.push(status); }
  if (ticker) { clauses.push("ticker = ?"); args.push(ticker.toUpperCase().slice(0, 12)); }
  if (cursor) { clauses.push("(sortDate, ticker, accessionNumber) < (?, ?, ?)"); args.push(cursor.date, cursor.ticker, cursor.accession); }
  const rows = await env.DB!.prepare(`${REPORTS_CTE} SELECT * FROM hydrated ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
    ORDER BY sortDate DESC, ticker DESC, accessionNumber DESC LIMIT 41`).bind(...args).all<ReportAdminItem & { sortDate: string }>();
  const allowed = trackedTickersFor(env);
  const pauses = await scheduledAnalysisPauses(env.DB!);
  const reports = rows.results.slice(0, 40).map(row => ({ ...row, sharedReport:Boolean(row.sharedReport),reportVersion:row.reportVersion==null?null:String(row.reportVersion), canRegenerate: allowed.includes(row.ticker),
    automaticAnalysisPaused: pauses.at(row.ticker) !== null,
    errorCode: safeError(row.errorCode) }));
  const last = reports.at(-1);
  return { reports, nextCursor: rows.results.length > 40 && last ? btoa(JSON.stringify({ date: last.sortDate, ticker: last.ticker, accession: last.accessionNumber })) : null };
}

const operatorRunPayloadSchema = z.object({
  mode: z.enum(["rewrite", "revise", "evolve"]).optional(),
  guidance: z.string().trim().max(20_000).optional(),
  fetchUrls: z.array(z.string().trim().url().max(2000)).max(10).optional(),
  webSearchQueries: z.array(z.string().trim().min(1).max(300)).max(8).optional(),
  supplements: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(200),
        url: z.string().trim().max(2000).optional(),
        content: z.string().trim().min(1).max(80_000),
      }),
    )
    .max(8)
    .optional(),
});

function validateHttpsArticleUrls(urls: readonly string[]): string | null {
  for (const raw of urls) {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      return `文章链接格式无效：${raw}`;
    }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      return `文章链接必须使用安全的 https:// 地址：${raw}`;
    }
    if (isSecHost(raw)) {
      return `SEC 官方原始文件已内置在工作区，无需额外抓取：${raw}`;
    }
  }
  return null;
}

function validateSupplementUrls(supplements: ReadonlyArray<{ title: string; url?: string; content: string }>): string | null {
  for (const sup of supplements) {
    if (!sup.url) continue;
    let parsed: URL;
    try {
      parsed = new URL(sup.url);
    } catch {
      return `补充资料《${sup.title}》的来源链接格式无效`;
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return `补充资料《${sup.title}》的来源链接必须以 https:// 或 http:// 开头`;
    }
  }
  return null;
}

function parseRuntimeMode(detailJson: string | null, piUsageCount: number | null): "pi" | "legacy" | "unknown" {
  if (detailJson) {
    try {
      const parsed = JSON.parse(detailJson) as { runtimeMode?: unknown };
      if (parsed.runtimeMode === "pi") return "pi";
      return "legacy";
    } catch {
      /* fallback */
    }
  }
  if ((piUsageCount ?? 0) > 0) return "pi";
  return "unknown";
}
function safeError(code: string | null): string | null { return code && /^[A-Za-z0-9_.:-]{1,64}$/.test(code) ? code : code ? "ANALYSIS_FAILED" : null; }

export async function handleReportAdminRequest(request: Request, env: AdminEnv, now = Date.now()): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/admin/session") {
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
    if (!env.REPORT_ADMIN_PASSWORD) return json({ error: "管理员登录尚未配置。" }, 503);
    if (env.REPORT_ADMIN_RATE_LIMIT && !(await env.REPORT_ADMIN_RATE_LIMIT.limit({ key: request.headers.get("cf-connecting-ip") ?? "admin-login" })).success) return json({ error: "尝试过于频繁，请稍后重试。" }, 429);
    if (!await matchesAdminKey(request.headers.get("x-report-admin-password") ?? "", env.REPORT_ADMIN_PASSWORD)) return json({ error: "管理密码不正确。" }, 401);
    return json({ token: await createAdminSession(env.REPORT_ADMIN_PASSWORD, now) });
  }
  if (!await authenticateAdmin(request, env.REPORT_ADMIN_PASSWORD, now)) return json({ error: "请登录财报管理后台。" }, 401);
  if (!env.DB) return json({ error: "财报数据服务暂时不可用。" }, 503);
  if (url.pathname === "/admin/reports" && request.method === "GET") {
    try { return json(await listAdminReports(env, url, now)); }
    catch (error) { return json({ error: String(error).includes("INVALID_QUERY") ? "筛选条件无效。" : "报告列表暂时不可用。" }, String(error).includes("INVALID_QUERY") ? 400 : 503); }
  }
  const runListMatch = /^\/admin\/reports\/([A-Z][A-Z0-9.-]{0,11})\/(\d{10}-\d{2}-\d{6})\/runs$/.exec(url.pathname);
  if (runListMatch && request.method === "GET") {
    const [, ticker, accession] = runListMatch as unknown as [string, string, string];
    const rows = await env.DB.prepare(
      `SELECT j.workflow_instance_id AS runId, j.job_id AS jobId, j.status, j.current_stage AS currentStage,
         j.attempt, j.requested_by AS requestedBy, j.updated_at AS updatedAt, j.completed_at AS completedAt,
         j.error_code AS errorCode, j.error_detail AS errorDetail,
         s.detail AS summaryDetail,
         (SELECT MAX(u.model) FROM ai_usage u WHERE u.run_id = j.workflow_instance_id) AS model,
         (SELECT COUNT(*) FROM ai_usage u WHERE u.run_id = j.workflow_instance_id) AS calls,
         (SELECT COUNT(*) FROM ai_usage u WHERE u.run_id = j.workflow_instance_id AND u.stage LIKE 'filing-t%') AS piCalls
       FROM sec_analysis_jobs j
       LEFT JOIN filing_run_summary s ON s.run_id = j.workflow_instance_id
       WHERE j.ticker = ? AND j.accession_number = ? AND j.workflow_instance_id IS NOT NULL
       ORDER BY j.updated_at DESC
       LIMIT 30`,
    )
      .bind(ticker, accession)
      .all<{
        runId: string;
        jobId: string;
        status: string;
        currentStage: string;
        attempt: number;
        requestedBy: string;
        updatedAt: string;
        completedAt: string | null;
        errorCode: string | null;
        errorDetail: string | null;
        summaryDetail: string | null;
        model: string | null;
        calls: number;
        piCalls: number;
      }>()
      .catch(() => ({ results: [] }));
    const runs: ReportAdminRunItem[] = rows.results.map((r) => {
      const runtimeMode = parseRuntimeMode(r.summaryDetail, r.piCalls);
      const isBusy = r.status === "running" || r.status === "queued";
      return {
        runId: r.runId,
        jobId: r.jobId,
        status: r.status,
        currentStage: r.currentStage,
        attempt: Number(r.attempt) || 1,
        requestedBy: r.requestedBy,
        updatedAt: r.updatedAt,
        completedAt: r.completedAt,
        errorCode: safeError(r.errorCode),
        errorDetail: r.errorDetail ? String(r.errorDetail).slice(0, 400) : null,
        model: r.model,
        calls: Number(r.calls) || 0,
        runtimeMode,
        canResume: !isBusy && runtimeMode !== "legacy",
      };
    });
    return json({ runs });
  }
  const resumeMatch = /^\/admin\/reports\/([A-Z][A-Z0-9.-]{0,11})\/(\d{10}-\d{2}-\d{6})\/runs\/([A-Za-z0-9_-]{1,160})\/resume$/.exec(url.pathname);
  if (resumeMatch && request.method === "POST") {
    const [, ticker, accession, runId] = resumeMatch as unknown as [string, string, string, string];
    if (!trackedTickersFor(env).includes(ticker)) return json({ error: "该公司未启用 AI 财报分析。" }, 403);
    const requestId = request.headers.get("idempotency-key") ?? "";
    if (!/^[a-f0-9-]{36}$/.test(requestId)) return json({ error: "操作标识无效。" }, 400);
    if (Number(request.headers.get("content-length") ?? 0) > 262144) return json({ error: "请求内容过大（上限 256KB）。" }, 413);
    const rawBody = await request.text().catch(() => "");
    let parsedRaw: unknown = {};
    if (rawBody.trim()) {
      try { parsedRaw = JSON.parse(rawBody); }
      catch { return json({ error: "请求格式无效。" }, 400); }
    }
    const parsedPayload = operatorRunPayloadSchema.safeParse(parsedRaw);
    if (!parsedPayload.success) {
      return json({ error: `参数校验失败：${parsedPayload.error.issues[0]?.message ?? "输入无效"}` }, 400);
    }
    const data = parsedPayload.data;
    const urlErr = validateHttpsArticleUrls(data.fetchUrls ?? []);
    if (urlErr) return json({ error: urlErr }, 400);
    const supErr = validateSupplementUrls(data.supplements ?? []);
    if (supErr) return json({ error: supErr }, 400);

    const active = await env.DB.prepare(
      `SELECT job_id FROM sec_analysis_jobs WHERE ticker = ? AND accession_number = ?
       AND status IN ('running','queued') AND updated_at >= ? LIMIT 1`,
    )
      .bind(ticker, accession, new Date(now - SEC_ANALYSIS_JOB_LEASE_MS).toISOString())
      .first();
    if (active) return json({ error: "这份财报当前有正在执行的任务，请等待结束后再续跑。" }, 409);

    const lock = await env.DB.prepare(
      `INSERT INTO sec_cache (cache_key, payload, fetched_at) VALUES (?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at
       WHERE sec_cache.fetched_at < ?`,
    )
      .bind(`admin:generate-lock:${ticker}:${accession}`, JSON.stringify({ workflowId: runId, resumeId: requestId }), new Date(now).toISOString(), new Date(now - 30_000).toISOString())
      .run();
    if (!lock.meta.changes) return json({ error: "这份报告正在提交运行任务，请稍后刷新。" }, 409);

    try {
      const result = await resumeFilingRun(env as unknown as AnalysisEnv, {
        ticker,
        accession,
        runId,
        resumeId: requestId,
        guidance: data.guidance,
        fetchUrls: data.fetchUrls,
        webSearchQueries: data.webSearchQueries,
        supplements: data.supplements,
      });
      if (!result.ok) {
        const status = result.code === "not_found" ? 404 : result.code === "already_running" ? 409 : 400;
        return json({ error: result.error, code: result.code }, status);
      }
      return json(
        {
          status: "running",
          jobId: result.runId,
          runId: result.runId,
          resumeOperationId: result.resumeOperationId,
          mode: result.mode,
          model: result.model,
          provider: result.provider,
          mountedSupplements: result.mountedSupplements,
        },
        202,
      );
    } catch {
      return json({ error: "断点续跑提交失败，请确认该 runId 为新版 Pi 会话或稍后重试。" }, 503);
    }
  }
  const process = /^\/admin\/reports\/([A-Z][A-Z0-9.-]{0,11})\/(\d{10}-\d{2}-\d{6})\/runs\/([A-Za-z0-9_-]{1,160})$/.exec(url.pathname);
  if (process && request.method === "GET") {
    const [, ticker, accession, runId] = process as unknown as [string, string, string, string];
    const owned = await env.DB.prepare("SELECT 1 AS ok FROM sec_analysis_jobs WHERE ticker = ? AND accession_number = ? AND workflow_instance_id = ? LIMIT 1").bind(ticker, accession, runId).first();
    const sessions = filingSessions(env);
    if (!owned || !sessions) return json({ error: "运行记录不存在。" }, 404);
    try {
      const row = await env.DB.prepare("SELECT * FROM filing_run_summary WHERE run_id = ?").bind(runId).first<Record<string, unknown>>().catch(() => null);
      const parse = <T,>(value: unknown, fallback: T): T => { try { return JSON.parse(String(value)) as T; } catch { return fallback; } };
      const summary = row ? { status: row.status, settledBy: row.settled_by, startedAt: row.started_at, endedAt: row.ended_at, turns: row.turns, tools: parse(row.tools, {}), reviewRounds: row.review_rounds, renderRounds: row.render_rounds,
        sectionsRead: row.sections_read, charsRead: row.chars_read, compactions: row.compactions, blocks: row.blocks, degraded: parse(row.degraded, []), detail: parse(row.detail, {}) } : null;
      return json({ ...(await sessions.report(runId) as object), summary });
    }
    catch { return json({ error: "运行记录暂时不可读。" }, 503); }
  }
  const match = /^\/admin\/reports\/([^/]+)\/([^/]+)\/(regenerate|revise|recheck|backfill-card|analyze-only)$/.exec(url.pathname);
  if (!match) return json({ error: "Not found" }, 404);
  let ticker: string | null, accession: string;
  try { ticker = normalizeTicker(decodeURIComponent(match[1]!)); accession = cleanSecAccession(decodeURIComponent(match[2]!)); }
  catch { return json({ error: "报告标识无效。" }, 400); }
  if (!ticker || !accession) return json({ error: "报告标识无效。" }, 400);
  const action = match[3]!;
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    if (action === "analyze-only") {
      if (!trackedTickersFor(env).includes(ticker)) return json({ error: "该公司未启用 AI 财报分析。" }, 403);
      const requestId = request.headers.get("idempotency-key") ?? "";
      if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(requestId)) return json({ error: "操作标识无效。" }, 400);
      if (!filingSessions(env)) return json({ error: "财报分析服务暂未配置。" }, 503);
      const filing = await resolveManualFiling(env.DB,ticker,accession);
      if (!filing) return json({ error: "未找到该公司的这份 SEC 文件。" }, 404);
      if (await isPilotMaterial(env as unknown as AnalysisEnv,ticker,accession)) return json({ error: "这份文件仅供隔离验收，不可发布分析。" }, 409);
      const result = await enqueueManualFiling(env as unknown as AnalysisEnv,
        { v:1, kind:"manual-filing", ticker, accession, form:filing.form, requestId },now);
      if (result.status === "unavailable") return json({ error: "任务未能提交，请稍后重试。" },503);
      if (result.status === "active") return json({ error: "这份财报已有任务，请等待完成。" },409);
      return json(result,result.status === "complete" || result.status === "failed" ? 200 : 202);
    }
    const repository = new D1SecRepository(env.DB);
    const filing = await repository.getPublicFiling(ticker, accession);
    if (!filing) return json({ error: "报告不存在。" }, 404);
    const shared = (await repository.getCache<{canonicalAccession:string;artifactSubject:string}>("filing-shared:v1:"+ticker+":"+accession))?.payload;
    const own = (await repository.getCache<{artifactSubject:string}>("report-topic:v1:"+ticker+":earnings:"+accession))?.payload;
    if (action === "recheck") {
      // The published report read against its sources again, by code: no model call, no new version.
      const result = await recheckFiling(env as unknown as Parameters<typeof recheckFiling>[0], ticker, own?.artifactSubject??shared?.artifactSubject??accession);
      return result ? json(result) : json({ error: "这份文件还没有已发布的报告。" }, 404);
    }
    if (action === "backfill-card") {
      const result = await backfillFilingReportCard(env as unknown as AnalysisEnv, ticker, own ? accession : shared?.canonicalAccession??accession);
      return result ? json(result) : json({ error: "这份文件还没有已发布的报告。" }, 404);
    }
    if (!trackedTickersFor(env).includes(ticker)) return json({ error: "该公司未启用 AI 财报分析。" }, 403);
    const requestId = request.headers.get("idempotency-key") ?? "";
    if (!/^[a-f0-9-]{36}$/.test(requestId)) return json({ error: "操作标识无效。" }, 400);
    if (Number(request.headers.get("content-length") ?? 0) > 262144) return json({ error: "Request too large" }, 413);
    const rawBody = await request.text().catch(() => "");
    let parsedRaw: unknown = {};
    if (rawBody.trim()) {
      try { parsedRaw = JSON.parse(rawBody); }
      catch { return json({ error: "请求格式无效。" }, 400); }
    }
    const parsedOp = operatorRunPayloadSchema.safeParse(parsedRaw);
    if (!parsedOp.success) {
      return json({ error: `参数校验失败：${parsedOp.error.issues[0]?.message ?? "输入无效"}` }, 400);
    }
    const opData = parsedOp.data;
    const urlErr = validateHttpsArticleUrls(opData.fetchUrls ?? []);
    if (urlErr) return json({ error: urlErr }, 400);
    const supErr = validateSupplementUrls(opData.supplements ?? []);
    if (supErr) return json({ error: supErr }, 400);

    const requestedMode = opData.mode ?? (action === "revise" ? "revise" : "rewrite");
    const mountedSupplements = opData.supplements?.length
      ? await prepareOperatorSupplements(opData.supplements, new Date(now).toISOString())
      : [];
    const hasOperatorContext = Boolean(
      opData.guidance?.trim()
      || opData.fetchUrls?.length
      || opData.webSearchQueries?.length
      || mountedSupplements.length,
    );
    const operatorContext: FilingOperatorContext | undefined = hasOperatorContext
      ? {
          ...(opData.guidance?.trim() ? { guidance: opData.guidance.trim() } : {}),
          ...(opData.fetchUrls?.length ? { fetchUrls: opData.fetchUrls } : {}),
          ...(opData.webSearchQueries?.length ? { webSearchQueries: opData.webSearchQueries } : {}),
          ...(mountedSupplements.length
            ? {
                supplements: mountedSupplements.map((s) => ({
                  ref: s.ref,
                  title: s.title,
                  url: s.url,
                  path: s.path,
                  content: s.content,
                  addedAt: s.addedAt,
                })),
              }
            : {}),
        }
      : undefined;
    const workflowId = `filing-${ticker}-${accession}-${requestId}`;
    const jobId = `${ticker}:${accession}:${jobAnalysisVersionFor(filing.form)}:${workflowId}`;
    const existing = await env.DB.prepare("SELECT status FROM sec_analysis_jobs WHERE job_id = ?").bind(jobId).first<{ status: string }>();
    if (existing && existing.status !== "failed") return json({ status: existing.status, jobId: workflowId }, 202);
    const active = await env.DB.prepare(`SELECT job_id FROM sec_analysis_jobs WHERE ticker = ? AND accession_number = ?
      AND status IN ('running','queued') AND updated_at >= ? LIMIT 1`).bind(ticker, accession, new Date(now - SEC_ANALYSIS_JOB_LEASE_MS).toISOString()).first();
    if (active) return json({ error: "这份财报已有生成任务，请等待完成。" }, 409);
    // Atomic short lease also closes the gap between checking jobs and creating one.
    const lock = await env.DB.prepare(`INSERT INTO sec_cache (cache_key, payload, fetched_at) VALUES (?, ?, ?)
      ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at
      WHERE sec_cache.fetched_at < ?`).bind(`admin:generate-lock:${ticker}:${accession}`, JSON.stringify({ workflowId }), new Date(now).toISOString(), new Date(now - 60_000).toISOString()).run();
    if (!lock.meta.changes) return json({ error: "这份报告正在提交生成任务，请稍后刷新。" }, 409);
    try { await startFilingRuns(env as unknown as AnalysisEnv, ticker, { requestedBy: "manual", accession: accession, runId: workflowId, mode: requestedMode, operatorContext }); }
    catch { await repository.upsertAnalysisJob({ jobId, ticker, accessionNumber: accession, analysisVersion: jobAnalysisVersionFor(filing.form), status: "failed", currentStage: "queued", attempt: 1, requestedBy: "manual", workflowInstanceId: workflowId, updatedAt: new Date(now).toISOString(), errorCode: "workflow_dispatch_failed", completedAt: new Date(now).toISOString() }); return json({ error: "生成任务未能提交，请稍后重试。" }, 503); }
    return json({ status: "queued", jobId: workflowId, ticker, accessionNumber: accession }, 202);
  } catch {
    return json({ error: "财报管理服务暂时不可用，请稍后重试。" }, 503);
  }
}
