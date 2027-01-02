import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, it } from "node:test";
import type { Message } from "@earendil-works/pi-ai";
import {
  allowedToolNamesForProfile,
  authorizeToolCall,
  deleteActiveTurnAndReceipts,
  ensureActiveTurnTables,
  loadActiveTurn,
  resolveTurnProfile,
  upsertActiveTurn,
} from "./turn-policy.ts";
import { TurnResearchContext } from "./research-context.ts";

function makeSql(db: DatabaseSync): SqlStorage {
  return {
    exec(query: string, ...params: SQLInputValue[]) {
      const trimmed = query.trim().toUpperCase();
      if (trimmed.startsWith("SELECT") || trimmed.startsWith("PRAGMA")) {
        return { toArray: () => db.prepare(query).all(...params) };
      }
      db.prepare(query).run(...params);
      return { toArray: () => [] };
    },
  } as unknown as SqlStorage;
}

describe("UserAgent TurnProfile authorization (#02)", () => {
  it("resolves exact TurnProfiles and exposes strict allowlists", () => {
    assert.equal(resolveTurnProfile({ kind: "user-briefing" }), "proactive_briefing_readonly");
    assert.equal(resolveTurnProfile({ kind: "user-chat", taskAction: "pause" }), "chat_task_only");
    assert.equal(resolveTurnProfile({ kind: "user-chat", compose: true }), "chat_visual_readonly");
    assert.equal(resolveTurnProfile({ kind: "user-chat", compose: true, textOnly: true }), "chat_full");
    assert.equal(resolveTurnProfile({ kind: "user-chat" }), "chat_full");

    assert.deepEqual(
      [...(allowedToolNamesForProfile("proactive_briefing_readonly") ?? [])].sort(),
      ["get_portfolio_snapshot", "read_company_research", "read_macro_monitor"],
    );
    assert.deepEqual(
      [...(allowedToolNamesForProfile("chat_task_only") ?? [])].sort(),
      ["manage_scheduled_task", "read_company_research", "read_macro_monitor", "read_sec_filing"],
    );
    assert.equal(allowedToolNamesForProfile("chat_full"), null);
  });

  it("blocks all mutating, card, and web tools in proactive_briefing_readonly and fail-closed null policy", () => {
    const blockedTools = [
      "manage_risk_guardrails",
      "save_investment_profile",
      "manage_watchlist",
      "manage_scheduled_task",
      "present_onboarding_choices",
      "prompt_brokerage_connection",
      "attach_report_card",
      "simulate_position_change",
      "web_search",
      "web_fetch",
    ];
    for (const policy of [{ profile: "proactive_briefing_readonly" as const }, null]) {
      for (const tool of blockedTools) {
        const res = authorizeToolCall(policy, tool, { operation: "apply" });
        assert.equal(res.ok, false, `${tool} must be blocked under ${policy ? policy.profile : "null"}`);
      }
      const snap = authorizeToolCall(policy, "get_portfolio_snapshot", { forceRefresh: true, positionOffset: 0 });
      assert.equal(snap.ok, true);
      assert.deepEqual(snap.args, { positionOffset: 0 });

      const macro = authorizeToolCall(policy, "read_macro_monitor", { focus: "yield_curve", emitSignalCard: true });
      assert.equal(macro.ok, true);
      assert.deepEqual(macro.args, { focus: "yield_curve" });
    }
  });

  it("enforces taskAction exact match and blocks interactive safe cards in chat_task_only", () => {
    const policy = { profile: "chat_task_only" as const, taskAction: "pause" as const };
    assert.equal(authorizeToolCall(policy, "manage_scheduled_task", { operation: "list" }).ok, true);
    assert.equal(authorizeToolCall(policy, "manage_scheduled_task", { operation: "pause" }).ok, true);
    assert.equal(authorizeToolCall(policy, "manage_scheduled_task", { operation: "create" }).ok, false);
    assert.equal(authorizeToolCall(policy, "present_onboarding_choices", { step: "style" }).ok, false);
    assert.equal(authorizeToolCall(policy, "prompt_brokerage_connection", {}).ok, false);
    assert.equal(authorizeToolCall(policy, "web_search", { query: "NVDA" }).ok, false);
  });

  it("blocks guardrail writes in chat_visual_readonly and unrequested task mutations in chat_full", () => {
    const visual = { profile: "chat_visual_readonly" as const };
    assert.equal(authorizeToolCall(visual, "manage_risk_guardrails", { operation: "list" }).ok, true);
    for (const op of ["apply", "propose", "delete"]) {
      assert.equal(authorizeToolCall(visual, "manage_risk_guardrails", { operation: op }).ok, false);
    }
    const card = authorizeToolCall(visual, "attach_report_card", {});
    assert.equal(card.ok, false);
    assert.equal(card.silentDrop, true);

    const full = { profile: "chat_full" as const };
    assert.equal(authorizeToolCall(full, "manage_scheduled_task", { operation: "list" }).ok, true);
    assert.equal(authorizeToolCall(full, "manage_scheduled_task", { operation: "create" }).ok, false);
    assert.equal(authorizeToolCall(full, "manage_risk_guardrails", { operation: "apply" }).ok, true);
  });
});

describe("SQLite-backed TurnResearchContext & active turn persistence (#07)", () => {
  it("restores receipts across DO eviction within the same turn but never leaks into the next turn", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const sql = makeSql(db);
      ensureActiveTurnTables(sql);
      upsertActiveTurn(sql, {
        operation_id: "op_1",
        pi_operation_id: "pi_fallback_1",
        kind: "user-chat",
        turn_profile: "chat_visual_readonly",
        provider_id: "openai",
        model: "gpt-6",
        effort: "low",
        task_action: null,
        task_receipt: null,
        task_error: null,
        text_only: 0,
        show_simulation: 0,
        compose: 1,
        user_prompt: "画一下 NVDA 营收趋势",
        investment_style: "",
        cards_json: "[]",
        pending_simulation_json: null,
        visual_sources_json: "[]",
        visual_id: "viz_1",
        tool_steps_json: "[]",
        tools_invoked_json: "[]",
        entry_data_json: null,
        status: "running",
        created_at: 1000,
        updated_at: 1000,
      });

      const beforeEviction = new TurnResearchContext({ sql, operationId: "op_1" });
      const receiptJson = beforeEviction.record("read_sec_filing", "call_1", "EXACT_FILING_EXCERPT_123");
      const msg: Message = {
        role: "toolResult",
        toolCallId: "call_1",
        toolName: "read_sec_filing",
        content: [{ type: "text", text: receiptJson }],
        isError: false,
        timestamp: 1000,
      };

      // Simulate DO eviction: fresh TurnResearchContext instance bound to same operationId.
      assert.equal(loadActiveTurn(sql, "op_1")?.pi_operation_id, "pi_fallback_1");
      const afterEvictionSameTurn = new TurnResearchContext({ sql, operationId: "op_1" });
      const restored = afterEvictionSameTurn.restore([msg]);
      const restoredPart = (restored[0] as typeof msg).content[0];
      assert.equal(restoredPart?.type === "text" ? restoredPart.text : "", "EXACT_FILING_EXCERPT_123");

      // Next turn must never see op_1's excerpt.
      const nextTurn = new TurnResearchContext({ sql, operationId: "op_2" });
      const omitted = nextTurn.restore([msg]);
      const omittedPart = (omitted[0] as typeof msg).content[0];
      assert.match(omittedPart?.type === "text" ? omittedPart.text : "", /已省略/);

      // Cleanup deletes active turn and all receipts.
      deleteActiveTurnAndReceipts(sql, "op_1");
      assert.equal(loadActiveTurn(sql, "op_1"), null);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM user_turn_research_receipts").get()?.n, 0);
    } finally {
      db.close();
    }
  });
});
