import type { AnalysisEnv } from "../../../operations.ts";
import { previewImpact } from "./impact.ts";
import { analyzeInquiry } from "./analyze.ts";
import { INQUIRY_ID, INQUIRY_TIMEOUT, type InquiryRequest, type InquiryReport, type InquiryStatus } from "./contract.ts";

// One private ResearchAgent instance per question. It has no public run,
// publication pointer, outbox event, or access to the caller's chat history.
export function privateInquiry(sql: SqlStorage) {
  sql.exec(`CREATE TABLE IF NOT EXISTS inquiry (
    k INTEGER PRIMARY KEY CHECK (k = 1), owner TEXT NOT NULL, request TEXT NOT NULL,
    plan TEXT, attempts INTEGER DEFAULT 0, result TEXT, report TEXT
  )`);
  function read(owner: string) {
    return sql.exec<{ request: string; plan: string | null; result: string | null; attempts: number }>(
      "SELECT request,plan,result,attempts FROM inquiry WHERE k=1 AND owner=?", owner,
    ).toArray()[0];
  }
  function finish(status: InquiryStatus, report?: InquiryReport) {
    sql.exec("UPDATE inquiry SET result=?,report=? WHERE k=1 AND result IS NULL",
      JSON.stringify(status), report ? JSON.stringify(report) : null);
  }
  function status(owner: string): InquiryStatus | null {
    const row = read(owner);
    if (!row) return null;
    if (row.result) return JSON.parse(row.result);
    if (Date.now() - Date.parse(JSON.parse(row.request).asOf) > INQUIRY_TIMEOUT) {
      const timedOut = { status: "failed", reason: "研究超时，未生成经核对的报告。" } as const;
      finish(timedOut);
      return timedOut;
    }
    return { status: "pending" };
  }
  return {
    status,
    start(input: InquiryRequest) {
      if (!INQUIRY_ID.test(input.id) || !/^[a-f0-9]{24}$/.test(input.owner)
        || !input.topic.trim() || input.topic.length > 500 || !Number.isFinite(Date.parse(input.asOf))) {
        throw new Error("Invalid inquiry");
      }
      sql.exec("INSERT OR IGNORE INTO inquiry(k,owner,request) VALUES(1,?,?)", input.owner, JSON.stringify(input));
      const row = read(input.owner);
      if (!row || JSON.parse(row.request).id !== input.id) throw new Error("Inquiry unavailable");
      return status(input.owner)!;
    },
    report(owner: string): InquiryReport | null {
      const row = sql.exec<{report: string | null}>("SELECT report FROM inquiry WHERE k=1 AND owner=?", owner).toArray()[0];
      return row?.report ? JSON.parse(row.report) : null;
    },
    async execute(env: AnalysisEnv, owner: string) {
      if (status(owner)?.status !== "pending") return;
      const row = read(owner)!;
      if (row.attempts >= 2) {
        finish({ status: "failed", reason: "研究中断，请稍后重试。" });
        return;
      }
      sql.exec("UPDATE inquiry SET attempts=attempts+1 WHERE k=1");
      try {
        const {visual, ...report} = await analyzeInquiry(env, JSON.parse(row.request), row.plan ? JSON.parse(row.plan) : undefined,
          checkpoint => sql.exec("UPDATE inquiry SET plan=? WHERE k=1 AND result IS NULL", JSON.stringify(checkpoint)), sql);
        if (status(owner)?.status !== "pending") return;
        const { title, summary, asOf } = report;
        const impactPreview = report.impact && previewImpact(report.impact);
        finish({ status: "completed", title, summary, asOf, impactPreview, visual:visual??[] }, report);
      } catch (e) {
        const reason = e instanceof Error && e.message === "INQUIRY_NO_EVIDENCE" ? "可用的 SEC 原文不足以交叉验证，暂时无法得出可靠结论。"
          : e instanceof Error && e.message === "INQUIRY_UNSUPPORTED" ? "报告未通过引文和结论核对，暂不展示未经证实的分析。"
          : "研究服务暂不可用，请稍后重试。";
        console.warn(JSON.stringify({ event: "private-research-failed", id: JSON.parse(row.request).id, error: e instanceof Error ? e.name : "unknown" }));
        finish({ status: "failed", reason });
      }
    },
  };
}
