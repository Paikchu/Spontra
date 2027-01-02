import type { AssistantMessage } from "@earendil-works/pi-ai";
import { SecModelOutputError } from "../../../../ai/model-stream.ts";
import { readMeterStatus } from "../../../../ai/pi/request-budget.ts";
import type { AnalysisEnv } from "../../../../operations.ts";
import { flushOutbox } from "../../../../pipeline/outbox.ts";
import type { ResearchRunLaunchSpec, ResearchSkillConfig } from "../../contract.ts";
import { newsArticleFingerprint } from "../../news-contract.ts";
import { readVerifiedWebState, type StateRow } from "../../runtime/state-store.ts";
import { readNewsResult, saveNewsFinding } from "../../store/news.ts";
import { appendResearchStep } from "../../store/runs.ts";
import type { SourceDocument } from "../business/evidence.ts";
import type { ResearchJournal } from "../types.ts";
import { NEWS_TURNS, type NewsContext } from "./index.ts";
import { newsDraftNeedsRepair, newsFinding } from "./result.ts";

export async function resolveNewsYieldRepair(host: {
  row: StateRow;
  skill: ResearchSkillConfig;
  answer: AssistantMessage;
  lastModelError: string | null;
  sql: SqlStorage;
  db?: D1Database;
  claimRepairOnce: (key: string) => Promise<boolean>;
}): Promise<{ readonly kind: "continue"; readonly continue: string } | undefined> {
  const { row, skill, answer, lastModelError, sql, db, claimRepairOnce } = host;
  // One format repair only, using an existing physical turn and enough budget for
  // the prior context, the incomplete output and another complete conclusion.
  if (
    row.stopped
    || row.status !== "running"
    || lastModelError
    || !newsDraftNeedsRepair(answer.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"))
  ) {
    return undefined;
  }
  const meter = readMeterStatus(sql, row.run_id, skill.maxTokens);
  const usage = answer.usage;
  const nextInput = Math.max(
    meter.last,
    (usage?.input ?? 0) + (usage?.cacheRead ?? 0) + (usage?.cacheWrite ?? 0) + (usage?.output ?? 0),
  ) + 512;
  const reason =
    row.model_calls >= NEWS_TURNS || meter.calls >= NEWS_TURNS
      ? "call_limit"
      : !row.execution_started_at || Date.now() - row.execution_started_at >= skill.maxWallMs - 15_000
        ? "time"
        : skill.maxTokens - meter.spent < nextInput + 1200
          ? "token_reserve"
          : null;
  if (reason) {
    if (db) {
      await appendResearchStep(db, {
        runId: row.run_id,
        phase: "research",
        stepType: "tool_activity",
        summary: "新闻格式修复未发起：预算不足",
        detail: { reason, spent: meter.spent, physicalCalls: meter.calls, estimatedNextInput: nextInput },
      }).catch(() => undefined);
    }
    return undefined;
  }
  const repaired = await claimRepairOnce("news-output-repair:" + row.run_id);
  return repaired
    ? {
        kind: "continue",
        continue:
          "上次结论 JSON 不完整或格式有误。只用已读证据，停止调用工具，直接输出一个完整精简 JSON。摘要不超过 480 字，来源最多 5 个；未核实的事实明确保留不确定性。",
      }
    : undefined;
}

export async function finalizeNewsRun(host: {
  env: AnalysisEnv;
  row: StateRow;
  spec: ResearchRunLaunchSpec;
  reason?: string;
  reconcileOnly?: boolean;
  lastModelError: string | null;
  sql: SqlStorage;
  journal: ResearchJournal;
  readState: () => StateRow | undefined;
  readLastReply: (sessionId: string | null) => Promise<string>;
  readPriorFilingDocuments: (row: StateRow) => Promise<SourceDocument[]>;
  emitLiveState: (row?: StateRow) => void;
  scheduleRecovery: (runId: string) => Promise<string>;
  cancelSchedule: (id: string) => Promise<void>;
  setCommitting: (value: boolean) => void;
}): Promise<void> {
  const { env, row, spec, reason, reconcileOnly = false, lastModelError, sql } = host;
  const db = env.DB;
  if (!db || row.stopped || row.status === "cancelled") return;
  const elapsed = row.execution_started_at ? Math.max(0, Date.now() - row.execution_started_at) : 0;
  let recovery: string | undefined;
  try {
    recovery = await host.scheduleRecovery(row.run_id);
    let saved = await readNewsResult(db, row.run_id);
    let error = reason || "新闻调研中断，未生成结论。";
    if (!saved && !reconcileOnly && !lastModelError && row.status === "running") {
      try {
        const snapshot = host.journal.get("news-context");
        if (!snapshot || !spec.sourceFingerprint) throw new Error("新闻调研输入缺失");
        const context: NewsContext = JSON.parse(snapshot);
        if ((await newsArticleFingerprint(context.lead)) !== spec.sourceFingerprint) {
          throw new Error("新闻版本与调研任务不符");
        }
        const finding = newsFinding(
          await host.readLastReply(row.session_id),
          spec.sourceFingerprint,
          context,
          readVerifiedWebState(sql),
          await host.readPriorFilingDocuments(row),
          spec.triggerMode === "auto",
        );
        if (host.readState()?.stopped !== 0) return;
        host.setCommitting(true);
        sql.exec("UPDATE research_state SET status='writing', updated_at=? WHERE k=1", Date.now());
        host.emitLiveState(host.readState());
        await saveNewsFinding(db, spec, finding, elapsed);
      } catch (cause) {
        error =
          cause instanceof SyntaxError || (cause instanceof SecModelOutputError && cause.code === "invalid_json")
            ? "新闻结论 JSON 不完整或格式无效。"
            : "未能保存新闻调研结论，请重试。";
      }
      saved = await readNewsResult(db, row.run_id);
    }
    if (host.readState()?.stopped !== 0) return;
    const summary = saved?.summary ?? (lastModelError ? "新闻模型执行中断。" : error);
    if (!saved) {
      const at = new Date().toISOString();
      await db
        .prepare(
          `UPDATE research_runs SET status='failed', progress_summary=?, error_message=?, execution_ms=?,
           completed_at=?, updated_at=? WHERE run_id=? AND status IN ('planning','running','writing')`,
        )
        .bind(summary, summary, elapsed, at, at, row.run_id)
        .run();
    }
    sql.exec(
      "UPDATE research_state SET status=?, progress_summary=?, updated_at=? WHERE k=1",
      saved ? "completed" : "failed",
      summary,
      Date.now(),
    );
    host.emitLiveState(host.readState());
    await appendResearchStep(db, {
      runId: row.run_id,
      phase: "research",
      stepType: "status_changed",
      summary,
      detail: saved ? { verdict: saved.research.verdict, sources: saved.research.sources.length } : null,
    }).catch(() => undefined);
    await host.cancelSchedule(recovery).catch(() => undefined);
    if (saved && spec.triggerMode === "auto") await flushOutbox(env).catch(() => undefined);
  } catch (error) {
    if (!recovery) throw error;
    console.warn(JSON.stringify({ event: "news-research-reconcile", runId: row.run_id }));
  }
}
