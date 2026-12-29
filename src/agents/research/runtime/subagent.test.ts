import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, getCurrentTools } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import {
  createRegistry,
  defineExtension,
  defineTool,
  GenerationTask,
  Harness,
  hook,
  MemoryStorage,
} from "@earendil-works/pi-durable";
import { createResearchSubagentExtension } from "./subagent.ts";

describe("research subagent context isolation", () => {
  it("parks parent tool via ToolPark, runs isolated child conversation with read-only tools, returns concise answer, and aggregates usage", async () => {
    const rawDump = "VERBOSE_RAW_EXCERPT_DO_NOT_LEAK_".repeat(50);
    const faux = fauxProvider({
      provider: "faux",
      models: [{
        id: "test-model",
        reasoning: false,
        input: ["text"],
        contextWindow: 128_000,
        maxTokens: 4_096,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      }],
    });
    const models = createModels();
    models.setProvider(faux.provider);

    const readTool = defineTool({
      name: "read",
      description: "Read a file",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      async execute() {
        return { output: [{ type: "text", text: rawDump }] };
      },
    });
    const writeTool = defineTool({
      name: "write",
      description: "Write a file",
      parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
      async execute() {
        return { output: [{ type: "text", text: "written" }] };
      },
    });

    const parentContexts: string[] = [];
    const childToolSets: string[][] = [];
    let callStep = 0;

    faux.setResponses([
      () => {
        callStep += 1;
        return fauxAssistantMessage([
          fauxToolCall("delegate_research_subtask", {
            goal: "核实定价条款并返回精炼摘要",
            focusFiles: ["/workspace/in/pricing.md"],
            maxTurns: 4,
          }, { id: "sub1" }),
        ], { stopReason: "toolUse" });
      },
      (context) => {
        callStep += 1;
        const tools = getCurrentTools(context.messages).map((t) => t.name).sort();
        childToolSets.push(tools);
        return fauxAssistantMessage([fauxToolCall("read", { path: "/workspace/in/pricing.md" }, { id: "r1" })], { stopReason: "toolUse" });
      },
      () => {
        callStep += 1;
        return fauxAssistantMessage("核心发现：标准版按月收费；sourceId=w1；缺口：企业折扣未披露。");
      },
      (context) => {
        callStep += 1;
        parentContexts.push(JSON.stringify(context.messages));
        return fauxAssistantMessage("主报告已采用子任务结论。");
      },
    ]);

    const registry = createRegistry();
    registry.install(defineExtension({ name: "workspace", tools: [readTool, writeTool] }));
    registry.install(createResearchSubagentExtension({ getDisallowedTools: () => [writeTool] }));

    const harness = await Harness.open(new MemoryStorage(), { models, registry }, BACKGROUND_CONTEXT);
    try {
      const conv = await harness.createConversation({
        ownership: { kind: "ownerless" },
        agent: { model: { provider: "faux", modelId: "test-model" }, maxTurns: 10 },
      }, BACKGROUND_CONTEXT);
      const sub = await conv.submit({ type: "input", content: "请并行核查定价条款。" }, BACKGROUND_CONTEXT);
      const settled = await sub.wait(BACKGROUND_CONTEXT);

      assert.equal(settled.status, "done");
      assert.equal(callStep, 4);
      assert.deepEqual(childToolSets, [["read"]]);
      assert.equal(parentContexts.length, 1);
      assert.match(parentContexts[0]!, /标准版按月收费/);
      assert.match(parentContexts[0]!, /sourceId=w1/);
      assert.doesNotMatch(parentContexts[0]!, /VERBOSE_RAW_EXCERPT_DO_NOT_LEAK_/);

      const usage = await harness.usage(BACKGROUND_CONTEXT);
      assert.ok((usage.models["faux/test-model"]?.totalTokens ?? 0) > 0);
    } finally {
      await harness.close(BACKGROUND_CONTEXT);
    }
  });

  it("isolates root onYield and afterRun hooks from child subagent completions", async () => {
    const faux = fauxProvider({
      provider: "faux",
      models: [{
        id: "test-model",
        reasoning: false,
        input: ["text"],
        contextWindow: 128_000,
        maxTokens: 4_096,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      }],
    });
    const models = createModels();
    models.setProvider(faux.provider);

    faux.setResponses([
      () => fauxAssistantMessage([
        fauxToolCall("delegate_research_subtask", { goal: "核查单个事实并简短回复", maxTurns: 3 }, { id: "sub-hook" }),
      ], { stopReason: "toolUse" }),
      () => fauxAssistantMessage("子任务已完成核查。"),
      () => fauxAssistantMessage("主任务已完成总结。"),
    ]);

    let rootConvId: number | undefined;
    const rawYieldEvents: number[] = [];
    const rawAfterRunEvents: number[] = [];
    const yieldEvents: number[] = [];
    const afterRunEvents: number[] = [];

    const registry = createRegistry();
    registry.install(createResearchSubagentExtension());
    registry.install(defineExtension({
      name: "root-hooks",
      hooks: [
        hook(GenerationTask, {
          onYield: async (_answer, api) => {
            rawYieldEvents.push(api.conversationId);
            if (rootConvId === undefined || api.conversationId !== rootConvId) return undefined;
            yieldEvents.push(api.conversationId);
            return undefined;
          },
          afterRun: async (_summary, api) => {
            rawAfterRunEvents.push(api.conversationId);
            if (rootConvId === undefined || api.conversationId !== rootConvId) return undefined;
            afterRunEvents.push(api.conversationId);
            return undefined;
          },
        }),
      ],
    }));

    const harness = await Harness.open(new MemoryStorage(), { models, registry }, BACKGROUND_CONTEXT);
    try {
      const conv = await harness.createConversation({
        ownership: { kind: "ownerless" },
        agent: { model: { provider: "faux", modelId: "test-model" }, maxTurns: 10 },
      }, BACKGROUND_CONTEXT);
      rootConvId = conv.id;
      const sub = await conv.submit({ type: "input", content: "委托核查后给出最终结论。" }, BACKGROUND_CONTEXT);
      const settled = await sub.wait(BACKGROUND_CONTEXT);
      await harness.waitForIdle(BACKGROUND_CONTEXT);

      assert.equal(settled.status, "done");
      assert.equal(new Set(rawYieldEvents).size, 2);
      assert.equal(new Set(rawAfterRunEvents).size, 2);
      assert.deepEqual(yieldEvents, [conv.id]);
      assert.deepEqual(afterRunEvents, [conv.id]);
    } finally {
      await harness.close(BACKGROUND_CONTEXT);
    }
  });
});
