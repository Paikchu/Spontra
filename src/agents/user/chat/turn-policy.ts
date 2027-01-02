import type { GuardVerdict } from "./contract.ts";

export type TurnProfile =
  | "chat_full"
  | "chat_visual_readonly"
  | "chat_task_only"
  | "proactive_briefing_readonly";

export const VISUAL_READ_TOOLS: ReadonlySet<string> = new Set([
  "get_portfolio_snapshot",
  "read_company_research",
  "read_sec_filing",
  "read_research_report",
  "read_macro_monitor",
  "manage_risk_guardrails",
  "simulate_position_change",
  "web_search",
  "web_fetch",
]);

export const TASK_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "manage_scheduled_task",
  "read_macro_monitor",
  "read_company_research",
  "read_sec_filing",
]);

export const PROACTIVE_BRIEFING_TOOLS: ReadonlySet<string> = new Set([
  "get_portfolio_snapshot",
  "read_company_research",
  "read_macro_monitor",
]);

export function resolveTurnProfile(input: {
  kind: "user-chat" | "user-briefing";
  compose?: boolean;
  textOnly?: boolean;
  taskAction?: GuardVerdict["taskAction"];
}): TurnProfile {
  if (input.kind === "user-briefing") return "proactive_briefing_readonly";
  if (input.taskAction) return "chat_task_only";
  if (input.compose && !input.textOnly) return "chat_visual_readonly";
  return "chat_full";
}

export function allowedToolNamesForProfile(profile: TurnProfile): ReadonlySet<string> | null {
  switch (profile) {
    case "chat_full":
      return null;
    case "chat_visual_readonly":
      return VISUAL_READ_TOOLS;
    case "chat_task_only":
      return TASK_ONLY_TOOLS;
    case "proactive_briefing_readonly":
      return PROACTIVE_BRIEFING_TOOLS;
  }
}

export type TurnPolicyContext = {
  profile: TurnProfile;
  taskAction?: GuardVerdict["taskAction"];
};

export type ToolAuthResult =
  | { ok: true; args: unknown }
  | { ok: false; message: string; silentDrop?: boolean };

function stripObjectKeys(rawArgs: unknown, keys: readonly string[]): unknown {
  if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) return rawArgs;
  const copy: Record<string, unknown> = { ...(rawArgs as Record<string, unknown>) };
  for (const key of keys) delete copy[key];
  return copy;
}

/**
 * Execution-layer fail-closed tool authorization.
 * When `policy` is null (e.g., after an unexpected DO eviction without a persisted active turn),
 * defaults strictly to read-only proactive scope and blocks all writes, cards, and web tools.
 */
export function authorizeToolCall(
  policy: TurnPolicyContext | null,
  toolName: string,
  rawArgs: unknown,
): ToolAuthResult {
  const effectiveProfile: TurnProfile = policy?.profile ?? "proactive_briefing_readonly";

  if (effectiveProfile === "proactive_briefing_readonly") {
    if (!PROACTIVE_BRIEFING_TOOLS.has(toolName)) {
      return {
        ok: false,
        message: "当前只读简报上下文禁止修改设置、创建任务、发送交互卡片或联网检索。",
      };
    }
    if (toolName === "get_portfolio_snapshot") {
      return { ok: true, args: stripObjectKeys(rawArgs, ["forceRefresh"]) };
    }
    if (toolName === "read_macro_monitor") {
      return { ok: true, args: stripObjectKeys(rawArgs, ["emitSignalCard", "emitCard"]) };
    }
    return { ok: true, args: rawArgs };
  }

  if (effectiveProfile === "chat_task_only") {
    if (!TASK_ONLY_TOOLS.has(toolName)) {
      return {
        ok: false,
        message: "本轮只管理定时任务，请调用 manage_scheduled_task。",
      };
    }
    if (toolName === "manage_scheduled_task") {
      const op = (rawArgs as { operation?: unknown } | null)?.operation;
      if (op !== "list" && op !== policy?.taskAction) {
        return {
          ok: false,
          message: "只能按用户本轮明确提出的要求管理定时任务。",
        };
      }
    }
    if (toolName === "read_macro_monitor") {
      return { ok: true, args: stripObjectKeys(rawArgs, ["emitSignalCard", "emitCard"]) };
    }
    return { ok: true, args: rawArgs };
  }

  if (effectiveProfile === "chat_visual_readonly") {
    if (toolName === "attach_report_card") {
      return { ok: false, message: "图表分析仅允许读取数据和试算。", silentDrop: true };
    }
    if (!VISUAL_READ_TOOLS.has(toolName)) {
      return { ok: false, message: "图表分析仅允许读取数据和试算。" };
    }
    if (
      toolName === "manage_risk_guardrails"
      && (rawArgs as { operation?: unknown } | null)?.operation !== "list"
    ) {
      return { ok: false, message: "图表分析仅允许读取数据和试算。" };
    }
    return { ok: true, args: rawArgs };
  }

  // chat_full: allow all tools, except mutating scheduled tasks still requires explicit taskAction turn.
  if (toolName === "manage_scheduled_task") {
    const op = (rawArgs as { operation?: unknown } | null)?.operation;
    if (op !== "list") {
      return {
        ok: false,
        message: "只能按用户本轮明确提出的要求管理定时任务。",
      };
    }
  }
  return { ok: true, args: rawArgs };
}

export type PersistedActiveTurnRow = {
  operation_id: string;
  pi_operation_id: string;
  kind: "user-chat" | "user-briefing";
  turn_profile: TurnProfile;
  provider_id: string;
  model: string;
  effort: string;
  task_action: string | null;
  task_receipt: string | null;
  task_error: string | null;
  text_only: number;
  show_simulation: number;
  compose: number;
  user_prompt: string;
  investment_style: string;
  cards_json: string;
  pending_simulation_json: string | null;
  visual_sources_json: string;
  visual_id: string | null;
  tool_steps_json: string;
  tools_invoked_json: string;
  entry_data_json: string | null;
  status: string;
  created_at: number;
  updated_at: number;
};

export function ensureActiveTurnTables(sql: SqlStorage): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS user_active_turns (
    operation_id TEXT PRIMARY KEY,
    pi_operation_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    turn_profile TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    model TEXT NOT NULL,
    effort TEXT NOT NULL,
    task_action TEXT,
    task_receipt TEXT,
    task_error TEXT,
    text_only INTEGER NOT NULL DEFAULT 0,
    show_simulation INTEGER NOT NULL DEFAULT 0,
    compose INTEGER NOT NULL DEFAULT 0,
    user_prompt TEXT NOT NULL DEFAULT '',
    investment_style TEXT NOT NULL DEFAULT '',
    cards_json TEXT NOT NULL DEFAULT '[]',
    pending_simulation_json TEXT,
    visual_sources_json TEXT NOT NULL DEFAULT '[]',
    visual_id TEXT,
    tool_steps_json TEXT NOT NULL DEFAULT '[]',
    tools_invoked_json TEXT NOT NULL DEFAULT '[]',
    entry_data_json TEXT,
    status TEXT NOT NULL DEFAULT 'running',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`);
  sql.exec(`CREATE TABLE IF NOT EXISTS user_turn_research_receipts (
    operation_id TEXT NOT NULL,
    call_id TEXT NOT NULL,
    receipt TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (operation_id, call_id, receipt)
  )`);
}

export function upsertActiveTurn(sql: SqlStorage, row: PersistedActiveTurnRow): void {
  sql.exec(
    `INSERT OR REPLACE INTO user_active_turns (
      operation_id, pi_operation_id, kind, turn_profile, provider_id, model, effort,
      task_action, task_receipt, task_error, text_only, show_simulation, compose,
      user_prompt, investment_style, cards_json, pending_simulation_json,
      visual_sources_json, visual_id, tool_steps_json, tools_invoked_json,
      entry_data_json, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    row.operation_id,
    row.pi_operation_id,
    row.kind,
    row.turn_profile,
    row.provider_id,
    row.model,
    row.effort,
    row.task_action,
    row.task_receipt,
    row.task_error,
    row.text_only,
    row.show_simulation,
    row.compose,
    row.user_prompt,
    row.investment_style,
    row.cards_json,
    row.pending_simulation_json,
    row.visual_sources_json,
    row.visual_id,
    row.tool_steps_json,
    row.tools_invoked_json,
    row.entry_data_json,
    row.status,
    row.created_at,
    row.updated_at,
  );
}

export function loadActiveTurn(sql: SqlStorage, operationId: string): PersistedActiveTurnRow | null {
  return (
    sql
      .exec<PersistedActiveTurnRow>(
        "SELECT * FROM user_active_turns WHERE operation_id = ? AND status = 'running' LIMIT 1",
        operationId,
      )
      .toArray()[0] ?? null
  );
}

export function deleteActiveTurnAndReceipts(sql: SqlStorage, operationId: string): void {
  sql.exec("DELETE FROM user_turn_research_receipts WHERE operation_id = ?", operationId);
  sql.exec("DELETE FROM user_active_turns WHERE operation_id = ?", operationId);
}

export function pruneStaleActiveTurns(sql: SqlStorage, cutoffMs: number): void {
  sql.exec("DELETE FROM user_turn_research_receipts WHERE created_at < ?", cutoffMs);
  sql.exec("DELETE FROM user_active_turns WHERE created_at < ?", cutoffMs);
}
