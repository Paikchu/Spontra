import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Message } from "@earendil-works/pi-ai";
import { buildResearchCompactionSummary } from "./compaction.ts";

describe("research compaction structured summary", () => {
  it("preserves plan, sourceIds, located evidence, review objections, workspace files, and strips bulky tool output", () => {
    const hugeToolDump = "RAW_HTML_DUMP_".repeat(600);
    const messages: Message[] = [
      {
        role: "assistant",
        api: "openai-completions",
        provider: "deepseek",
        model: "deepseek-flash",
        stopReason: "toolUse",
        timestamp: 1,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        content: [
          { type: "text", text: "已核对定价页面并准备查年报。" },
          { type: "toolCall", id: "c1", name: "exec", arguments: {} },
        ],
      },
      {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "exec",
        isError: false,
        timestamp: 2,
        content: [{ type: "text", text: hugeToolDump }],
      },
    ];

    const summary = buildResearchCompactionSummary(
      {
        ticker: "DEMO",
        skillId: "business",
        dataAsOf: "2026-12-01",
        objective: "核查产品定价与护城河。",
        remainingTokens: 2_500_000,
        remainingCalls: 14,
        plan: {
          summary: "从产品与客户切入",
          businessLines: [{ line: "核心软件", industry: "software", models: ["subscription"] }],
          items: [
            {
              id: "q1",
              goal: "核实收费方式",
              status: "done",
              findings: ["按月订阅"],
              openQuestions: ["企业大单折扣"],
              sources: ["w1"],
            },
          ],
        },
        webState: {
          used: { searches: 2, webReads: 1 },
          hits: [],
          fetched: {
            w1: {
              id: "w1",
              url: "https://example.org/pricing",
              title: "官网定价页",
              publishedAt: "2026-11-10",
              text: "long body",
              sha256: "abc",
            },
          },
        },
        localDocs: [{ id: "sec-1-1-0", title: "10-K 主文件", url: "https://example.org/10k", text: "..." }],
        evidence: [
          { sourceId: "w1", offset: 12, quote: "按月收费", claim: "标准版按月收费", scope: "官网公开条款" },
        ],
        readingProgress: { completed: 2, total: 4 },
        workspaceFiles: [{ path: "/workspace/out/report.md", size: 3200 }],
        pendingReviewIssues: ["行 12：缺少折扣依据"],
      },
      messages,
    );

    assert.match(summary, /## 研究目标与预算/);
    assert.match(summary, /DEMO/);
    assert.match(summary, /## 研究计划与进度/);
    assert.match(summary, /\[q1\] \(done\) 核实收费方式/);
    assert.match(summary, /## 已读来源与可用 sourceId/);
    assert.match(summary, /sourceId=w1/);
    assert.match(summary, /sourceId=sec-1-1-0/);
    assert.match(summary, /## 已定位证据索引/);
    assert.match(summary, /sourceId=w1@12/);
    assert.match(summary, /## 工作区产出与阅读笔记/);
    assert.match(summary, /2\/4 页已完成/);
    assert.match(summary, /\/workspace\/out\/report\.md \(3200 bytes\)/);
    assert.match(summary, /行 12：缺少折扣依据/);
    assert.match(summary, /调用工具: exec/);
    assert.doesNotMatch(summary, /RAW_HTML_DUMP_/);
    assert.ok(summary.length <= 4_000);
  });
});
