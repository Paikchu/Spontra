import { getInquiryAgent, INQUIRY_TIMEOUT, type InquiryStatus, type ResearchBrief } from "../../research/reader.ts";
import { sha256 } from "../../../lib/sha256.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { ReportLinkCard } from "./contract.ts";

export function ensureInquiryLinks(sql: SqlStorage) {
  sql.exec(`CREATE TABLE IF NOT EXISTS user_inquiries (
    id TEXT PRIMARY KEY, topic TEXT NOT NULL, requested_at INTEGER NOT NULL, text_only INTEGER NOT NULL DEFAULT 0
  )`);
  const columns = sql.exec<{ name: string }>("PRAGMA table_info(user_inquiries)").toArray();
  if (!columns.some(c => c.name === "text_only")) {
    sql.exec("ALTER TABLE user_inquiries ADD COLUMN text_only INTEGER NOT NULL DEFAULT 0");
  }
}

export async function delegateResearch(
  sql: SqlStorage, env: AnalysisEnv, owner: string, messageId: string, brief: ResearchBrief, textOnly: boolean,
) {
  const id = "pr_" + (await sha256(JSON.stringify([owner, messageId]))).slice(0, 32);
  const now = Date.now();
  if (env.SEC_AI_ENABLED === "false" || !env.RESEARCH_AGENTS) throw new Error("深度研究暂不可用。");
  const active = sql.exec(`SELECT id FROM user_inquiries WHERE id<>? AND requested_at>? LIMIT 2`,
    id, now - INQUIRY_TIMEOUT).toArray();
  if (active.length >= 2) throw new Error("已有两份研究正在进行，请稍后再试。");
  sql.exec("INSERT OR IGNORE INTO user_inquiries(id,topic,requested_at,text_only) VALUES(?,?,?,?)",
    id, brief.topic, now, Number(textOnly));
  try {
    const agent = await getInquiryAgent(env, id);
    await agent.startInquiry({ ...brief, id, owner, asOf: new Date(now).toISOString() });
  } catch {
    // Leave an ambiguous start recoverable by the same id on retry.
    throw new Error("暂时无法确认深度研究是否启动，请重试。");
  }
}

type Pending = { id: string; topic: string; requested_at: number; text_only: number };
export async function collectInquiries(sql: SqlStorage, env: AnalysisEnv, owner: string,
  deliver: (id: string, text: string, card: ReportLinkCard | null) => void) {
  const rows = sql.exec<Pending>("SELECT id,topic,requested_at,text_only FROM user_inquiries ORDER BY requested_at LIMIT 5").toArray();
  for (const row of rows) {
    let result: InquiryStatus | null = null;
    try {
      const agent = await getInquiryAgent(env, row.id);
      result = await agent.inquiryStatus(owner);
    } catch { /* A transient read failure must not break the chat timeline. */ }
    if (!result || result.status === "pending") {
      if (Date.now() - row.requested_at < INQUIRY_TIMEOUT + 30_000) continue;
      result = { status: "failed", reason: "未能及时取回研究结果，请稍后重试。" };
    }
    if (!sql.exec("SELECT id FROM user_inquiries WHERE id=?", row.id).toArray().length) continue;
    if (result.status === "completed") {
      deliver(row.id, result.summary, {
        kind: "report_link", cardId: row.id, title: result.title, badge: "深度研究",
        publishedAt: result.asOf, ticker: null,
        ...(!row.text_only && result.impactPreview ? { impactPreview: result.impactPreview, visualPlan: result.visual } : {}),
        target: { kind: "private_research", reportId: row.id },
      });
    } else {
      deliver(row.id, row.topic + "\n" + result.reason, null);
    }
    sql.exec("DELETE FROM user_inquiries WHERE id=?", row.id);
  }
}
