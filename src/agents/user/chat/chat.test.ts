import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defaultProviderFor, effectiveProviderFor, modelFor, reasoningFor } from "../../../ai/config.ts";
import { OPENROUTER_BASE_URL, type StoredProvider } from "../../../ai/providers/index.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { MacroValuationPack } from "../../../foundation/macro/index.ts";
import type { PortfolioRiskSnapshot } from "../portfolio-risk/index.ts";
import { splitIntoDotsBubbles, visualAnswerText } from "./bubbles.ts";
import { evaluateFinancialDomainGuard, sanitizeUserChatAttachments, wantsRebalanceCard } from "./guard.ts";
import { chatSurface } from "./a2ui.ts";
import type { RebalanceSimCard, ReportLinkCard } from "./contract.ts";
import { adaptUserAgentSseEventForClient } from "./macro-impact.ts";
import {
  evaluateMacroGuardrails,
  evaluateRiskGuardrails,
  normalizeGuardrailInput,
  simulatePortfolioRebalance,
} from "./simulator.ts";

function sseJsonResponse(jsonBody: unknown, model = "meta/muse-ember"): Response {
  const chunk = `data: ${JSON.stringify({
    id: "chatcmpl_test",
    object: "chat.completion.chunk",
    created: 1700000000,
    model,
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

describe("read-only chat surfaces", () => {
  it("keeps ordinary citations but never displays partial or complete model-generated images", () => {
    const citation = "年报见[原文](https://www.sec.gov/)。";
    for (const image of ["![比较图](https://invalid.example/chart?data=1)", '<img src="https://invalid.example/p">']) {
      for (let i = 0; i <= image.length; i++) {
        assert.equal(visualAnswerText(citation + "\n" + image.slice(0, i), true), citation);
      }
      assert.equal(visualAnswerText(citation + image + "\n下一段。"), citation + "\n下一段。");
      assert.equal(visualAnswerText(citation + "\n" + image.slice(0, -1)), citation);
    }
  });

  it("requires an explicit scenario and honors text-only requests over a quick action", () => {
    const guard = { allowed: true, category: "portfolio_risk", reason: "" };
    const shortcut = [{ kind: "rebalance_request" as const, label: "调仓推演" }];
    assert.equal(wantsRebalanceCard(guard, "什么是仓位？", []), false);
    assert.equal(wantsRebalanceCard(guard, "", shortcut), true);
    assert.equal(wantsRebalanceCard({ ...guard, rebalancePreview: true }, "不要卡片，文字即可。", shortcut), false);
  });

  it("binds only a verified private report with a measurement and keeps old links intact", () => {
    const reportId = "pr_" + "f".repeat(32);
    const card: ReportLinkCard = {
      kind: "report_link", cardId: reportId, target: { kind: "private_research", reportId },
      title: "样本", summary: "已核对 2 处原文", badge: "深度研究", ticker: null, publishedAt: null,
    };
    assert.equal(chatSurface(card), undefined);
    const measured: ReportLinkCard = { ...card, impactPreview: {
      target: "样本企业", horizon: "下一年", metric: "毛利率", unit: "%", base: 0, stress: -12,
    } };
    const ui = chatSurface(measured)!.createSurface;
    assert.deepEqual(ui.dataModel, {
      title: card.title, target: "样本企业", horizon: "下一年",
      metric: "毛利率", unit: "%", base: "0", stress: "-12",
    });
    assert.deepEqual(ui.components, [
      { id: "root", component: "Column", children: Object.keys(ui.dataModel) },
      ...Object.keys(ui.dataModel).map(id => ({ id, component: "Text", text: { "@path": "/" + id } })),
    ]);
    assert.equal(chatSurface({ ...measured, cardId: "other" }), undefined);
    assert.equal(chatSurface({ ...measured, target: { kind: "portfolio" } }), undefined);
  });

  it("omits a missing stress scenario, rejects nonfinite metrics and gates replay on current access", () => {
    const sim = simulatePortfolioRebalance(sampleSnapshot(), [{ ticker: "BETA", action: "trim_pct", value: 40 }]);
    const card: RebalanceSimCard = { kind: "rebalance_sim", cardId: "sim_test", title: "试算", summary: "",
      editable: true, simulation: { ...sim, stressComparison: [] } };
    const ui = chatSurface(card)!.createSurface;
    assert.deepEqual(Object.keys(ui.dataModel), ["title","top1WeightPct","cashWeightPct","netExposure","leverageRatio"]);
    const event = { type: "card" as const, operationId: "test", card };
    const capabilities = { supportsMacroSignalCard: true, supportsPrivateResearch: true,
      supportsCompanionV1: true, supportsA2UI: true, hasPortfolioAccess: false };
    assert.equal(adaptUserAgentSseEventForClient(event, capabilities), null);
    const old = { ...card, summary: "旧摘要", simulation: { ...card.simulation, appliedSummary: ["旧说明"] } };
    const replay = adaptUserAgentSseEventForClient({ ...event, card: old }, {
      ...capabilities, supportsCharts: true, hasPortfolioAccess: true,
    });
    assert.ok(replay?.type === "card" && replay.card.kind === "rebalance_sim");
    assert.ok(!("summary" in replay.card) && !("appliedSummary" in replay.card.simulation));
    assert.deepEqual(old.simulation.appliedSummary, ["旧说明"]);
    card.simulation.after.netExposure = NaN;
    assert.equal(chatSurface(card), undefined);
  });
});

describe("user/chat simulator and guardrails", () => {
  it("recomputes a missing stress baseline from the original snapshot instead of reporting zero", () => {
    const snapshot = sampleSnapshot();
    snapshot.stressTests = [];
    const result = simulatePortfolioRebalance(snapshot, [{ ticker: "BETA", action: "trim_pct", value: 40 }]);
    const row = result.stressComparison.find(s => s.scenarioId === "market_pullback_15")!;
    assert.equal(row.beforeDrawdownPct, -17.4);
    assert.equal(row.beforePnl, -17_400);
    assert.equal(row.deltaPnl, row.afterPnl - row.beforePnl);
    assert.deepEqual(snapshot.stressTests, []);
  });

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
    const coverSim = simulatePortfolioRebalance(shortSnap, [{ ticker: "BETA", action: "delta_amount", value: 10_000 }]);
    assert.equal(coverSim.after.cashTotal, 70_000);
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

  it("simulates short-to-long flips and new synthetic positions for set_target_weight_pct and delta_amount", () => {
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

    // set_target_weight_pct: short-to-long flip
    const flipTargetSim = simulatePortfolioRebalance(shortSnap, [
      { ticker: "BETA", action: "set_target_weight_pct", value: 15 },
    ]);
    assert.equal(flipTargetSim.after.cashTotal, 45_000);
    assert.equal(flipTargetSim.after.grossExposure, 55_000);
    assert.equal(flipTargetSim.after.netExposure, 55_000);
    assert.deepEqual(flipTargetSim.tickerDeltas[0], {
      ticker: "BETA",
      beforeWeightPct: 50,
      afterWeightPct: 15,
      deltaAmountBase: 35_000,
    });

    // set_target_weight_pct: new ticker
    const newTargetSim = simulatePortfolioRebalance(base, [
      { ticker: "GAMMA", action: "set_target_weight_pct", value: 10 },
    ]);
    assert.equal(newTargetSim.after.cashTotal, 0);
    assert.equal(newTargetSim.after.grossExposure, 100_000);
    assert.equal(newTargetSim.after.netExposure, 100_000);
    assert.deepEqual(newTargetSim.tickerDeltas[0], {
      ticker: "GAMMA",
      beforeWeightPct: 0,
      afterWeightPct: 10,
      deltaAmountBase: 10_000,
    });

    // delta_amount: short-to-long flip
    const flipDeltaSim = simulatePortfolioRebalance(shortSnap, [
      { ticker: "BETA", action: "delta_amount", value: 32_000 },
    ]);
    assert.equal(flipDeltaSim.after.cashTotal, 48_000);
    assert.equal(flipDeltaSim.after.grossExposure, 52_000);
    assert.equal(flipDeltaSim.after.netExposure, 52_000);
    assert.deepEqual(flipDeltaSim.tickerDeltas[0], {
      ticker: "BETA",
      beforeWeightPct: 50,
      afterWeightPct: 12,
      deltaAmountBase: 32_000,
    });

    // delta_amount: new positive ticker
    const newLongDeltaSim = simulatePortfolioRebalance(base, [
      { ticker: "GAMMA", action: "delta_amount", value: 8_000 },
    ]);
    assert.equal(newLongDeltaSim.after.cashTotal, 2_000);
    assert.equal(newLongDeltaSim.after.grossExposure, 98_000);
    assert.equal(newLongDeltaSim.after.netExposure, 98_000);
    assert.deepEqual(newLongDeltaSim.tickerDeltas[0], {
      ticker: "GAMMA",
      beforeWeightPct: 0,
      afterWeightPct: 8,
      deltaAmountBase: 8_000,
    });

    // delta_amount: new negative ticker (synthetic short)
    const newShortDeltaSim = simulatePortfolioRebalance(base, [
      { ticker: "DELTA", action: "delta_amount", value: -12_000 },
    ]);
    assert.equal(newShortDeltaSim.after.cashTotal, 22_000);
    assert.equal(newShortDeltaSim.after.cashWeightPct, 22);
    assert.equal(newShortDeltaSim.after.grossExposure, 102_000);
    assert.equal(newShortDeltaSim.after.netExposure, 78_000);
    assert.deepEqual(newShortDeltaSim.tickerDeltas[0], {
      ticker: "DELTA",
      beforeWeightPct: 0,
      afterWeightPct: 12,
      deltaAmountBase: -12_000,
    });
  });

  it("tracks newlyBreached transitions across risk and macro guardrails", () => {
    const snap = sampleSnapshot();
    const nowIso = "2026-12-11T21:00:00Z";

    const riskRules = [
      { ...normalizeGuardrailInput({ kind: "max_single_weight", ticker: "BETA", threshold: 35 }, nowIso), lastState: "ok" as const },
      { ...normalizeGuardrailInput({ kind: "min_cash_pct", threshold: 15 }, nowIso), lastState: "breached" as const },
      { ...normalizeGuardrailInput({ kind: "min_margin_excess", threshold: 50_000 }, nowIso), lastState: "breached" as const },
      { ...normalizeGuardrailInput({ kind: "max_option_notional_pct", threshold: 25 }, nowIso), lastState: "ok" as const },
    ];
    const riskResults = evaluateRiskGuardrails(snap, riskRules);
    assert.equal(riskResults.length, 4);
    assert.deepEqual(
      riskResults.map((r) => [r.previousState, r.nextState, r.newlyBreached]),
      [
        ["ok", "breached", true],
        ["breached", "breached", false],
        ["breached", "ok", false],
        ["ok", "ok", false],
      ],
    );

    const macroPack = {
      discountAnchors: {
        curveSlope10y2yBps: -25,
        curveSlope10y3mBps: 15,
        hyOasBps: 500,
        realRate10y: 0.015,
      },
    } as unknown as MacroValuationPack;
    const macroRules = [
      { ...normalizeGuardrailInput({ kind: "macro_curve_10y_2y_below", threshold: 0 }, nowIso), lastState: "ok" as const },
      { ...normalizeGuardrailInput({ kind: "macro_hy_oas_above", threshold: 450 }, nowIso), lastState: "breached" as const },
      { ...normalizeGuardrailInput({ kind: "macro_curve_10y_3m_below", threshold: 0 }, nowIso), lastState: "breached" as const },
      { ...normalizeGuardrailInput({ kind: "macro_real_10y_above", threshold: 2.5 }, nowIso), lastState: "ok" as const },
    ];
    const macroResults = evaluateMacroGuardrails(macroPack, macroRules);
    assert.equal(macroResults.length, 4);
    assert.deepEqual(
      macroResults.map((r) => [r.previousState, r.nextState, r.newlyBreached]),
      [
        ["ok", "breached", true],
        ["breached", "breached", false],
        ["breached", "ok", false],
        ["ok", "ok", false],
      ],
    );
  });
});

describe("user/chat provider routing and financial guard", () => {
  function testProviders(): StoredProvider[] {
    return [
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
  }
  const stored = testProviders();
  const envWithMuse = { AI_PROVIDERS: JSON.stringify(stored) };

  it("uses Luna for all UserAgent roles while preserving the global model and explicit overrides", () => {
    for (const tool of ["user-chat", "user-chat-guard", "user-briefing"] as const) {
      assert.equal(defaultProviderFor(envWithMuse, tool).id, "p1");
      assert.equal(modelFor(envWithMuse, tool), "gpt-6-luna");
      assert.equal(reasoningFor(envWithMuse, tool), tool === "user-chat-guard" ? "off" : "low");
      const legacy = { ...envWithMuse, AI_TOOL_SETTINGS: JSON.stringify({ [tool]: { model: stored[3]!.modelName } }) };
      assert.equal(effectiveProviderFor(legacy, tool), "openrouter-muse");
    }
    assert.equal(modelFor(envWithMuse, "portfolio-risk"), "gpt-6.1-terra");
  });

  it("requires a keyed, enabled official OpenAI endpoint for Luna", () => {
    for (const override of [
      { apiKey: " " }, { enabled: false }, { baseUrl: "https://api.openai.com.example.org/v1" },
      { baseUrl: "http://api.openai.com/v1" }, { baseUrl: "https://api.openai.com/custom" },
    ]) {
      const env = { AI_PROVIDERS: JSON.stringify(stored.map(p => p.providerId === "p1" ? { ...p, ...override } : p)) };
      assert.equal(defaultProviderFor(env, "user-chat").id, "p2");
      assert.equal(defaultProviderFor(env, "user-chat-guard").id, "p2");
      assert.equal(defaultProviderFor(env, "user-briefing").id, "openrouter-muse");
    }
  });

  it("without OpenAI, defaults only chat and its guard to the configured official DeepSeek endpoint", () => {
    const withoutKey = stored.map(p => p.providerId === "p1" ? { ...p, apiKey: "" } : p);
    const envWithMuse = { AI_PROVIDERS: JSON.stringify(withoutKey) };
    assert.equal(defaultProviderFor(envWithMuse, "user-chat").id, "p2");
    assert.equal(defaultProviderFor(envWithMuse, "user-chat-guard").id, "p2");
    assert.equal(defaultProviderFor(envWithMuse, "user-briefing").id, "openrouter-muse");
    assert.equal(defaultProviderFor(envWithMuse, "portfolio-risk").id, "p1");
    assert.equal(reasoningFor(envWithMuse, "user-chat"), "high");
    assert.equal(reasoningFor(envWithMuse, "user-chat-guard"), "low");

    const envWithoutMuse = { AI_PROVIDERS: JSON.stringify(withoutKey.slice(0, 3)) };
    assert.equal(defaultProviderFor(envWithoutMuse, "user-chat").id, "p2");
    assert.equal(defaultProviderFor(envWithoutMuse, "user-briefing").id, "p2");
    assert.equal(defaultProviderFor(envWithoutMuse, "user-chat-guard").id, "p2");
  });

  it("requires an enabled, keyed official URL before preferring it over Muse", () => {
    for (const override of [
      { apiKey: " " }, { enabled: false }, { baseUrl: "https://api.deepseek.com.example.org" },
      { baseUrl: "http://api.deepseek.com" }, { baseUrl: "https://api.deepseek.com/custom" },
    ]) {
      const env = { AI_PROVIDERS: JSON.stringify(stored.slice(1).map(p => p.providerId === "p2" ? { ...p, ...override } : p)) };
      assert.equal(defaultProviderFor(env, "user-chat").id, "openrouter-muse");
      assert.equal(defaultProviderFor(env, "user-chat-guard").id, "openrouter-muse");
    }
  });

  it("does not substitute virtual Muse for an OpenAI guard when both keys are configured", async () => {
    const verdict = await evaluateFinancialDomainGuard({
      env: { OPENAI_API_KEY: "sk-unit-openai", OPENROUTER_API_KEY: "test-router" } as AnalysisEnv,
      text: "现金流是什么？",
      fetcher: async (url, init) => {
        assert.equal(String(url), "https://api.openai.com/v1/chat/completions");
        assert.equal(JSON.parse(String(init?.body)).reasoning_effort, "none");
        return sseJsonResponse({ allowed: true, category: "equity" }, "gpt-6-luna");
      },
    });
    assert.equal(verdict.allowed, true);
    assert.equal(verdict.providerId, "openai");
  });

  it("respects explicit provider, model and effort choices for chat and its guard", async () => {
    const env = { ...envWithMuse, AI_TOOL_SETTINGS: JSON.stringify({
      "user-chat": { providerId: "p3", effort: "off" },
      "user-chat-guard": { providerId: "openrouter-muse", effort: "medium" },
    }) };
    assert.equal(effectiveProviderFor(env, "user-chat"), "p3");
    assert.equal(modelFor(env, "user-chat"), stored[2]!.modelName);
    assert.equal(reasoningFor(env, "user-chat"), "off");
    const verdict = await evaluateFinancialDomainGuard({
      env: env as unknown as AnalysisEnv, text: "行业增速如何？",
      fetcher: async (url, init) => {
        assert.equal(String(url), OPENROUTER_BASE_URL + "/chat/completions");
        assert.deepEqual(JSON.parse(String(init?.body)).reasoning, { effort: "medium" });
        return sseJsonResponse({ allowed: true, category: "industry_supply_chain" });
      },
    });
    assert.equal(verdict.allowed, true);
    assert.equal(verdict.providerId, "openrouter-muse");
    const legacy = { ...envWithMuse, AI_TOOL_SETTINGS: JSON.stringify({ "user-chat": { model: stored[3]!.modelName } }) };
    assert.equal(effectiveProviderFor(legacy, "user-chat"), "openrouter-muse");
  });

  it("keeps the guard on the official route with both keys and sends low reasoning and JSON mode", async () => {
    const keys = { DEEPSEEK_API_KEY: "test-official", OPENROUTER_API_KEY: "test-router" };
    const v1 = { ...stored[1]!, baseUrl: "https://api.deepseek.com/v1/", apiKey: "" };
    for (const [env, endpoint] of [
      [keys, "https://api.deepseek.com/chat/completions"],
      [{ ...keys, AI_PROVIDERS: JSON.stringify([v1]) }, "https://api.deepseek.com/v1/chat/completions"],
    ] as const) {
      const calls: string[] = [];
      const verdict = await evaluateFinancialDomainGuard({
        env: env as unknown as AnalysisEnv, text: "目前 AI 渗透率如何？",
        fetcher: async (url, init) => {
          calls.push(String(url));
          const body = JSON.parse(String(init?.body));
          assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-official");
          assert.equal(body.model, "deepseek-flash");
          assert.equal(body.reasoning_effort, "low");
          assert.deepEqual(body.thinking, { type: "enabled" });
          assert.deepEqual(body.response_format, { type: "json_object" });
          assert.equal(body.provider, undefined);
          return sseJsonResponse({ allowed: true, category: "industry_supply_chain" }, body.model);
        },
      });
      assert.deepEqual(calls, [endpoint]);
      assert.equal(verdict.allowed, true);
    }
  });

  it("delegates short research questions but respects opt-outs, a failed guard, and personal context", async () => {
    const research = { scope: "industry", topic: "算力供需如何变化？" };
    const classify = (text: string, options: Record<string, unknown> = {}, personal = false) => evaluateFinancialDomainGuard({
      env: { DEEPSEEK_API_KEY: "test-official" } as AnalysisEnv, text,
      attachments: personal ? [{ kind: "portfolio_snapshot", label: "持仓" }] : [],
      fetcher: async () => sseJsonResponse({ allowed: true, category: "industry_supply_chain", research, ...options }),
    });
    const question = "算力过剩论是真是假？";
    assert.deepEqual((await classify(question)).research, research);
    for (const options of [{ allowed: false }, { research: null }, { research: {} }, { category: "portfolio_risk" },
      { research: { ...research, topic: "我的持仓成本" } }]) {
      assert.equal((await classify(question, options)).research, undefined);
    }
    assert.equal((await classify("不要深度研究，" + question)).research, undefined);
    assert.equal((await classify(question, {}, true)).research, undefined);
  });

  it("passes the current table through the financial guard without granting permission or leaking prior data", async () => {
    for (const [text, allowed] of [
      ["对比客户成本\n客户组,服务成本(元)\n甲,7\n乙,12", true],
      ["对比用时\n选手,秒\n甲,7\n乙,12", false],
    ] as const) {
      let calls = 0;
      const result = await evaluateFinancialDomainGuard({
        env: { DEEPSEEK_API_KEY: "test-official" } as AnalysisEnv, text,
        recentContext:["an earlier private answer"],
        fetcher: async (_url, init) => {
          const payload = JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
          assert.deepEqual(payload.recentContext, []);
          assert.equal(payload.numericTable.rows, 2);
          assert.equal(payload.userMessage, text);
          calls++;
          return sseJsonResponse({allowed, category: allowed ? "equity" : "off_topic", visual:true});
        },
      });
      assert.equal(calls,1);
      assert.equal(result.allowed,allowed);
      assert.equal(result.visual,allowed ? true : undefined);
    }
  });

  it("looks up a published price range without scheduling research, but honors explicit requests to verify it", async () => {
    const classify = (text: string) => evaluateFinancialDomainGuard({
      env: { DEEPSEEK_API_KEY: "test-official" } as AnalysisEnv, text,
      fetcher: async () => sseJsonResponse({
        allowed: true, category: "equity", visual: true,
        research: { scope: "company", topic: "Compare TEST closing price with its valuation estimates" },
      }),
    });
    const lookup = await classify("How does TEST’s closing price compare with the bear, base and bull estimates?");
    assert.equal(lookup.visual, true);
    assert.equal(lookup.research, undefined);
    const verify = await classify("请独立验证 TEST 估值区间与股价的差距是否合理。");
    assert.equal(verify.research?.scope, "company");
  });

  it("a chart request cannot be diverted into an unrelated research job by a dual guard verdict", async () => {
    const classify = (text: string) => evaluateFinancialDomainGuard({
      env: { DEEPSEEK_API_KEY: "test-official" } as AnalysisEnv, text,
      fetcher: async () => sseJsonResponse({
        allowed: true, category: "equity", visual: true,
        research: { scope: "company", topic: "Compare quarterly operating margins" },
      }),
    });
    const question = "比较甲乙两家企业过去八季的营业利润率走势，列出最近四季的明细。";
    const lookup = await classify(question);
    assert.equal(lookup.research, undefined);
    assert.equal(lookup.visual, true);
    assert.equal((await classify(question + "请独立验证这个差距的原因。")).research?.scope,"company");
  });

  it("does not delegate an invented cutoff and keeps an explicitly requested historical period", async () => {
    const topic = "消费需求是否在 2024 年见顶？";
    const seen: string[] = [];
    const classify = (text: string) => evaluateFinancialDomainGuard({
      env: { DEEPSEEK_API_KEY: "test-official" } as AnalysisEnv, text,
      fetcher: async (_url, init) => {
        const prompt = JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
        seen.push(prompt.currentDate);
        return sseJsonResponse({ allowed: true, category: "industry_supply_chain",
          research: { scope: "industry", topic: prompt.correction ? text : topic } });
      },
    });
    const undated = "消费需求见顶了吗？";
    assert.equal((await classify(undated)).research?.topic, undated);
    assert.equal(seen.length, 2);
    assert.equal(seen[0], new Date().toISOString().slice(0, 10));
    assert.equal((await classify(topic)).research?.topic, topic);
    assert.equal(seen.length, 3);
  });

  it("still uses virtual Muse when only an OpenRouter key is available", async () => {
    let requestedUrl = "";
    const captured: { body: Record<string, unknown> | null } = { body: null };
    const env = {
      OPENROUTER_API_KEY: "or-test-key-9999",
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
