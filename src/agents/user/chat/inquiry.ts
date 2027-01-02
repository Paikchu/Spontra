import { getInquiryAgent, INQUIRY_PHASES, INQUIRY_TIMEOUT, type InquiryPhase, type InquiryStatus, type ResearchBrief } from "../../research/reader.ts";
import { sha256 } from "../../../lib/sha256.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { ReportLinkCard } from "./contract.ts";

export type { InquiryPhase };

export function ensureInquiryLinks(sql: SqlStorage) {
  sql.exec(`CREATE TABLE IF NOT EXISTS user_inquiries (
    id TEXT PRIMARY KEY, topic TEXT NOT NULL, requested_at INTEGER NOT NULL, text_only INTEGER NOT NULL DEFAULT 0
  )`);
  const columns = sql.exec<{ name: string }>("PRAGMA table_info(user_inquiries)").toArray();
  if (!columns.some(c => c.name === "text_only")) {
    sql.exec("ALTER TABLE user_inquiries ADD COLUMN text_only INTEGER NOT NULL DEFAULT 0");
  }
}

async function inquiryId(owner: string, messageId: string) {
  return "pr_" + (await sha256(JSON.stringify([owner, messageId]))).slice(0, 32);
}

export type SteeringTarget = { kind: "chat" | "inquiry"; id: string; topic: string };

export async function steeringTargets(sql: SqlStorage, owner: string, activeId?: string, quotedId?: string) {
  const targets: SteeringTarget[] = [];
  if (activeId && (!quotedId || activeId === quotedId)) {
    const row = sql.exec<{ bubbles_json: string }>(
      "SELECT bubbles_json FROM user_thread_items WHERE role='user' AND client_message_id=?", activeId,
    ).toArray()[0];
    if (row) targets.push({ kind: "chat", id: activeId, topic: JSON.parse(row.bubbles_json)[0]?.text?.slice(0, 240) || "当前分析" });
  }
  const selected = quotedId ? await inquiryId(owner, quotedId) : null;
  const rows = sql.exec<{ id: string; topic: string }>(
    "SELECT id, topic FROM user_inquiries WHERE requested_at>? ORDER BY requested_at DESC LIMIT 2", Date.now() - INQUIRY_TIMEOUT,
  ).toArray();
  for (const row of rows) {
    if (!selected || selected === row.id) targets.push({ kind: "inquiry", ...row });
  }
  return targets;
}

export async function steerResearch(env: AnalysisEnv, owner: string, id: string, messageId: string, text: string) {
  if (env.SEC_AI_ENABLED === "false" || !env.RESEARCH_AGENTS) return "深度研究暂不可用。";
  if (/@|https?:|[0-9]{8,}|持仓|账户|账号|组合仓位|my (?:portfolio|position)/i.test(text)) {
    return "未转交。请只发送研究要求，不要包含账户、持仓、网址或个人信息。";
  }
  const agent = await getInquiryAgent(env, id);
  const result = await agent.steerInquiry(owner, messageId, text);
  return result.ok ? null : result.error ?? "研究已结束，未加入补充要求。";
}

export async function delegateResearch(
  sql: SqlStorage, env: AnalysisEnv, owner: string, messageId: string, brief: ResearchBrief, textOnly: boolean,
) {
  const id = await inquiryId(owner, messageId);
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
  const phases = new Map<string, InquiryPhase>();
  const rows = sql.exec<Pending>("SELECT id,topic,requested_at,text_only FROM user_inquiries ORDER BY requested_at LIMIT 5").toArray();
  for (const row of rows) {
    let result: InquiryStatus | null = null;
    try {
      const agent = await getInquiryAgent(env, row.id);
      result = await agent.inquiryStatus(owner);
    } catch { /* A transient read failure must not break the chat timeline. */ }
    if (!result || result.status === "pending") {
      if (Date.now() - row.requested_at < INQUIRY_TIMEOUT + 30_000) {
        if (result?.phase && INQUIRY_PHASES.includes(result.phase)) phases.set(row.id, result.phase);
        continue;
      }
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
  return phases;
}
