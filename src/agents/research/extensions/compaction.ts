import type { Message } from "@earendil-works/pi-ai";
import { CompactionTask, defineExtension, hook, type Extension } from "@earendil-works/pi-durable";
import type { WorkspaceWebState } from "../../../ai/computer/contract.ts";
import type { ResearchPlan, ResearchSourceRead } from "../contract.ts";
import type { EvidenceEntry, SourceDocument } from "../skills/business/evidence.ts";

export type ResearchCompactionSnapshot = {
  ticker: string;
  skillId: string;
  dataAsOf: string;
  objective: string;
  steeringInstructions?: string[];
  remainingTokens?: number | null;
  remainingCalls?: number | null;
  plan?: ResearchPlan | null;
  webState?: WorkspaceWebState | null;
  sourcesRead?: ResearchSourceRead[];
  localDocs?: SourceDocument[];
  evidence?: EvidenceEntry[];
  readingProgress?: { completed: number; total: number } | null;
  workspaceFiles?: Array<{ path: string; size?: number }>;
  pendingReviewIssues?: string[];
};

const MAX_SUMMARY_CHARS = 4_000;
const MAX_DIGEST_ITEMS = 8;

// Keep complete corrections in chronological order, prioritizing the newest on overflow.
export function appendSteeringInstruction(prior: string[], instruction: string): string[] {
  const next = [...prior, instruction];
  while (next.length > 1 && next.join("\n").length > 2_800) next.shift();
  return next;
}

function extractRecentAssistantDigest(messages: readonly Message[]): string[] {
  const lines: string[] = [];
  for (let i = messages.length - 1; i >= 0 && lines.length < MAX_DIGEST_ITEMS; i -= 1) {
    const message = messages[i];
    if (!message || message.role !== "assistant") continue;
    const toolNames: string[] = [];
    const texts: string[] = [];
    for (const part of message.content ?? []) {
      if (part.type === "toolCall") toolNames.push(part.name);
      else if (part.type === "text" && part.text.trim()) {
        texts.push(part.text.replace(/\s+/g, " ").trim().slice(0, 180));
      }
    }
    if (!texts.length && !toolNames.length) continue;
    const parts: string[] = [];
    if (toolNames.length) parts.push(`调用工具: ${[...new Set(toolNames)].join(", ")}`);
    if (texts.length) parts.push(texts.join(" "));
    lines.push(`- ${parts.join("；")}`);
  }
  return lines.reverse();
}

export function buildResearchCompactionSummary(
  snapshot: ResearchCompactionSnapshot,
  compactedMessages: readonly Message[] = [],
): string {
  const sections: string[] = [];

  const budgetBits = [
    snapshot.remainingTokens != null ? `剩余 Token 约 ${Math.max(0, Math.round(snapshot.remainingTokens)).toLocaleString("en-US")}` : null,
    snapshot.remainingCalls != null ? `预计剩余调用约 ${Math.max(0, snapshot.remainingCalls)} 次` : null,
  ].filter(Boolean);
  sections.push(
    [
      "## 研究目标与预算",
      `- 标的：${snapshot.ticker} · 技能：${snapshot.skillId} · 数据截至：${snapshot.dataAsOf}`,
      `- 目标：${snapshot.objective.slice(0, 400)}`,
      ...(budgetBits.length ? [`- 预算：${budgetBits.join(" · ")}`] : []),
    ].join("\n"),
  );

  if (snapshot.steeringInstructions?.length) {
    sections.push(["## 管理员补充指令（按时间顺序，冲突时以最新为准）", ...snapshot.steeringInstructions].join("\n"));
  }

  const plan = snapshot.plan;
  if (plan) {
    const planLines = ["## 研究计划与进度", `- 策略：${plan.summary.slice(0, 300)}`];
    if (plan.businessLines?.length) {
      planLines.push(
        `- 业务分类：${plan.businessLines.map((b) => `${b.line}(${b.industry})`).join("、")}`,
      );
    }
    for (const item of plan.items.slice(0, 15)) {
      const findings = item.findings.length ? ` | 发现: ${item.findings.join("；").slice(0, 180)}` : "";
      const open = item.openQuestions.length ? ` | 待查: ${item.openQuestions.join("；").slice(0, 120)}` : "";
      planLines.push(`- [${item.id}] (${item.status}) ${item.goal}${findings}${open}`);
    }
    sections.push(planLines.join("\n"));
  }

  const sourceLines: string[] = [];
  const fetched = Object.values(snapshot.webState?.fetched ?? {});
  for (const page of fetched.slice(-20)) {
    sourceLines.push(
      `- [web] sourceId=${page.id} | ${page.title.slice(0, 80)} | ${page.url}${page.publishedAt ? ` | ${page.publishedAt}` : ""}`,
    );
  }
  for (const doc of (snapshot.localDocs ?? []).slice(-20)) {
    if (fetched.some((p) => p.id === doc.id)) continue;
    sourceLines.push(
      `- [local] sourceId=${doc.id} | ${doc.title.slice(0, 80)}${doc.url ? ` | ${doc.url}` : ""}`,
    );
  }
  if (!sourceLines.length && snapshot.sourcesRead?.length) {
    for (const src of snapshot.sourcesRead.slice(-15)) {
      sourceLines.push(`- [${src.sourceType}] ${src.title.slice(0, 80)}${src.url ? ` | ${src.url}` : ""}`);
    }
  }
  if (sourceLines.length) {
    sections.push(["## 已读来源与可用 sourceId", ...sourceLines].join("\n"));
  }

  const evidence = snapshot.evidence ?? [];
  if (evidence.length) {
    const evLines = [`## 已定位证据索引（共 ${evidence.length} 条）`];
    for (const entry of evidence.slice(-12)) {
      evLines.push(`- sourceId=${entry.sourceId}@${entry.offset} | ${entry.claim.slice(0, 100)} (${entry.scope.slice(0, 40)})`);
    }
    sections.push(evLines.join("\n"));
  }

  const workspaceLines: string[] = [];
  if (snapshot.readingProgress) {
    workspaceLines.push(
      `- 必读分页进度：${snapshot.readingProgress.completed}/${snapshot.readingProgress.total} 页已完成（对应 /workspace/read-*.md）`,
    );
  }
  for (const file of (snapshot.workspaceFiles ?? []).slice(0, 20)) {
    workspaceLines.push(`- ${file.path}${file.size !== undefined ? ` (${file.size} bytes)` : ""}`);
  }
  if (workspaceLines.length) {
    sections.push(["## 工作区产出与阅读笔记", ...workspaceLines].join("\n"));
  }

  const reviewLines: string[] = [];
  if (snapshot.pendingReviewIssues?.length) {
    reviewLines.push("### 待解决审查意见");
    for (const issue of snapshot.pendingReviewIssues.slice(0, 10)) {
      reviewLines.push(`- ${issue.slice(0, 260)}`);
    }
  }
  const digest = extractRecentAssistantDigest(compactedMessages);
  if (digest.length) {
    reviewLines.push("### 已压缩轮次要点（原始工具正文已移出）", ...digest);
  }
  if (reviewLines.length) {
    sections.push(["## 待解决审查意见与历史轮次要点", ...reviewLines].join("\n"));
  }

  const joined = sections.join("\n\n");
  if (joined.length <= MAX_SUMMARY_CHARS) return joined;
  return `${joined.slice(0, MAX_SUMMARY_CHARS - 24)}\n\n[摘要已按预算截断]`;
}

export type CompactionExtensionHost = {
  snapshot: (reason: string, conversationId: number) => Promise<ResearchCompactionSnapshot | null>;
  onCompacted?: (summary: { reason: string; chars: number }) => Promise<void>;
};

export function createResearchCompactionExtension(host: CompactionExtensionHost): Extension {
  return defineExtension({
    name: "spontra.research.compaction",
    hooks: [
      hook(CompactionTask, {
        beforeCompact: async (compaction, api) => {
          const snap = await host.snapshot(compaction.reason, api.conversationId);
          if (!snap) return undefined;
          const summary = buildResearchCompactionSummary(snap, compaction.messages);
          await host.onCompacted?.({ reason: compaction.reason, chars: summary.length }).catch(() => undefined);
          return { kind: "summary" as const, summary };
        },
      }),
    ],
  });
}
