import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defaultProviderFor } from "../../../ai/config.ts";
import { OPENROUTER_BASE_URL, type StoredProvider } from "../../../ai/providers/index.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { PortfolioRiskSnapshot } from "../portfolio-risk/index.ts";
import { splitIntoDotsBubbles } from "./bubbles.ts";
import { evaluateFinancialDomainGuard, sanitizeUserChatAttachments } from "./guard.ts";
import {
  evaluateRiskGuardrails,
  normalizeGuardrailInput,
  simulatePortfolioRebalance,
} from "./simulator.ts";

function sseJsonResponse(jsonBody: unknown): Response {
  const chunk = `data: ${JSON.stringify({
    id: "chatcmpl_test",
    object: "chat.completion.chunk",
    created: 1700000000,
    model: "meta/muse-ember",
    choices: [{ index: 0, delta: { content: JSON.stringify(jsonBody) }, finish_reason: "stop" }],
  })}\n\ndata: [DONE]\n\n`;
  return new Response(chunk, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function sampleSnapshot(): PortfolioRiskSnapshot {
  return {
    schemaVersion: "user-portfolio-risk.v1",
    snapshotId: "snap_test",
    userId: "owner",
    baseCurrency: "USD",
    asOf: "2026-12-11T20:00:00Z",
    status: "ready",
    positions: [
      {
        positionId: "p1",
        accountId: "a1",
        accountName: "Margin",
        brokerageName: "BrokerA",
        ticker: "ALPHA",
        displaySymbol: "ALPHA",
        description: "Alpha Equity",
        assetType: "equity",
        quantity: 100,
        price: 400,
        costBasis: 300,
        marketValue: 40_000,
        estimatedBaseMarketValue: 40_000,
        unrealizedPnl: 10_000,
        unrealizedPnlPct: 33.33,
        weightPct: 40,
        currency: "USD",
        fxRateToBase: 1,
        sector: "Technology",
        beta: 1.4,
        cashEquivalent: false,
        optionDetails: null,
        researchLink: null,
      },
      {
        positionId: "p2",
        accountId: "a1",
        accountName: "Margin",
        brokerageName: "BrokerA",
        ticker: "BETA",
        displaySymbol: "BETA",
        description: "Beta Equity",
        assetType: "equity",
        quantity: 200,
        price: 250,
        costBasis: 220,
        marketValue: 50_000,
        estimatedBaseMarketValue: 50_000,
        unrealizedPnl: 6_000,
        unrealizedPnlPct: 13.64,
        weightPct: 50,
        currency: "USD",
        fxRateToBase: 1,
        sector: "Technology",
        beta: 1.2,
        cashEquivalent: false,
        optionDetails: null,
        researchLink: null,
      },
    ],
    exposure: {
      netEquity: 100_000,
      grossExposure: 90_000,
      netExposure: 90_000,
      longExposure: 90_000,
      shortExposure: 0,
      cashTotal: 10_000,
      cashWeightPct: 10,
      optionPremiumValue: 0,
      optionNotional: 0,
      top1WeightPct: 50,
      top5WeightPct: 90,
      hhi: 4100,
      sectorWeights: { Technology: 100 },
      assetClassWeights: { equity: 100 },
      currencyWeights: { USD: 100 },
      factorExposures: {
        portfolio_beta: 1.29,
        net_leverage_ratio: 0.9,
        gross_leverage_ratio: 0.9,
        option_notional_pct: 0,
      },
      underlyingExposures: [
        {
          ticker: "BETA",
          equityValue: 50_000,
          optionMarketValue: 0,
          optionNotionalExposure: 0,
          combinedValue: 50_000,
          weightPct: 50,
          covered: true,
        },
        {
          ticker: "ALPHA",
          equityValue: 40_000,
          optionMarketValue: 0,
          optionNotionalExposure: 0,
          combinedValue: 40_000,
          weightPct: 40,
          covered: true,
        },
      ],
    },
    margin: {
      equity: 100_000,
      marginDebt: 0,
      buyingPower: 200_000,
      maintenanceRequirement: 22_500,
      excessLiquidity: 77_500,
      leverageRatio: 0.9,
      basis: "estimated_reg_t",
      status: "healthy",
    },
    stressTests: [
      {
        scenarioId: "market_pullback_15",
        label: "大盘温和回调 −15%",
        estimatedDrawdownPct: -17.4,
        estimatedPnl: -17_400,
        marginUtilizationAfterShock: 22,
      },
    ],
  };
}

describe("user/chat Dots bubbles", () => {
  it("splits explicit [[BUBBLE]] delimiters (including spaced variants like [ [BUBBLE] ]) into short bubbles", () => {
    const bubbles = splitIntoDotsBubbles("第一段结论。[[BUBBLE]]第二段数据支撑。[ [BUBBLE] ]第三段行动建议。", "t");
    assert.equal(bubbles.length, 3);
    assert.equal(bubbles[0]?.text, "第一段结论。");
    assert.equal(bubbles[1]?.text, "第二段数据支撑。");
    assert.equal(bubbles[2]?.text, "第三段行动建议。");
  });

  it("caps bubble count at 5 without losing text", () => {
    const raw = Array.from({ length: 7 }, (_, i) => `第${i + 1}段`).join("[[BUBBLE]]");
    const bubbles = splitIntoDotsBubbles(raw, "cap");
    assert.equal(bubbles.length, 5);
    assert.match(bubbles[4]!.text, /第7段/);
  });
});

describe("user/chat simulator and guardrails", () => {
  it("reduces exposure, concentration, and stress drawdown when trimming a heavy position", () => {
    const snap = sampleSnapshot();
    const sim = simulatePortfolioRebalance(snap, [{ ticker: "BETA", action: "trim_pct", value: 40 }]);
    assert.equal(sim.before.cashTotal, 10_000);
    assert.equal(sim.after.cashTotal, 30_000);
    assert.equal(sim.after.cashWeightPct, 30);
    assert.ok(sim.after.top1WeightPct < sim.before.top1WeightPct);
    assert.ok(sim.after.hhi < sim.before.hhi);
    const pullback = sim.stressComparison.find((s) => s.scenarioId === "market_pullback_15");
    assert.ok(pullback && pullback.deltaPnl > 0);
  });

  it("evaluates risk guardrails deterministically and detects newly breached rules", () => {
    const snap = sampleSnapshot();
    const nowIso = "2026-12-11T21:00:00Z";
    const r1 = normalizeGuardrailInput({ kind: "max_single_weight", ticker: "BETA", threshold: 35 }, nowIso);
    const r2 = normalizeGuardrailInput({ kind: "min_cash_pct", threshold: 15 }, nowIso);
    const r3 = normalizeGuardrailInput({ kind: "min_margin_excess", threshold: 50_000 }, nowIso);
    const results = evaluateRiskGuardrails(snap, [r1, r2, r3]);
    assert.equal(results[0]?.nextState, "breached");
    assert.equal(results[0]?.newlyBreached, true);
    assert.equal(results[1]?.nextState, "breached");
    assert.equal(results[2]?.nextState, "ok");
  });

  it("simulates short positions cleanly for delta_amount and set_target_weight_pct and sanitizes chat attachments", () => {
    const base = sampleSnapshot();
    const shortSnap: PortfolioRiskSnapshot = {
      ...base,
      positions: [
        base.positions[0]!,
        {
          ...base.positions[1]!,
          quantity: -100,
          price: 200,
          marketValue: -20_000,
          estimatedBaseMarketValue: -20_000,
          weightPct: -20,
        },
      ],
      exposure: {
        ...base.exposure,
        netEquity: 100_000,
        cashTotal: 80_000,
        cashWeightPct: 80,
      },
    };
    // Reducing short magnitude via positive delta_amount buys back shares and consumes cash
    const coverSim = simulatePortfolioRebalance(shortSnap, [{ ticker: "BETA", action: "delta_amount", value: 10_000 }]);
    assert.equal(coverSim.after.cashTotal, 70_000);
    // Setting target weight 0 closes the short position cleanly (deltaAmountBase = +20,000 buyback -> cash drops by 20,000)
    const closeShortSim = simulatePortfolioRebalance(shortSnap, [{ ticker: "BETA", action: "set_target_weight_pct", value: 0 }]);
    assert.equal(closeShortSim.after.cashTotal, 60_000);

    const sanitized = sanitizeUserChatAttachments([
      { kind: "ticker", ticker: " alpha ", label: "Alpha\n<script>" },
      { kind: "ticker", ticker: "", label: "missing ticker" },
      { kind: "unknown_kind", ticker: "BETA", label: "bad" },
      { kind: "macro_monitor", label: "宏观[实时]\t" },
    ]);
    assert.equal(sanitized.length, 2);
    assert.deepEqual(sanitized[0], { kind: "ticker", ticker: "ALPHA", label: "Alpha script" });
    assert.deepEqual(sanitized[1], { kind: "macro_monitor", label: "宏观 实时" });
  });
});

describe("user/chat provider routing & OpenRouter/Muse financial guard", () => {
  it("routes user-chat, user-briefing, and user-chat-guard to OpenRouter Muse across 4+ providers and falls back to DeepSeek when absent", () => {
    const stored: StoredProvider[] = [
      {
        providerId: "p1",
        name: "Custom OpenAI",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-test-openai-1234",
        modelName: "gpt-6.1-terra",
        defaultAnalysisModel: "gpt-6.1-terra",
        defaultReasoningModel: "gpt-6.1-terra",
        supportedEfforts: ["low", "medium", "high"],
        defaultEffort: "medium",
        effortSource: "catalog",
        isActive: true,
        enabled: true,
        sortOrder: 0,
        updatedAt: "2026-12-11T00:00:00Z",
      },
      {
        providerId: "p2",
        name: "DeepSeek Official",
        baseUrl: "https://api.deepseek.com",
        apiKey: "ds-test-key-1234",
        modelName: "deepseek-flash",
        defaultAnalysisModel: "deepseek-flash",
        defaultReasoningModel: "deepseek-flash",
        supportedEfforts: ["off", "low", "medium", "high"],
        defaultEffort: "medium",
        effortSource: "catalog",
        isActive: false,
        enabled: true,
        sortOrder: 1,
        updatedAt: "2026-12-11T00:00:00Z",
      },
      {
        providerId: "p3",
        name: "OpenRouter Ling",
        baseUrl: OPENROUTER_BASE_URL,
        apiKey: "or-test-key-1234",
        modelName: "inclusionai/ling-3.2-flash",
        defaultAnalysisModel: "inclusionai/ling-3.2-flash",
        defaultReasoningModel: "inclusionai/ling-3.2-flash",
        supportedEfforts: ["off", "low"],
        defaultEffort: "off",
        effortSource: "catalog",
        isActive: false,
        enabled: true,
        sortOrder: 2,
        updatedAt: "2026-12-11T00:00:00Z",
      },
      {
        providerId: "openrouter-muse",
        name: "OpenRouter Muse",
        baseUrl: OPENROUTER_BASE_URL,
        apiKey: "or-test-key-5678",
        modelName: "meta/muse-ember-1.1:free",
        defaultAnalysisModel: "meta/muse-ember-1.1:free",
        defaultReasoningModel: "meta/muse-ember-1.1:free",
        supportedEfforts: ["minimal", "low", "medium", "high", "xhigh", "max"],
        defaultEffort: "medium",
        effortSource: "api",
        providerRouting: { only: ["meta"], allow_fallbacks: false },
        isActive: false,
        enabled: true,
        sortOrder: 3,
        updatedAt: "2026-12-11T00:00:00Z",
      },
    ];
    const envWithMuse = { AI_PROVIDERS: JSON.stringify(stored) };
    assert.equal(defaultProviderFor(envWithMuse, "user-chat").id, "openrouter-muse");
    assert.equal(defaultProviderFor(envWithMuse, "user-briefing").id, "openrouter-muse");
    assert.equal(defaultProviderFor(envWithMuse, "user-chat-guard").id, "openrouter-muse");

    const envWithoutMuse = { AI_PROVIDERS: JSON.stringify(stored.slice(0, 3)) };
    assert.equal(defaultProviderFor(envWithoutMuse, "user-chat").id, "p2");
    assert.equal(defaultProviderFor(envWithoutMuse, "user-briefing").id, "p2");
    assert.equal(defaultProviderFor(envWithoutMuse, "user-chat-guard").id, "p3");
  });

  it("blocks non-financial prompts via OpenRouter Muse guard with mandatory reasoning budget and Meta routing", async () => {
    let requestedUrl = "";
    const captured: { body: Record<string, unknown> | null } = { body: null };
    const env = {
      OPENROUTER_API_KEY: "or-test-key-9999",
      DEEPSEEK_API_KEY: "ds-test-key-9999",
    } as unknown as AnalysisEnv;

    const blocked = await evaluateFinancialDomainGuard({
      env,
      text: "帮我规划一个三天东京旅游攻略和美食清单",
      fetcher: async (input, init) => {
        requestedUrl = String(input);
        captured.body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return sseJsonResponse({ allowed: false, category: "off_topic", reason: "travel itinerary" });
      },
    });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.category, "off_topic");
    assert.match(requestedUrl, /openrouter\.ai/);
    assert.equal(captured.body?.model, "meta/muse-ember-1.1:free");
    assert.deepEqual(captured.body?.reasoning, { effort: "minimal" });
    assert.deepEqual(captured.body?.provider, { only: ["meta"], allow_fallbacks: false });
    assert.ok(Number(captured.body?.max_tokens) >= 2000);

    const allowed = await evaluateFinancialDomainGuard({
      env,
      text: "分析一下我当前组合里科技股集中度风险和减仓方案",
      fetcher: async () => sseJsonResponse({ allowed: true, category: "portfolio_risk", reason: "portfolio risk" }),
    });
    assert.equal(allowed.allowed, true);
    assert.equal(allowed.category, "portfolio_risk");
  });
});
