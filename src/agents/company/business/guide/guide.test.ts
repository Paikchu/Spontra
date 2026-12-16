import assert from "node:assert/strict";
import test from "node:test";
import {
  buildArticleTrace,
  emptyUsage,
  isBusinessGuideTraceMerged,
  mergeBusinessGuideOverviewTrace,
  normalizeUsage,
} from "../../../../ai/runs/article-trace.ts";
import { isUnsupportedForeignScript, scoreWebCandidate } from "./research.ts";
test("scoreWebCandidate prioritizes open Tier-1 and official IR hosts over hard paywalls", () => {
  const base = 0.7;
  const openTier1 = scoreWebCandidate("https://www.reuters.com/technology/acme-q3", base);
  const officialIr = scoreWebCandidate("https://investor.acme.test/news/q3-release", base);
  const regular = scoreWebCandidate("https://example.org/acme-analysis", base);
  const paywall = scoreWebCandidate("https://www.bloomberg.com/news/articles/acme", base);

  assert.ok(openTier1 > regular);
  assert.ok(officialIr > regular);
  assert.ok(regular > paywall);
});

test("isUnsupportedForeignScript flags Hindi Devanagari pages while allowing English/Chinese", () => {
  const hindi = "यह लेख डेटा सेंटर और गेमिंग चिप बाजार में हालिया बदलावों और आपूर्ति श्रृंखला की चुनौतियों का विस्तृत विश्लेषण प्रस्तुत करता है।";
  assert.equal(isUnsupportedForeignScript(hindi), true);
  assert.equal(isUnsupportedForeignScript("Gaming GPU demand remains strong across desktop and laptop channels in 2026, with AI inference adoption accelerating."), false);
  assert.equal(isUnsupportedForeignScript("2026 年消费级与数据中心显卡需求保持稳健增长，AI PC 推动中高端产品渗透率持续提升。"), false);
});

test("scoreWebCandidate penalizes localized non-English URLs below regular candidates", () => {
  const base = 0.8;
  assert.ok(scoreWebCandidate("https://example.com/hi/news/gpu-update", base) < scoreWebCandidate("https://example.com/news/gpu-update", base));
  assert.ok(scoreWebCandidate("https://fr.reuters.com/article/tech", base) < scoreWebCandidate("https://www.reuters.com/technology/chips", base));
  assert.equal(scoreWebCandidate("https://example.com/hi/news/gpu-update", base), base - 0.65);
});

test("mergeBusinessGuideOverviewTrace consolidates segments and overview into one idempotent trace", () => {
  const makeChild = (idx: number, label: string, durationMs: number, tokens: [number, number, number, number], startedAt: string) =>
    buildArticleTrace({
      traceId: `guide-doc:TEST:seg-${idx}:1`,
      runId: `guide-doc:TEST:seg-${idx}:1`,
      articleKind: "business-guide-doc",
      ticker: "TEST",
      articleKey: `doc-${idx}`,
      subjectLabel: label,
      mode: "initial",
      status: "published",
      settledBy: "harness",
      model: "deepseek/deepseek-v4.1-flash-1017",
      effort: "low",
      startedAt,
      endedAt: new Date(Date.parse(startedAt) + durationMs).toISOString(),
      totalDurationMs: durationMs,
      reviewRounds: 1,
      renderRounds: 1,
      blocks: 5,
      promptFidelity: "captured",
      promptContexts: [
        {
          id: "guide:compose",
          source: "captured",
          phase: "guide-compose",
          label: "JIT 透镜拆解成稿",
          model: "deepseek/deepseek-v4.1-flash-1017",
          effort: "low",
          systemPrompt: "sys",
          systemPromptChars: 3,
        },
      ],
      steps: [
        {
          step: 1,
          phase: "guide-blueprint",
          label: "动态画像与研究蓝图",
          kind: "model-call",
          model: "deepseek/deepseek-v4.1-flash-1017",
          startedAt,
          endedAt: new Date(Date.parse(startedAt) + 10_000).toISOString(),
          llmDurationMs: 10_000,
          toolDurationMs: 0,
          totalDurationMs: 10_000,
          usage: normalizeUsage({ inputTokens: tokens[0], cachedTokens: tokens[1], outputTokens: tokens[2], reasoningTokens: tokens[3] }),
          thinking: "",
          text: "{}",
          tools: [],
        },
        {
          step: 2,
          phase: "research-fetch",
          label: "动态 SEC 与外部双轨取证",
          kind: "tool-stage",
          model: null,
          startedAt: new Date(Date.parse(startedAt) + 10_000).toISOString(),
          endedAt: new Date(Date.parse(startedAt) + 15_000).toISOString(),
          llmDurationMs: 0,
          toolDurationMs: 5_000,
          totalDurationMs: 5_000,
          usage: emptyUsage(),
          thinking: "",
          text: "6 hits",
          tools: [{ name: "web_search", args: "{}", observation: "hits", durationMs: 500, error: false }],
        },
        {
          step: 3,
          phase: "guide-compose",
          label: "JIT 透镜拆解成稿",
          kind: "model-call",
          model: "deepseek/deepseek-v4.1-flash-1017",
          startedAt: new Date(Date.parse(startedAt) + 15_000).toISOString(),
          endedAt: new Date(Date.parse(startedAt) + durationMs).toISOString(),
          llmDurationMs: durationMs - 15_000,
          toolDurationMs: 0,
          totalDurationMs: durationMs - 15_000,
          usage: emptyUsage(),
          thinking: "t",
          text: "{}",
          tools: [],
          promptContextId: "guide:compose",
          guidance: { source: "captured", promptContextId: "guide:compose", userPrompt: "{}", userPromptChars: 2 },
        },
      ],
    });

  const seg1 = makeChild(1, "Seg Alpha", 100_000, [70_000, 35_000, 25_000, 15_000], "2026-12-13T10:40:00.000Z");
  const seg2 = makeChild(2, "Seg Beta", 90_000, [60_000, 30_000, 20_000, 12_000], "2026-12-13T11:05:00.000Z");
  const overview = buildArticleTrace({
    traceId: "guide-overview:TEST:1",
    runId: "guide-overview:TEST:1",
    articleKind: "business-guide-overview",
    ticker: "TEST",
    articleKey: "pub-v1",
    subjectLabel: "TEST 公司业务分析",
    mode: "publish",
    status: "published",
    settledBy: "harness",
    model: "deepseek/deepseek-v4.1-flash-1017",
    effort: "low",
    startedAt: "2026-12-13T11:10:00.000Z",
    endedAt: "2026-12-13T11:10:30.000Z",
    totalDurationMs: 30_000,
    blocks: 2,
    promptFidelity: "captured",
    promptContexts: [
      {
        id: "guide:company-synthesis",
        source: "captured",
        phase: "guide-company-synthesis",
        label: "公司级综合前瞻",
        model: "deepseek/deepseek-v4.1-flash-1017",
        effort: "low",
        systemPrompt: "syn",
        systemPromptChars: 3,
      },
    ],
    steps: [
      {
        step: 1,
        phase: "guide-company-synthesis",
        label: "公司级综合前瞻",
        kind: "model-call",
        model: "deepseek/deepseek-v4.1-flash-1017",
        startedAt: "2026-12-13T11:10:00.000Z",
        endedAt: "2026-12-13T11:10:30.000Z",
        llmDurationMs: 30_000,
        toolDurationMs: 0,
        totalDurationMs: 30_000,
        usage: normalizeUsage({ inputTokens: 4_500, cachedTokens: 0, outputTokens: 4_500, reasoningTokens: 3_500 }),
        thinking: "syn",
        text: "{}",
        tools: [],
        promptContextId: "guide:company-synthesis",
        guidance: { source: "captured", promptContextId: "guide:company-synthesis", userPrompt: "{}", userPromptChars: 2 },
      },
    ],
  });

  assert.equal(isBusinessGuideTraceMerged(overview), false);
  const merged = mergeBusinessGuideOverviewTrace(overview, [
    { label: "Seg Alpha", doc: seg1 },
    { label: "Seg Beta", doc: seg2 },
  ]);
  assert.equal(isBusinessGuideTraceMerged(merged), true);
  assert.equal(merged.summary.usage.inputTokens, 134_500);
  assert.equal(merged.summary.usage.cachedTokens, 65_000);
  assert.equal(merged.summary.usage.outputTokens, 49_500);
  assert.equal(merged.summary.usage.reasoningTokens, 30_500);
  assert.equal(merged.summary.usage.totalTokens, 184_000);
  assert.equal(merged.summary.totalDurationMs, 220_000);
  assert.equal(merged.summary.turns, 5);
  assert.equal(merged.summary.toolCalls, 2);
  assert.equal(merged.summary.reviewRounds, 2);
  assert.equal(merged.summary.renderRounds, 2);
  assert.equal(merged.steps.length, 7);
  assert.deepEqual(merged.steps.map(s => s.step), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(merged.steps[0]?.label, "[Seg Alpha] 动态画像与研究蓝图");
  assert.equal(merged.steps[6]?.label, "[公司汇总] 公司级综合前瞻");
  assert.equal(merged.promptContexts?.length, 3);
  assert.equal(merged.promptContexts?.[0]?.id, "seg:0:guide:compose");
  assert.equal(merged.steps[2]?.promptContextId, "seg:0:guide:compose");
  assert.equal(merged.promptContexts?.[2]?.id, "overview:guide:company-synthesis");
  assert.equal(merged.steps[6]?.promptContextId, "overview:guide:company-synthesis");
  assert.equal(merged.childTraces?.length, 2);

  const idempotent = mergeBusinessGuideOverviewTrace(merged, [
    { label: "Seg Alpha", doc: seg1 },
    { label: "Seg Beta", doc: seg2 },
  ]);
  assert.equal(idempotent.summary.usage.totalTokens, 184_000);
  assert.equal(idempotent.steps.length, 7);
});
