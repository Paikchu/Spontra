import type { Message } from "@earendil-works/pi-ai";

const transientTools = new Set([
  "read_sec_filing", "read_company_research", "read_research_report", "web_search", "web_fetch",
  "get_portfolio_snapshot", "read_macro_monitor", "manage_scheduled_task",
]);

// Only a receipt enters Pi history (including compaction). Restore the actual
// excerpts for the calling turn, not the next question or a different run.
export class TurnResearchContext {
  private readonly results = new Map<string, string>();
  private readonly backing?: { sql: SqlStorage; operationId: string };

  constructor(backing?: { sql: SqlStorage; operationId: string }) {
    this.backing = backing;
  }

  record(name: string, callId: string, text: string) {
    if (!transientTools.has(name)) return text;
    const receipt = "research:" + crypto.randomUUID();
    this.results.set(callId + receipt, text);
    if (this.backing) {
      try {
        this.backing.sql.exec(
          `INSERT OR REPLACE INTO user_turn_research_receipts
           (operation_id, call_id, receipt, tool_name, content, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          this.backing.operationId,
          callId,
          receipt,
          name,
          text,
          Date.now(),
        );
      } catch {
        // Best-effort persistence when tables are absent in minimal unit tests.
      }
    }
    return JSON.stringify({ receipt, note: "资料仅供当轮核对，后续需要时请重新查询。" });
  }

  restore(messages: readonly Message[]): Message[] {
    return messages.map(m => {
      if (m.role !== "toolResult" || !transientTools.has(m.toolName)) return m;
      const part = m.content[0];
      let receipt: unknown;
      if (part?.type === "text") {
        try { receipt = JSON.parse(part.text)?.receipt; } catch { /* pre-upgrade tool results */ }
      }
      let value: string | undefined;
      if (typeof receipt === "string") {
        value = this.results.get(m.toolCallId + receipt);
        if (value === undefined && this.backing) {
          try {
            const row = this.backing.sql
              .exec<{ content: string }>(
                `SELECT content FROM user_turn_research_receipts
                 WHERE operation_id = ? AND call_id = ? AND receipt = ? LIMIT 1`,
                this.backing.operationId,
                m.toolCallId,
                receipt,
              )
              .toArray()[0];
            if (row) {
              value = row.content;
              this.results.set(m.toolCallId + receipt, value);
            }
          } catch {
            // Fall through to omitted message.
          }
        }
      }
      return { ...m, content: [{ type: "text", text: value ?? "此前的研究材料已省略，请按需重新查询。" }] };
    });
  }
}

// 仅在发送给模型时附上当轮的投资风格。避免旧版文字留在 Pi 历史中，修改或清空后仍反复带回。
export function withInvestmentStyle(messages: Message[], style: string): Message[] {
  const index = messages.findLastIndex((message) => message.role === "user");
  const user = messages[index];
  if (!user || user.role !== "user") return messages;
  const data = JSON.stringify({ investmentStyle: style }).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
  const prefix = data + "\n\n";
  const content = typeof user.content === "string"
    ? prefix + user.content
    : [{ type: "text" as const, text: prefix }, ...user.content];
  return messages.with(index, { ...user, content });
}
