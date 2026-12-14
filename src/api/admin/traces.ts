import { authenticateAdmin } from "./auth.ts";
import { json } from "./http.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { filingSessions } from "../../ai/durable-runs/binding.ts";
import { AiRunStore } from "../../ai/runs/store.ts";
import { readBusinessTreeResponse } from "../../agents/company/business/reader.ts";
import {
  auxCallsFromUsageRows,
  buildArticleTrace,
  emptyUsage,
  isBusinessGuideTraceMerged,
  mergeBusinessGuideOverviewTrace,
  normalizeUsage,
  readStoredArticleTrace,
  type AiUsageTraceRow,
} from "../../ai/runs/article-trace.ts";
import { ensureTraceGuidance } from "./trace-guidance-reconstruct.ts";
import type {
  ArticleTraceApiResponse,
  ArticleTraceKind,
  TraceStep,
  TraceToolCall,
} from "../../ai/runs/article-trace-contract.ts";

const ALLOWED_KINDS = new Set<ArticleTraceKind>([
  "filing-report",
  "valuation",
  "business-guide-doc",
  "business-guide-overview",
  "business-tree",
]);
const TICKER_RE = /^[A-Z][A-Z0-9.-]{0,11}$/;
const KEY_RE = /^[A-Za-z0-9._:-]{1,160}$/;
const VERSION_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const ACCESSION_RE = /^\d{10}-\d{2}-\d{6}$/;
const RUN_ID_RE = /^[A-Za-z0-9._:-]{1,160}$/;

type TraceIndexRow = {
  trace_id: string;
  r2_key: string;
};

type FilingRunSummaryRow = {
  run_id: string;
  ticker: string;
  accession_number: string;
  profile: string;
  status: string;
  settled_by: string | null;
  started_at: string | null;
  ended_at: string;
  turns: number;
  review_rounds: number;
  render_rounds: number;
  sections_read: number;
  chars_read: number;
  compactions: number;
  blocks: number;
  degraded: string;
};

type FilingRunTurnRow = {
  turn: number;
  action: string;
  input: string;
  failed: number;
  at: string;
};

export async function handleTraceAdminRequest(request: Request, env: AnalysisEnv, now = Date.now()): Promise<Response> {
  if (!await authenticateAdmin(request, env.REPORT_ADMIN_PASSWORD, now)) {
    return json({ error: "请登录管理后台。" }, 401);
  }
  if (!env.DB) return json({ error: "数据服务暂时不可用。" }, 503);
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);

  const url = new URL(request.url);
  const cleanPath = url.pathname.replace(/\/$/, "");
  if (cleanPath !== "/admin/traces/article") {
    return json({ error: "Not found" }, 404);
  }

  const kindRaw = url.searchParams.get("kind") ?? "";
  const ticker = (url.searchParams.get("ticker") ?? "").trim().toUpperCase();
  const key = (url.searchParams.get("key") ?? "").trim();
  const version = url.searchParams.get("version")?.trim() || null;
  const accession = url.searchParams.get("accession")?.trim() || null;
  const runId = url.searchParams.get("runId")?.trim() || null;

  if (!ALLOWED_KINDS.has(kindRaw as ArticleTraceKind) || !TICKER_RE.test(ticker) || !KEY_RE.test(key)) {
    return json({ error: "分析链路查询参数无效。" }, 400);
  }
  if (version && !VERSION_RE.test(version)) {
    return json({ error: "版本参数无效。" }, 400);
  }
  if (accession && !ACCESSION_RE.test(accession)) {
    return json({ error: "文件编号无效。" }, 400);
  }
  if (runId && !RUN_ID_RE.test(runId)) {
    return json({ error: "运行标识无效。" }, 400);
  }
  const kind = kindRaw as ArticleTraceKind;

  try {
    // Tier 1: Stored trace index in D1 + full trace JSON in R2.
    const row = await lookupStoredTrace(env.DB, kind, ticker, key, version, accession, runId);
    if (row) {
      let stored = await readStoredArticleTrace(env, row.r2_key);
      if (stored && kind === "business-guide-overview" && stored.childTraces?.length && !isBusinessGuideTraceMerged(stored)) {
        const childIds = stored.childTraces.map(c => c.traceId).filter(Boolean);
        if (childIds.length) {
          type ChildTraceRow = { trace_id: string; subject_label: string | null; r2_key: string };
          const childRows = (await env.DB.prepare(
            `SELECT trace_id, subject_label, r2_key FROM agent_article_traces WHERE trace_id IN (SELECT value FROM json_each(?))`,
          ).bind(JSON.stringify(childIds)).all<ChildTraceRow>().catch(() => ({ results: [] as ChildTraceRow[] }))).results;
          const byId = new Map(childRows.map(r => [r.trace_id, r]));
          const loadedChildren = (await Promise.all(childIds.map(async id => {
            const childRow = byId.get(id);
            const doc = childRow?.r2_key ? await readStoredArticleTrace(env, childRow.r2_key) : null;
            return doc ? { label: childRow?.subject_label ?? doc.summary.subjectLabel ?? doc.summary.articleKey, doc } : null;
          }))).filter((x): x is NonNullable<typeof x> => x !== null);
          loadedChildren.sort((a, b) => Date.parse(a.doc.summary.startedAt) - Date.parse(b.doc.summary.startedAt));
          if (loadedChildren.length) {
            stored = mergeBusinessGuideOverviewTrace(stored, loadedChildren);
          }
        }
      }
      if (stored) {
        return json(
          { available: true, trace: ensureTraceGuidance(stored) } satisfies ArticleTraceApiResponse,
          200,
          { "cache-control": "private, no-cache" },
        );
      }
    }

    // Tier 2: Reconstruct from legacy tables when available.
    if (kind === "filing-report") {
      const legacy = await buildLegacyFilingTrace(env, ticker, key, version, accession);
      if (legacy) {
        return json({ available: true, trace: ensureTraceGuidance(legacy) } satisfies ArticleTraceApiResponse);
      }
    } else if (kind === "business-tree") {
      const legacy = await buildLegacyBusinessTreeTrace(env, ticker);
      if (legacy) {
        return json({ available: true, trace: ensureTraceGuidance(legacy) } satisfies ArticleTraceApiResponse);
      }
    } else if (kind === "business-guide-doc" || kind === "business-guide-overview") {
      return json({
        available: false,
        reason: "legacy_untracked",
        message: "该业务地图版本生成于埋点上线前，暂未关联单篇思维链与工具明细；下次更新生成后将自动展示完整分析数据。",
      } satisfies ArticleTraceApiResponse);
    }

    return json({
      available: false,
      reason: "no_trace",
      message: kind === "valuation" && version
        ? "当前选中的估值版本暂无对应的 Agent 分析链路记录。"
        : kind === "filing-report" && version
          ? "当前选中的文章版本暂无对应的 Agent 分析链路记录。"
          : "当前文章暂无对应的 Agent 分析链路记录。",
    } satisfies ArticleTraceApiResponse);
  } catch (error) {
    console.error(JSON.stringify({
      event: "admin-traces-read",
      kind,
      ticker,
      key,
      error: error instanceof Error ? error.message : String(error),
    }));
    return json({
      available: false,
      reason: "unavailable",
      message: "分析链路读取暂时不可用，请稍后重试。",
    } satisfies ArticleTraceApiResponse, 503);
  }
}

async function lookupStoredTrace(
  db: D1Database,
  kind: ArticleTraceKind,
  ticker: string,
  key: string,
  version: string | null,
  accession: string | null,
  runId: string | null,
): Promise<TraceIndexRow | null> {
  if (runId !== null) {
    return db.prepare(`SELECT trace_id, r2_key FROM agent_article_traces
      WHERE article_kind = ? AND ticker = ? AND run_id = ?
      ORDER BY created_at DESC
      LIMIT 1`)
      .bind(kind, ticker, runId)
      .first<TraceIndexRow>()
      .catch(() => null);
  }
  if (kind === "filing-report") {
    if (version !== null) {
      return db.prepare(`SELECT trace_id, r2_key FROM agent_article_traces
        WHERE article_kind = 'filing-report' AND ticker = ? AND article_key = ? AND article_version = ?
        ORDER BY
          CASE WHEN mode != 'no-revision' THEN 0 ELSE 1 END,
          created_at DESC
        LIMIT 1`)
        .bind(ticker, key, version)
        .first<TraceIndexRow>()
        .catch(() => null);
    }
    const altKey = accession && accession !== key ? accession : key;
    return db.prepare(`SELECT trace_id, r2_key FROM agent_article_traces
      WHERE article_kind = 'filing-report' AND ticker = ? AND article_key IN (?, ?)
      ORDER BY
        CASE WHEN mode != 'no-revision' THEN 0 ELSE 1 END,
        created_at DESC
      LIMIT 1`)
      .bind(ticker, key, altKey)
      .first<TraceIndexRow>()
      .catch(() => null);
  }
  if (version !== null) {
    return db.prepare(`SELECT trace_id, r2_key FROM agent_article_traces
      WHERE article_kind = ? AND ticker = ? AND article_key = ? AND article_version = ?
      ORDER BY created_at DESC
      LIMIT 1`)
      .bind(kind, ticker, key, version)
      .first<TraceIndexRow>()
      .catch(() => null);
  }
  return db.prepare(`SELECT trace_id, r2_key FROM agent_article_traces
    WHERE article_kind = ? AND ticker = ? AND article_key = ?
    ORDER BY created_at DESC
    LIMIT 1`)
    .bind(kind, ticker, key)
    .first<TraceIndexRow>()
    .catch(() => null);
}

async function resolveLegacyFilingRunId(
  db: D1Database,
  ticker: string,
  key: string,
  version: string | null,
  accession: string | null,
): Promise<string | null> {
  const artifactId = `filing-report:${ticker}:${key}`;
  const numericVersion = version && /^\d+$/.test(version) ? Number(version) : null;
  if (numericVersion !== null) {
    const fromArtifact = await db.prepare("SELECT run_id FROM analysis_artifact_versions WHERE artifact_id = ? AND version = ? AND run_id IS NOT NULL LIMIT 1")
      .bind(artifactId, numericVersion).first<{ run_id: string }>().catch(() => null);
    return fromArtifact?.run_id ?? null;
  }

  const latestFromArtifact = await db.prepare("SELECT run_id FROM analysis_artifact_versions WHERE artifact_id = ? AND run_id IS NOT NULL ORDER BY version DESC LIMIT 1")
    .bind(artifactId).first<{ run_id: string }>().catch(() => null);
  if (latestFromArtifact?.run_id) return latestFromArtifact.run_id;

  const acc = accession ?? (ACCESSION_RE.test(key) ? key : null);
  if (!acc) return null;

  const fromSummary = await db.prepare("SELECT run_id FROM filing_run_summary WHERE ticker = ? AND accession_number = ? ORDER BY ended_at DESC LIMIT 1")
    .bind(ticker, acc).first<{ run_id: string }>().catch(() => null);
  if (fromSummary?.run_id) return fromSummary.run_id;

  const fromJobs = await db.prepare("SELECT workflow_instance_id AS run_id FROM sec_analysis_jobs WHERE ticker = ? AND accession_number = ? AND workflow_instance_id IS NOT NULL ORDER BY updated_at DESC LIMIT 1")
    .bind(ticker, acc).first<{ run_id: string }>().catch(() => null);
  return fromJobs?.run_id ?? null;
}

async function buildLegacyFilingTrace(
  env: AnalysisEnv,
  ticker: string,
  key: string,
  version: string | null,
  accession: string | null,
) {
  const db = env.DB!;
  const runId = await resolveLegacyFilingRunId(db, ticker, key, version, accession);
  if (!runId) return null;

  const [summary, usageRes, turnsRes, doReport] = await Promise.all([
    db.prepare("SELECT * FROM filing_run_summary WHERE run_id = ?").bind(runId).first<FilingRunSummaryRow>().catch(() => null),
    db.prepare(`SELECT at, stage, provider, model, reasoning, input_tokens, cached_tokens, output_tokens, reasoning_tokens, duration_ms, outcome, search_calls
      FROM ai_usage WHERE run_id = ? ORDER BY at, id`).bind(runId).all<AiUsageTraceRow>().catch(() => ({ results: [] as AiUsageTraceRow[] })),
    db.prepare("SELECT turn, action, input, failed, at FROM filing_run_turns WHERE run_id = ? ORDER BY id")
      .bind(runId).all<FilingRunTurnRow>().catch(() => ({ results: [] as FilingRunTurnRow[] })),
    filingSessions(env)?.readTrace(runId).catch(() => null) ?? Promise.resolve(null),
  ]);

  const usageRows = usageRes.results;
  const turnRows = turnsRes.results;
  const doSessions = doReport?.sessions ?? [];
  const doTurnTraces = doSessions.flatMap(s => s.turnTraces ?? []);
  const auxCalls = auxCallsFromUsageRows(usageRows, {
    excludeStages: [/^filing-t\d+$/],
    excludeModels: ["search-fetch-api"],
  });

  if (doTurnTraces.length > 0) {
    const parseJson = <T,>(raw: string | undefined, fallback: T): T => {
      if (!raw) return fallback;
      try { return JSON.parse(raw) as T; } catch { return fallback; }
    };
    const degraded = parseJson<string[]>(summary?.degraded, []);
    const doPromptContexts = doSessions.flatMap(s => s.promptContext ? [s.promptContext] : []);
    return buildArticleTrace({
      traceId: runId,
      runId,
      articleKind: "filing-report",
      ticker,
      articleKey: key,
      articleVersion: version,
      subjectLabel: accession ?? key,
      profile: summary?.profile ?? null,
      mode: null,
      status: summary?.status ?? "published",
      settledBy: summary?.settled_by ?? null,
      startedAt: summary?.started_at ?? doTurnTraces[0]?.startedAt ?? null,
      endedAt: summary?.ended_at ?? doTurnTraces.at(-1)?.endedAt ?? null,
      reviewRounds: summary?.review_rounds ?? 0,
      renderRounds: summary?.render_rounds ?? 0,
      sectionsRead: summary?.sections_read,
      charsRead: summary?.chars_read,
      blocks: summary?.blocks,
      degraded,
      fidelity: doTurnTraces.some(s => s.thinking.trim().length > 0) ? "full" : "legacy",
      ...(!doTurnTraces.some(s => s.thinking.trim().length > 0) ? {
        legacyNote: "该运行记录来源于 Durable Object 会话快照，早期版本未持久化原始思维链文本。",
      } : {}),
      ...(doPromptContexts.length ? { promptContexts: doPromptContexts } : {}),
      steps: doTurnTraces,
      auxCalls,
    });
  }

  if (!summary && !usageRows.length && !turnRows.length) return null;

  const usageByTurn = new Map<number, AiUsageTraceRow>();
  for (const u of usageRows) {
    const match = /^filing-t(\d+)$/.exec(u.stage);
    if (match) usageByTurn.set(Number(match[1]), u);
  }
  const turnsMap = new Map<number, FilingRunTurnRow[]>();
  for (const t of turnRows) {
    const list = turnsMap.get(t.turn) ?? [];
    list.push(t);
    turnsMap.set(t.turn, list);
  }
  const turnNumbers = [...new Set([...usageByTurn.keys(), ...turnsMap.keys()])].sort((a, b) => a - b);

  const steps: TraceStep[] = turnNumbers.map(turnNum => {
    const u = usageByTurn.get(turnNum);
    const calls = turnsMap.get(turnNum) ?? [];
    const trail = doSessions.flatMap(s => s.trail ?? []).filter(entry => entry.turn === turnNum);
    const tools: TraceToolCall[] = [];
    const compactions: NonNullable<TraceStep["compactions"]> = [];

    for (let i = 0; i < calls.length; i++) {
      const c = calls[i]!;
      const trailItem = trail[i];
      if (c.action === "compaction") {
        compactions.push({ reason: c.input || "context_compaction", entries: 0, at: c.at });
        continue;
      }
      if (c.action === "none" || c.action === "invalid") continue;
      tools.push({
        name: c.action,
        args: c.input,
        observation: trailItem?.observation ?? "",
        durationMs: null,
        startedAt: c.at,
        error: Boolean(c.failed),
      });
    }

    const llmMs = u ? Math.max(0, Math.round(u.duration_ms)) : 0;
    const startedAt = u?.at ?? calls[0]?.at ?? null;
    const lastCallAt = calls.at(-1)?.at ?? null;
    let totalMs = llmMs;
    if (startedAt && lastCallAt) {
      const diff = Date.parse(lastCallAt) - Date.parse(startedAt);
      if (Number.isFinite(diff) && diff > totalMs) totalMs = Math.round(diff);
    }

    return {
      step: turnNum,
      phase: u?.stage ?? `filing-t${turnNum}`,
      kind: "pi-turn",
      model: u?.model ?? null,
      provider: u?.provider ?? "deepseek",
      effort: u?.reasoning ?? null,
      startedAt,
      endedAt: lastCallAt ?? (startedAt ? new Date(Date.parse(startedAt) + llmMs).toISOString() : null),
      llmDurationMs: llmMs,
      toolDurationMs: Math.max(0, totalMs - llmMs),
      totalDurationMs: totalMs,
      stopReason: u?.outcome === "ok" ? "stop" : u?.outcome ?? null,
      usage: u ? normalizeUsage({
        inputTokens: u.input_tokens,
        cachedTokens: u.cached_tokens,
        outputTokens: u.output_tokens,
        reasoningTokens: u.reasoning_tokens,
      }) : emptyUsage(),
      thinking: "",
      thinkingUnavailableReason: "历史版本未采集原始思维链文本",
      text: trail.map(t => t.thought).filter(Boolean).join("\n"),
      tools,
      ...(compactions.length ? { compactions } : {}),
    };
  });

  const parseJson = <T,>(raw: string | undefined, fallback: T): T => {
    if (!raw) return fallback;
    try { return JSON.parse(raw) as T; } catch { return fallback; }
  };

  return buildArticleTrace({
    traceId: runId,
    runId,
    articleKind: "filing-report",
    ticker,
    articleKey: key,
    articleVersion: version,
    subjectLabel: accession ?? key,
    profile: summary?.profile ?? null,
    mode: null,
    status: summary?.status ?? "published",
    settledBy: summary?.settled_by ?? null,
    startedAt: summary?.started_at ?? steps[0]?.startedAt ?? auxCalls[0]?.startedAt ?? null,
    endedAt: summary?.ended_at ?? steps.at(-1)?.endedAt ?? auxCalls.at(-1)?.endedAt ?? null,
    reviewRounds: summary?.review_rounds ?? 0,
    renderRounds: summary?.render_rounds ?? 0,
    sectionsRead: summary?.sections_read,
    charsRead: summary?.chars_read,
    blocks: summary?.blocks,
    degraded: parseJson<string[]>(summary?.degraded, []),
    fidelity: "legacy",
    legacyNote: "历史版本不含原始思维链文本与工具单次耗时（当前展示基于已归档的模型用量与工具日志重建）。",
    steps,
    auxCalls,
  });
}

async function buildLegacyBusinessTreeTrace(env: AnalysisEnv, ticker: string) {
  const db = env.DB!;
  const [treeRes, runs] = await Promise.all([
    readBusinessTreeResponse(db, ticker, { research: true }).catch(() => null),
    new AiRunStore(db).runs("tree", ticker, 5).catch(() => []),
  ]);
  const tree = treeRes?.tree;
  if (!tree) return null;
  const run = runs.find(r => r.status === "succeeded") ?? runs[0] ?? null;
  const usageRows = run
    ? (await db.prepare(
        `SELECT at, stage, provider, model, reasoning, input_tokens, cached_tokens, output_tokens, reasoning_tokens, duration_ms, outcome, search_calls
         FROM ai_usage WHERE run_id = ? ORDER BY at, id`,
      ).bind(run.runId).all<AiUsageTraceRow>().catch(() => ({ results: [] as AiUsageTraceRow[] }))).results
    : [];

  const steps: TraceStep[] = [];
  for (const branch of tree.research ?? []) {
    const branchName = tree.branches.find(b => b.flowNodeId === branch.flowNodeId)?.name ?? branch.flowNodeId;
    for (const s of branch.steps) {
      steps.push({
        step: steps.length + 1,
        phase: branchName,
        kind: "pi-turn",
        model: tree.model,
        startedAt: null,
        endedAt: null,
        llmDurationMs: 0,
        toolDurationMs: 0,
        totalDurationMs: 0,
        usage: emptyUsage(),
        thinking: "",
        thinkingUnavailableReason: "历史版本未采集原始思维链文本",
        text: s.thought,
        tools: [{
          name: s.action,
          args: s.input,
          observation: s.observation,
          durationMs: null,
          error: false,
        }],
      });
    }
  }
  const auxCalls = auxCallsFromUsageRows(usageRows, { excludeModels: ["search-fetch-api"] });
  if (!steps.length && !auxCalls.length) return null;

  return buildArticleTrace({
    traceId: run?.runId ?? `legacy-tree:${ticker}`,
    runId: run?.runId ?? `legacy-tree:${ticker}`,
    articleKind: "business-tree",
    ticker,
    articleKey: ticker,
    articleVersion: tree.generatedAt,
    subjectLabel: `${ticker} 业务脑图`,
    profile: "business-tree",
    status: "published",
    model: tree.model,
    startedAt: run?.startedAt ?? tree.generatedAt,
    endedAt: run?.finishedAt ?? tree.generatedAt,
    blocks: tree.branches.length,
    fidelity: "legacy",
    legacyNote: "历史版本仅保留已归档的工具步骤与用量记录，不含原始思维链文本。",
    steps,
    auxCalls,
  });
}
