import { z } from "zod";
import { handleFilingShadow } from "../../agents/company/earnings/shadow.ts";
import { backfillFilingReportCard } from "../../agents/company/earnings/report-card-backfill.ts";
import { recheckFiling } from "../../agents/company/earnings/recheck.ts";
import { isSecHost, prepareOperatorSupplements } from "../../ai/computer/index.ts";
import { filingSessions } from "../../ai/durable-runs/binding.ts";
import { resumeFilingRun, startFilingRuns } from "../../agents/company/earnings/start.ts";
import type { FilingOperatorContext } from "../../agents/company/earnings/filing-spec.ts";
import type { AnalysisEnv } from "../../operations.ts";
import type { ReportAdminDetail, ReportAdminItem, ReportAdminPage, ReportAdminJob, ReportAdminRunItem } from "./types/admin.ts";
import { normalizeTicker } from "../../foundation/financials/runtime/policy.ts";
import type { PublishedSecReport, SecFilingSummary } from "../../agents/company/earnings/report-contract.ts";
import { trackedTickersFor, type SecCronEnv } from "../../core.ts";
import { D1SecRepository, SEC_ANALYSIS_JOB_LEASE_MS } from "../../agents/company/earnings/sec/d1.ts";
import { getPublicFiling } from "../../agents/company/earnings/sec/public-api.ts";

import { cleanSecAccession } from "../../agents/company/earnings/sec/sec.ts";
import { cacheKeyPrefixRange } from "../../foundation/storage/sec-cache.ts";
import { jobAnalysisVersionFor } from "../../lib/workflow-core.ts";
import { authenticateAdmin, createAdminSession, matchesAdminKey } from "./auth.ts";
import { json } from "./http.ts";

type AdminEnv = SecCronEnv & { REPORT_ADMIN_RATE_LIMIT?: { limit(options: { key: string }): Promise<{ success: boolean }> } };
const reviewKey = (ticker: string, accession: string, version: string) => `admin:review:${ticker}:${accession}:${version}`;
// Match report identity through its publication snapshot, with a fallback for older reports.
const REPORT_IDENTITY = `(json_extract(r.payload, '$.publication.filing.accessionNumber') = f.accession_number OR
  (json_extract(r.payload, '$.publication.filing.accessionNumber') IS NULL AND r.period_id IN
    (SELECT period_id FROM sec_filing_periods WHERE filing_id = f.filing_id)))`;
const REPORTS_CTE = `WITH entries AS (
  SELECT f.*, f.filing_date AS sort_date,
    (SELECT r.report_version FROM sec_published_reports r WHERE r.ticker = f.ticker AND ${REPORT_IDENTITY}
      ORDER BY r.generated_at DESC, r.rowid DESC LIMIT 1) AS version,
    (SELECT j.job_id FROM sec_analysis_jobs j WHERE j.ticker = f.ticker AND j.accession_number = f.accession_number
      ORDER BY CASE WHEN j.status IN ('queued','running') AND j.updated_at >= ? THEN 0 ELSE 1 END, j.updated_at DESC LIMIT 1) AS job_id
  FROM sec_filings f
  WHERE f.form IN ('10-K','10-K/A','10-Q','10-Q/A','20-F','20-F/A','8-K','8-K/A','6-K','6-K/A')
), hydrated AS (
  SELECT f.ticker, f.accession_number AS accessionNumber, f.form, f.report_date AS reportDate,
    f.filing_date AS filingDate, f.sort_date AS sortDate, f.version AS reportVersion,
    COALESCE(json_extract(r.payload, '$.publication.filing.companyName'),
      json_extract(c.payload, '$.company.name'), f.ticker) AS companyName,
    r.generated_at AS generatedAt, COALESCE(j.updated_at, r.generated_at, f.filing_date) AS updatedAt,
    j.current_stage AS stage, j.error_code AS errorCode, j.workflow_instance_id AS workflowInstanceId, v.fetched_at AS reviewedAt,
    CASE WHEN j.status IN ('queued','running') AND j.updated_at >= ? THEN 'processing'
      WHEN j.status = 'failed' OR (j.status IN ('queued','running') AND j.updated_at < ?) OR r.verification_status = 'failed' THEN 'failed'
      WHEN v.cache_key IS NOT NULL THEN 'reviewed'
      WHEN r.report_version IS NOT NULL OR s.payload IS NOT NULL THEN 'unreviewed' ELSE 'pending' END AS status
  FROM entries f
  LEFT JOIN sec_published_reports r ON r.ticker = f.ticker AND r.report_version = f.version AND ${REPORT_IDENTITY}
  LEFT JOIN sec_analysis_jobs j ON j.job_id = f.job_id
  LEFT JOIN sec_filing_summaries s ON s.ticker = f.ticker AND s.accession_number = f.accession_number
  LEFT JOIN sec_cache c ON c.cache_key = 'sec:filings:' || f.ticker
  LEFT JOIN sec_cache v ON v.cache_key = 'admin:review:' || f.ticker || ':' || f.accession_number || ':' || COALESCE(f.version, json_extract(s.payload, '$.generatedAt'))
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
  const reports = rows.results.slice(0, 40).map(row => ({ ...row, canRegenerate: allowed.includes(row.ticker),
    errorCode: safeError(row.errorCode) }));
  const last = reports.at(-1);
  return { reports, nextCursor: rows.results.length > 40 && last ? btoa(JSON.stringify({ date: last.sortDate, ticker: last.ticker, accession: last.accessionNumber })) : null };
}

export async function getAdminReport(env: AdminEnv, ticker: string, accession: string, version?: string): Promise<ReportAdminDetail | null> {
  const repository = new D1SecRepository(env.DB!);
  const detail = await getPublicFiling(repository, ticker, accession);
  if (!detail) return null;
  const rows = await env.DB!.prepare(`SELECT r.report_version AS reportVersion, r.generated_at AS generatedAt,
    r.verification_status AS verificationStatus, v.fetched_at AS reviewedAt
    FROM sec_published_reports r JOIN sec_filings f ON f.ticker = r.ticker AND f.accession_number = ?
    LEFT JOIN sec_cache v ON v.cache_key = 'admin:review:' || r.ticker || ':' || f.accession_number || ':' || r.report_version
    WHERE r.ticker = ? AND ${REPORT_IDENTITY} ORDER BY r.generated_at DESC, r.rowid DESC LIMIT 100`)
    .bind(accession, ticker).all<{ reportVersion: string; generatedAt: string; verificationStatus: string; reviewedAt: string | null }>();
  const selected = version ? rows.results.find(row => row.reportVersion === version) : rows.results[0];
  if (version && !selected && rows.results.length) return null;
  if (selected) {
    // Fetch one body, rather than loading 100 potentially large research reports into memory.
    const saved = await env.DB!.prepare(`SELECT r.payload FROM sec_published_reports r
      JOIN sec_filings f ON f.ticker = r.ticker AND f.accession_number = ?
      WHERE r.ticker = ? AND r.report_version = ? AND ${REPORT_IDENTITY} LIMIT 1`)
      .bind(accession, ticker, selected.reportVersion).first<{ payload: string }>();
    if (!saved) return null;
    const report = JSON.parse(saved.payload) as PublishedSecReport;
    detail.filing.analysis = report;
    detail.filing.reportVersion = report.reportVersion;
    detail.filing.summary = report.publication?.summary ?? detail.filing.summary;
  }
  const versions = rows.results.map(row => ({ reportVersion: row.reportVersion, generatedAt: row.generatedAt, verificationStatus: row.verificationStatus, reviewedAt: row.reviewedAt }));
  if (version && !rows.results.length && !detail.filing.summary) return null;
  if (!rows.results.length && detail.filing.summary) {
    const [summaryStart, summaryEnd] = cacheKeyPrefixRange(`admin:summary:${ticker}:${accession}:`);
    const summaries = await env.DB!.prepare(`SELECT s.payload, s.fetched_at AS generatedAt, v.fetched_at AS reviewedAt
      FROM sec_cache s LEFT JOIN sec_cache v ON v.cache_key = 'admin:review:' || ? || ':' || ? || ':' || s.fetched_at
      WHERE s.cache_key >= ? AND s.cache_key < ? ORDER BY s.fetched_at DESC LIMIT 100`)
      .bind(ticker, accession, summaryStart, summaryEnd).all<{ payload: string; generatedAt: string; reviewedAt: string | null }>();
    const current = detail.filing.summary;
    if (version && version !== current.generatedAt) {
      const saved = summaries.results.find(row => row.generatedAt === version);
      if (!saved) return null;
      detail.filing.summary = JSON.parse(saved.payload) as SecFilingSummary;
    }
    versions.push(...summaries.results.map(row => ({ reportVersion: row.generatedAt, generatedAt: row.generatedAt, verificationStatus: "summary", reviewedAt: row.reviewedAt })));
    if (!versions.some(row => row.reportVersion === current.generatedAt)) {
      const checked = await repository.getCache(reviewKey(ticker, accession, current.generatedAt));
      versions.unshift({ reportVersion: current.generatedAt, generatedAt: current.generatedAt, verificationStatus: "summary", reviewedAt: checked?.fetchedAt ?? null });
    }
  }
  const identity = detail.filing.reportVersion ?? detail.filing.summary?.generatedAt;
  const reviewed = identity ? await repository.getCache(reviewKey(ticker, accession, identity)) : null;
  const jobs = await env.DB!.prepare(`SELECT job_id AS jobId, status, current_stage AS currentStage, attempt,
    requested_by AS requestedBy, updated_at AS updatedAt, completed_at AS completedAt, error_code AS errorCode,
    workflow_instance_id AS workflowInstanceId, error_detail AS errorDetail
    FROM sec_analysis_jobs WHERE ticker = ? AND accession_number = ? ORDER BY updated_at DESC LIMIT 30`)
    .bind(ticker, accession).all<ReportAdminJob>();
  return { filing: detail.filing, reviewedAt: reviewed?.fetchedAt ?? null, canRegenerate: trackedTickersFor(env).includes(ticker),
    versions, jobs: jobs.results.map(job => ({ ...job, errorCode: safeError(job.errorCode) })) };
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
  const shadow = /^\/admin\/reports\/([A-Z][A-Z0-9.-]{0,11})\/(\d{10}-\d{2}-\d{6})\/shadow(?:\/([A-Za-z0-9_.-]{1,200}))?(?:\/(promote|stop|checkpoint|resume|operator-complete|apply-reviewer-corrections|recover-preparation))?$/.exec(url.pathname);
  if (shadow) {
    try { return await handleFilingShadow(request, env as unknown as AnalysisEnv, shadow[1]!, shadow[2]!, shadow[3], shadow[4]); }
    catch (error) { console.error(JSON.stringify({ event: "filing-shadow", ticker: shadow[1], error: error instanceof Error ? error.message : String(error) })); return json({ error: "Shadow operation failed. Read the run status and public version before retrying; the operation outcome may be uncertain." }, 503); }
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
  const match = /^\/admin\/reports\/([^/]+)\/([^/]+)(?:\/(review|regenerate|revise|recheck|backfill-card))?$/.exec(url.pathname);
  if (!match) return json({ error: "Not found" }, 404);
  let ticker: string | null, accession: string;
  try { ticker = normalizeTicker(decodeURIComponent(match[1]!)); accession = cleanSecAccession(decodeURIComponent(match[2]!)); }
  catch { return json({ error: "报告标识无效。" }, 400); }
  if (!ticker || !accession) return json({ error: "报告标识无效。" }, 400);
  const action = match[3];
  if (request.method !== (action ? "POST" : "GET")) return json({ error: "Method not allowed" }, 405);
  try {
    if (!action) {
      const detail = await getAdminReport(env, ticker, accession, url.searchParams.get("version") ?? undefined);
      return detail ? json(detail) : json({ error: "报告不存在。" }, 404);
    }
    const repository = new D1SecRepository(env.DB);
    const filing = await repository.getPublicFiling(ticker, accession);
    if (!filing) return json({ error: "报告不存在。" }, 404);
    if (action === "review") {
      if (Number(request.headers.get("content-length") ?? 0) > 4096) return json({ error: "Request too large" }, 413);
      const body = await request.json().catch(() => null) as { version?: string } | null;
      if (typeof body?.version !== "string" || !body.version || body.version.length > 256) return json({ error: "请选择要检查的版本。" }, 400);
      const detail = await getAdminReport(env, ticker, accession, body.version);
      const identity = detail?.filing.reportVersion ?? detail?.filing.summary?.generatedAt;
      if (identity !== body.version) return json({ error: "该报告版本不存在，请刷新后重试。" }, 409);
      await repository.setCache(reviewKey(ticker, accession, identity), { version: identity, reviewedAt: new Date(now).toISOString() }, new Date(now).toISOString());
      return json({ status: "reviewed", reviewedAt: new Date(now).toISOString() });
    }
    if (action === "recheck") {
      // The published report read against its sources again, by code: no model call, no new version.
      const result = await recheckFiling(env as unknown as Parameters<typeof recheckFiling>[0], ticker, accession);
      return result ? json(result) : json({ error: "这份文件还没有已发布的报告。" }, 404);
    }
    if (action === "backfill-card") {
      const result = await backfillFilingReportCard(env as unknown as AnalysisEnv, ticker, accession);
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
