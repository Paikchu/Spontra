import { z } from "zod";
import { readBusinessExplainerResponse } from "../../company/business/reader.ts";
import { D1SecRepository, getPublicFilingPage, readEventsResponse } from "../../company/earnings/index.ts";
import { readValuationResponse } from "../../company/valuation/reader.ts";
import {
  hydrateMacroSignalsFromSnapshot,
  hydrateMacroValuationPack,
  readLatestMacroSnapshotRecord,
  readMacroSeriesChartDetail,
} from "../../market/macro/index.ts";
import { listPublicResearch, readPublicResearch } from "../../market/shared/index.ts";
import {
  normalizeSymbolTicker,
  readPortfolioDashboard,
  type PortfolioDashboardResponse,
} from "../portfolio-risk/index.ts";
import { resolveProviders } from "../../../ai/providers/index.ts";
import { aiUsageFromMetrics, recordAiUsage } from "../../../ai/runs/usage.ts";
import { DeepSeekWebProvider } from "../../../ai/web-search/deepseek.ts";
import { SEC_DOMAIN } from "../../../foundation/sec-archive/sec-sources.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type {
  BrokerageStatusCard,
  GuardrailProposalCard,
  RebalanceActionInput,
  RebalanceSimCard,
  ReportLinkCard,
  UserAgentCard,
  UserBriefingTarget,
  UserRiskGuardrail,
  UserRiskGuardrailInput,
} from "./contract.ts";
import { buildPersonalizedMacroSignalDelivery } from "./macro-impact.ts";
import {
  evaluateMacroGuardrails,
  evaluateRiskGuardrails,
  isMacroGuardrailKind,
  normalizeGuardrailInput,
  simulatePortfolioRebalance,
} from "./simulator.ts";

export type UserAgentToolContext = {
  env: AnalysisEnv;
  userId: string;
  userHash: string;
  email: string;
  hasPortfolioAccess: boolean;
  watchlist: string[];
  operationId: string;
  readGuardrails(): UserRiskGuardrail[];
  upsertGuardrail(rule: UserRiskGuardrail): void;
  deleteGuardrail(ruleId: string): boolean;
  emitCard(card: UserAgentCard): void;
  onToolProgress(toolName: string, label: string, status: "running" | "done" | "error", detail?: string): void;
  getCachedPortfolio(): Promise<PortfolioDashboardResponse | null>;
};

export type UserAgentToolDef = {
  name: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  execute(args: unknown, signal?: AbortSignal): Promise<string>;
};

function toolLabelFor(name: string): string {
  switch (name) {
    case "get_portfolio_snapshot":
      return "正在核对实时持仓与敞口…";
    case "read_company_research":
      return "正在查阅站内个股估值与财报…";
    case "read_market_research":
      return "正在读取宏观、行业与资金面研报…";
    case "read_macro_monitor":
      return "正在读取实时宏观监控与国债收益率曲线…";
    case "manage_risk_guardrails":
      return "正在检查个人风控红线…";
    case "simulate_position_change":
      return "正在运行调仓前后敞口与压测推演…";
    case "attach_report_card":
      return "正在挂载站内分析报告卡片…";
    case "web_search":
      return "正在通过 DeepSeek 实时检索财经资讯…";
    case "web_fetch":
      return "正在读取财经网页正文…";
    case "run_quant_sandbox":
      return "正在 Python 沙箱执行定量测算…";
    default:
      return `正在执行 ${name}…`;
  }
}

function deepseekApiKeyOf(env: AnalysisEnv): string {
  return (
    resolveProviders(env).providers.find((p) => p.protocol === "deepseek" && p.hasKey)?.apiKey ||
    env.DEEPSEEK_API_KEY?.trim() ||
    ""
  );
}

function trimJsonResult(value: unknown, maxChars = 14_000): string {
  const raw = JSON.stringify(value);
  if (raw.length <= maxChars) return raw;
  return `${raw.slice(0, maxChars)}\n...[truncated ${raw.length - maxChars} chars]`;
}

const getPortfolioArgs = z.object({
  forceRefresh: z.boolean().optional(),
  includeOrdersAndTransactions: z.boolean().optional(),
});

const readCompanyArgs = z.object({
  ticker: z.string().min(1).max(16),
  sections: z.array(z.enum(["valuation", "filings", "business", "events"])).optional(),
});

const readMarketArgs = z.object({
  type: z.enum(["macro", "industry"]).optional(),
  reportId: z.string().min(1).max(160).optional(),
  limit: z.number().int().min(1).max(8).optional(),
});

const readMacroMonitorArgs = z.object({
  focus: z.enum(["all", "yield_curve", "signals", "valuation_pack", "series"]).optional(),
  seriesId: z.string().min(1).max(80).optional(),
  range: z.enum(["1m", "3m", "1y", "3y"]).optional(),
  emitCard: z.boolean().optional(),
});

const manageGuardrailArgs = z.object({
  operation: z.enum(["list", "propose", "apply", "delete"]),
  ruleId: z.string().optional(),
  kind: z
    .enum([
      "max_single_weight",
      "max_underlying_weight",
      "min_cash_pct",
      "min_margin_excess",
      "max_option_notional_pct",
      "price_below",
      "price_above",
      "macro_curve_10y_2y_below",
      "macro_curve_10y_3m_below",
      "macro_hy_oas_above",
      "macro_real_10y_above",
    ])
    .optional(),
  ticker: z.string().max(16).nullable().optional(),
  label: z.string().max(120).optional(),
  threshold: z.number().optional(),
  enabled: z.boolean().optional(),
  rationale: z.string().max(300).optional(),
});

const simulateArgs = z.object({
  title: z.string().max(80).optional(),
  summary: z.string().max(260).optional(),
  actions: z
    .array(
      z.object({
        ticker: z.string().min(1).max(16),
        positionId: z.string().nullable().optional(),
        action: z.enum(["trim_pct", "add_pct", "set_target_weight_pct", "delta_amount", "close_position"]),
        value: z.number(),
        note: z.string().max(120).nullable().optional(),
      }),
    )
    .min(1)
    .max(8),
});

const attachReportArgs = z.object({
  kind: z.enum(["filing", "valuation", "company_stream", "market_report", "macro_stage", "portfolio"]),
  ticker: z.string().max(16).nullable().optional(),
  filingKey: z.string().max(160).optional(),
  accessionNumber: z.string().max(40).nullable().optional(),
  form: z.string().max(24).nullable().optional(),
  researchKind: z.enum(["macro", "industry", "capital_flow"]).optional(),
  reportId: z.string().max(160).optional(),
  focusTab: z.string().max(40).nullable().optional(),
  seriesId: z.string().max(80).nullable().optional(),
  signalId: z.string().max(80).nullable().optional(),
  badge: z.string().max(32),
  title: z.string().max(120),
  summary: z.string().max(260),
  publishedAt: z.string().max(64).nullable().optional(),
});

const webSearchArgs = z.object({
  query: z.string().min(2).max(160),
  maxResults: z.number().int().min(1).max(8).optional(),
});

const webFetchArgs = z.object({
  url: z.string().url(),
});

const quantSandboxArgs = z.object({
  script: z.string().min(1).max(16_000),
  timeoutSec: z.number().int().min(5).max(120).optional(),
});

export function buildUserAgentTools(ctx: UserAgentToolContext): UserAgentToolDef[] {
  const wrap = (
    name: string,
    description: string,
    parameters: Record<string, unknown>,
    fn: (args: unknown, signal?: AbortSignal) => Promise<string>,
  ): UserAgentToolDef => ({
    name,
    label: toolLabelFor(name),
    description,
    parameters,
    async execute(args, signal) {
      const label = toolLabelFor(name);
      ctx.onToolProgress(name, label, "running");
      try {
        const out = await fn(args, signal);
        ctx.onToolProgress(name, label, "done");
        return out;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.onToolProgress(name, label, "error", msg.slice(0, 160));
        return JSON.stringify({ error: msg.slice(0, 400) });
      }
    },
  });

  return [
    wrap(
      "get_portfolio_snapshot",
      "Read the authenticated user's live/cached SnapTrade brokerage portfolio (read-only), including accounts, connections, positions with Spontra valuation links, exposure breakdown, margin buffer, stress tests, latest AI diagnosis, and current risk guardrail status.",
      {
        type: "object",
        properties: {
          forceRefresh: { type: "boolean", description: "Force refresh from SnapTrade if needed (default false)." },
          includeOrdersAndTransactions: { type: "boolean", description: "Include recent orders and transactions." },
        },
        additionalProperties: false,
      },
      async (rawArgs) => {
        const args = getPortfolioArgs.parse(rawArgs ?? {});
        if (!ctx.hasPortfolioAccess) {
          return JSON.stringify({
            available: false,
            reason: "当前账号未开通 SnapTrade 持仓直连，仅支持自选股与全市场投研分析。",
            watchlist: ctx.watchlist,
          });
        }
        const dashboard = args.forceRefresh
          ? (await readPortfolioDashboard(ctx.env, { forceRefresh: true })).dashboard
          : await ctx.getCachedPortfolio();
        if (!dashboard) {
          return JSON.stringify({ available: false, reason: "持仓快照暂时不可用。" });
        }

        // Emit brokerage status card automatically if a connection is disabled or accounts are stale.
        const broken = dashboard.connections.find((c) => c.disabled);
        if (broken) {
          const card: BrokerageStatusCard = {
            kind: "brokerage_status",
            cardId: `broker_${crypto.randomUUID().slice(0, 8)}`,
            brokerageName: broken.brokerageName,
            status: "disconnected",
            title: broken.brokerageName,
            subtitle: "券商只读授权已停用，请前往 SnapTrade 重新连接以恢复实时同步。",
            actionLabel: "前往持仓页查看",
            actionKind: "open_portfolio",
          };
          ctx.emitCard(card);
        } else if (!dashboard.configured) {
          ctx.emitCard({
            kind: "brokerage_status",
            cardId: `broker_${crypto.randomUUID().slice(0, 8)}`,
            brokerageName: "SnapTrade",
            status: "unconfigured",
            title: "券商只读通道未配置",
            subtitle: "后端尚未配置 SnapTrade Personal 凭证。",
            actionLabel: "查看持仓页",
            actionKind: "open_portfolio",
          });
        }

        const guardrails = ctx.readGuardrails();
        const hasMacroRule = guardrails.some((g) => g.enabled && isMacroGuardrailKind(g.kind));
        const macroSnap = hasMacroRule && ctx.env.DB
          ? await readLatestMacroSnapshotRecord(ctx.env.DB).catch(() => null)
          : null;
        const macroPack = macroSnap
          ? hydrateMacroValuationPack({
              pack: macroSnap.valuationPack,
              summary: macroSnap.summary,
              asOf: macroSnap.asOf,
            })
          : null;
        const evaluations = [
          ...evaluateRiskGuardrails(dashboard.snapshot, guardrails),
          ...evaluateMacroGuardrails(macroPack, guardrails),
        ];
        return trimJsonResult({
          configured: dashboard.configured,
          retrievedAt: dashboard.retrievedAt,
          baseCurrency: dashboard.baseCurrency,
          cache: dashboard.cache,
          partialFailures: dashboard.partialFailures,
          connections: dashboard.connections,
          accounts: dashboard.accounts.map((a) => ({
            accountId: a.accountId,
            brokerageName: a.brokerageName,
            displayName: a.displayName,
            cashOrMargin: a.cashOrMargin,
            primaryCurrency: a.primaryCurrency,
            estimatedBaseNetValue: a.estimatedBaseNetValue,
            allocationPct: a.allocationPct,
            positionsCount: a.positionsCount,
            isStale: a.isStale,
            balancesAsOf: a.balancesAsOf,
          })),
          snapshot: dashboard.snapshot
            ? {
                asOf: dashboard.snapshot.asOf,
                exposure: dashboard.snapshot.exposure,
                margin: dashboard.snapshot.margin,
                stressTests: dashboard.snapshot.stressTests,
                positions: dashboard.snapshot.positions.slice(0, 35).map((p) => ({
                  positionId: p.positionId,
                  brokerageName: p.brokerageName,
                  ticker: p.ticker,
                  displaySymbol: p.displaySymbol,
                  assetType: p.assetType,
                  quantity: p.quantity,
                  price: p.price,
                  costBasis: p.costBasis,
                  estimatedBaseMarketValue: p.estimatedBaseMarketValue,
                  unrealizedPnlPct: p.unrealizedPnlPct,
                  weightPct: p.weightPct,
                  currency: p.currency,
                  sector: p.sector,
                  beta: p.beta,
                  optionDetails: p.optionDetails,
                  researchLink: p.researchLink,
                })),
              }
            : null,
          latestDiagnosis: dashboard.diagnosis
            ? {
                asOf: dashboard.diagnosis.asOf,
                riskRating: dashboard.diagnosis.riskRating,
                headline: dashboard.diagnosis.headline,
                summary: dashboard.diagnosis.summary,
                topRisks: dashboard.diagnosis.topRisks,
                suggestedActions: dashboard.diagnosis.suggestedActions,
              }
            : null,
          marketContext: dashboard.marketContext,
          guardrails: guardrails.map((g) => ({
            ...g,
            evaluation: evaluations.find((e) => e.ruleId === g.ruleId) ?? null,
          })),
          ...(args.includeOrdersAndTransactions
            ? {
                recentOrders: dashboard.recentOrders.slice(0, 15),
                transactions: dashboard.transactions.slice(0, 20),
              }
            : {}),
        });
      },
    ),

    wrap(
      "read_company_research",
      "Read Spontra's published fundamental research from D1 for a company ticker: valuation fair value range & verdict, latest SEC filing analyses (10-K/10-Q/8-K), business explainer, and recent corporate events.",
      {
        type: "object",
        properties: {
          ticker: { type: "string", description: "Stock ticker symbol (e.g., uppercase US ticker)." },
          sections: {
            type: "array",
            items: { type: "string", enum: ["valuation", "filings", "business", "events"] },
            description: "Which sections to load (defaults to all).",
          },
        },
        required: ["ticker"],
        additionalProperties: false,
      },
      async (rawArgs) => {
        const args = readCompanyArgs.parse(rawArgs);
        if (!ctx.env.DB) return JSON.stringify({ error: "D1 database unavailable" });
        const ticker = normalizeSymbolTicker(args.ticker);
        if (!ticker) return JSON.stringify({ error: "Invalid ticker" });
        const sections = new Set(args.sections ?? ["valuation", "filings", "business", "events"]);
        const db = ctx.env.DB;
        const repo = new D1SecRepository(db);

        const [valuation, filings, business, events] = await Promise.all([
          sections.has("valuation") ? readValuationResponse(db, ticker).catch(() => null) : null,
          sections.has("filings")
            ? getPublicFilingPage(repo, ticker, null, "6", { showReports: true, includeReportBody: false }).catch(() => null)
            : null,
          sections.has("business") ? readBusinessExplainerResponse(db, ticker).catch(() => null) : null,
          sections.has("events") ? readEventsResponse(db, ticker).catch(() => null) : null,
        ]);

        const valReport = valuation?.report ?? null;
        const valLegacy = valReport as (Record<string, unknown> | null);
        return trimJsonResult({
          ticker,
          valuation: valReport
            ? {
                availability: valuation?.availability,
                outdated: valuation?.outdated,
                asOf: valReport.researchAsOf ?? valReport.generatedAt ?? (valLegacy?.asOf as string | null) ?? null,
                verdict: valReport.verdict ?? null,
                weightedScore: valReport.weightedScore ?? null,
                priceGuide: valuation?.priceGuide ?? (valLegacy?.priceGuide as unknown) ?? null,
                summary: valReport.sections?.summary ?? (valLegacy?.summary as string | null) ?? (valLegacy?.headline as string | null) ?? null,
                thesis: valReport.sections?.thesis ?? null,
                discountRate: valReport.model?.discountRate
                  ? {
                      value: valReport.model.discountRate.value,
                      basis: valReport.model.discountRate.basis,
                      components: valReport.model.discountRate.components ?? null,
                    }
                  : null,
                scenarios: valReport.model?.scenarios
                  ? {
                      bear: { perShare: valReport.model.scenarios.bear.result.perShare, probability: valReport.model.scenarios.bear.probability },
                      base: { perShare: valReport.model.scenarios.base.result.perShare, probability: valReport.model.scenarios.base.probability },
                      bull: { perShare: valReport.model.scenarios.bull.result.perShare, probability: valReport.model.scenarios.bull.probability },
                      range: valReport.model.range ?? null,
                    }
                  : (valLegacy?.scenarios as unknown) ?? null,
                macroAnchors: valReport.model?.macroAnchors ?? null,
                macroStressTests: valReport.model?.macroStressTests ?? null,
                sanityGates: (valReport.model?.gates ?? []).filter((g) => g.status !== "pass"),
              }
            : null,
          filings: filings
            ? filings.filings.slice(0, 6).map((f) => ({
                accessionNumber: f.accessionNumber,
                form: f.form,
                filingDate: f.filingDate,
                reportDate: f.reportDate,
                fiscalPeriod: f.fiscalPeriod ?? null,
                analysisStatus: f.analysisStatus,
                headline:
                  (f.analysis as { headline?: string } | null)?.headline ??
                  (f.summary as { headline?: string } | null)?.headline ??
                  f.description,
                summary:
                  (f.analysis as { summary?: string } | null)?.summary ??
                  (f.summary as { summary?: string; overview?: string } | null)?.summary ??
                  (f.summary as { overview?: string } | null)?.overview ??
                  null,
                hasReport: f.analysisStatus === "complete",
              }))
            : [],
          business: business?.explainer
            ? {
                summary: (business.explainer as Record<string, unknown>).summary ?? null,
                headline: (business.explainer as Record<string, unknown>).headline ?? null,
              }
            : null,
          events: events?.events
            ? {
                checkedAt: events.events.checkedAt ?? null,
                recent: (events.events.events ?? []).slice(0, 8).map((ev) => ({
                  date: ev.eventDate,
                  form: ev.form,
                  title: ev.title ?? ev.description,
                  summary: ev.summary,
                })),
              }
            : null,
        });
      },
    ),

    wrap(
      "read_market_research",
      "Read Spontra's published market-level research reports (macro, industry) from D1/R2.",
      {
        type: "object",
        properties: {
          type: { type: "string", enum: ["macro", "industry"] },
          reportId: { type: "string", description: "Optional specific reportId to read full details." },
          limit: { type: "number", minimum: 1, maximum: 8 },
        },
        additionalProperties: false,
      },
      async (rawArgs) => {
        const args = readMarketArgs.parse(rawArgs ?? {});
        if (!ctx.env.DB) return JSON.stringify({ error: "D1 database unavailable" });
        const pubEnv = { DB: ctx.env.DB, SEC_FILINGS: ctx.env.SEC_FILINGS };
        if (args.reportId) {
          const detail = await readPublicResearch(pubEnv, args.reportId).catch(() => null);
          return trimJsonResult({ status: detail?.status ?? "unavailable", report: detail?.report ?? null });
        }
        const list = await listPublicResearch(pubEnv, { type: args.type }).catch(() => null);
        const reports = (list?.reports ?? []).slice(0, args.limit ?? 5);
        const macroSnap = !args.type || args.type === "macro"
          ? await readLatestMacroSnapshotRecord(ctx.env.DB).catch(() => null)
          : null;
        const hydratedMacro = macroSnap
          ? hydrateMacroSignalsFromSnapshot({
              asOf: macroSnap.asOf,
              summary: macroSnap.summary,
              valuationPack: macroSnap.valuationPack,
            })
          : null;
        return trimJsonResult({
          status: list?.status ?? "unavailable",
          reports,
          ...(macroSnap && hydratedMacro
            ? {
                liveMacroMonitor: {
                  snapshotId: macroSnap.snapshotId,
                  asOf: macroSnap.asOf,
                  regime: macroSnap.regime,
                  liquidityRegime: macroSnap.summary.liquidityRegime ?? null,
                  yieldCurveAnalysis: hydratedMacro.yieldCurveAnalysis,
                  activeSignals: hydratedMacro.signals.filter((s) => s.active || s.severity !== "normal"),
                },
              }
            : {}),
        });
      },
    ),

    wrap(
      "read_macro_monitor",
      "Read Spontra's live multi-macro monitor engine from D1: US Treasury yield curve (3M-30Y), curve inversion detection (10Y-2Y, 10Y-3M, 30Y-2Y, 2Y-3M, consecutive inverted days, dynamics), all 7 active macro risk monitors (yield curve, credit spreads, real rates, USD liquidity, inflation, Sahm labor rule, volatility/positioning), frozen valuation anchors (10Y Rf, ERP, OAS, terminal growth ceiling, stress shocks), and optional historical series data. Can also emit a personalized MacroSignalCard directly into the conversation.",
      {
        type: "object",
        properties: {
          focus: {
            type: "string",
            enum: ["all", "yield_curve", "signals", "valuation_pack", "series"],
            description: "Which slice of macro telemetry to emphasize (defaults to 'all').",
          },
          seriesId: {
            type: "string",
            description: "Optional macro seriesId (e.g. 'macro_us_curve_10y_2y', 'macro_us_curve_10y_3m', 'macro_us_hy_oas') to fetch historical points.",
          },
          range: {
            type: "string",
            enum: ["1m", "3m", "1y", "3y"],
            description: "Time range when seriesId is provided (default '3m').",
          },
          emitCard: {
            type: "boolean",
            description: "Whether to emit a personalized MacroSignalCard into the chat stream when an active/notable signal is present.",
          },
        },
        additionalProperties: false,
      },
      async (rawArgs) => {
        const args = readMacroMonitorArgs.parse(rawArgs ?? {});
        if (!ctx.env.DB) return JSON.stringify({ error: "D1 database unavailable" });
        const db = ctx.env.DB;
        const [macroSnap, seriesDetail] = await Promise.all([
          readLatestMacroSnapshotRecord(db).catch(() => null),
          args.seriesId
            ? readMacroSeriesChartDetail({ DB: db }, args.seriesId, args.range ?? "3m").catch(() => null)
            : Promise.resolve(null),
        ]);
        if (!macroSnap) {
          return JSON.stringify({ available: false, reason: "宏观硬数据账本暂未完成同步。" });
        }

        const hydrated = hydrateMacroSignalsFromSnapshot({
          asOf: macroSnap.asOf,
          summary: macroSnap.summary,
          valuationPack: macroSnap.valuationPack,
        });
        const signals = hydrated.signals;
        const curveAnalysis = hydrated.yieldCurveAnalysis;
        const targetSignal =
          args.focus === "yield_curve"
            ? signals.find((s) => s.category === "yield_curve") ?? signals[0] ?? null
            : signals.find((s) => s.severity === "critical" || s.severity === "alert") ?? signals[0] ?? null;

        const focusAllowsAutoCard =
          args.focus === undefined || args.focus === "all" || args.focus === "yield_curve" || args.focus === "signals";
        const isHighPriorityTarget = Boolean(
          targetSignal && (targetSignal.severity === "critical" || targetSignal.severity === "alert"),
        );
        const isWatchOnFocusedMonitor = Boolean(
          targetSignal &&
            (args.focus === "yield_curve" || args.focus === "signals") &&
            (targetSignal.active || targetSignal.severity !== "normal"),
        );
        const shouldEmit =
          args.emitCard === true ||
          (args.emitCard !== false && focusAllowsAutoCard && (isHighPriorityTarget || isWatchOnFocusedMonitor));

        let emittedCardId: string | null = null;
        if (shouldEmit && targetSignal) {
          const dashboard = ctx.hasPortfolioAccess ? await ctx.getCachedPortfolio() : null;
          const candidateTickers = [
            ...(dashboard?.snapshot?.exposure.underlyingExposures.map((u) => u.ticker) ?? []),
            ...ctx.watchlist,
          ];
          const uniqueTickers = [...new Set(candidateTickers.map((t) => normalizeSymbolTicker(t)).filter(Boolean))].slice(0, 4);
          const companyValuations = await Promise.all(
            uniqueTickers.map(async (ticker) => ({
              ticker,
              valuation: await readValuationResponse(db, ticker).catch(() => null),
            })),
          );
          const delivery = buildPersonalizedMacroSignalDelivery({
            signal: targetSignal,
            yieldCurveAnalysis: curveAnalysis,
            portfolioDashboard: dashboard,
            companyValuations,
            watchlist: ctx.watchlist,
          });
          ctx.emitCard(delivery.card);
          emittedCardId = delivery.card.cardId;
        }

        return trimJsonResult({
          available: true,
          snapshotId: macroSnap.snapshotId,
          asOf: macroSnap.asOf,
          regime: macroSnap.regime,
          regimeConfidence: macroSnap.regimeConfidence,
          liquidityRegime: macroSnap.summary.liquidityRegime ?? null,
          liquiditySummary: macroSnap.summary.liquiditySummary ?? null,
          yieldCurveAnalysis: curveAnalysis,
          signals,
          valuationPack: macroSnap.valuationPack,
          anomalies: macroSnap.summary.anomalies,
          ...(seriesDetail ? { seriesDetail } : {}),
          ...(emittedCardId ? { emittedCardId } : {}),
        });
      },
    ),

    wrap(
      "manage_risk_guardrails",
      "List, propose (emit interactive confirmation card), apply directly (when user explicitly asks to set/update a rule), or delete personal portfolio & macro risk guardrails (including Treasury 10Y-2Y / 10Y-3M inversion, HY OAS, and 10Y real-rate thresholds).",
      {
        type: "object",
        properties: {
          operation: { type: "string", enum: ["list", "propose", "apply", "delete"] },
          ruleId: { type: "string" },
          kind: {
            type: "string",
            enum: [
              "max_single_weight",
              "max_underlying_weight",
              "min_cash_pct",
              "min_margin_excess",
              "max_option_notional_pct",
              "price_below",
              "price_above",
              "macro_curve_10y_2y_below",
              "macro_curve_10y_3m_below",
              "macro_hy_oas_above",
              "macro_real_10y_above",
            ],
          },
          ticker: { type: ["string", "null"] },
          label: { type: "string" },
          threshold: { type: "number" },
          enabled: { type: "boolean" },
          rationale: { type: "string" },
        },
        required: ["operation"],
        additionalProperties: false,
      },
      async (rawArgs) => {
        const args = manageGuardrailArgs.parse(rawArgs);
        const nowIso = new Date().toISOString();
        if (args.operation === "list") {
          const [dashboard, macroSnap] = await Promise.all([
            ctx.hasPortfolioAccess ? ctx.getCachedPortfolio() : Promise.resolve(null),
            ctx.env.DB ? readLatestMacroSnapshotRecord(ctx.env.DB).catch(() => null) : Promise.resolve(null),
          ]);
          const rules = ctx.readGuardrails();
          const evals = [
            ...evaluateRiskGuardrails(dashboard?.snapshot ?? null, rules),
            ...evaluateMacroGuardrails(macroSnap?.valuationPack ?? null, rules),
          ];
          return trimJsonResult({ guardrails: rules, evaluations: evals });
        }
        if (args.operation === "delete") {
          if (!args.ruleId) return JSON.stringify({ error: "ruleId is required for delete" });
          const removed = ctx.deleteGuardrail(args.ruleId);
          return JSON.stringify({ removed, ruleId: args.ruleId });
        }
        if (!args.kind || typeof args.threshold !== "number") {
          return JSON.stringify({ error: "kind and threshold are required for propose/apply" });
        }

        const inputRule: UserRiskGuardrailInput = {
          ...(args.ruleId ? { ruleId: args.ruleId } : {}),
          kind: args.kind,
          ticker: args.ticker ? normalizeSymbolTicker(args.ticker) : null,
          ...(args.label ? { label: args.label } : {}),
          threshold: args.threshold,
          enabled: args.enabled !== false,
        };

        if (args.operation === "propose") {
          const normalized = normalizeGuardrailInput(inputRule, nowIso);
          const card: GuardrailProposalCard = {
            kind: "guardrail_proposal",
            cardId: `grp_${crypto.randomUUID().slice(0, 8)}`,
            title: normalized.label,
            rationale: args.rationale?.trim() || "基于当前宏观与持仓波动风险建议设定的风控红线。",
            guardrail: {
              kind: normalized.kind,
              ticker: normalized.ticker,
              label: normalized.label,
              threshold: normalized.threshold,
              unit: normalized.unit,
              enabled: true,
            },
            appliedRuleId: null,
            decision: "pending",
          };
          ctx.emitCard(card);
          return JSON.stringify({ proposed: true, cardId: card.cardId, guardrail: card.guardrail });
        }

        // operation === "apply"
        const rule = normalizeGuardrailInput(inputRule, nowIso, args.ruleId);
        let evaluation = null;
        if (isMacroGuardrailKind(rule.kind)) {
          const macroSnap = ctx.env.DB ? await readLatestMacroSnapshotRecord(ctx.env.DB).catch(() => null) : null;
          evaluation = evaluateMacroGuardrails(macroSnap?.valuationPack ?? null, [rule])[0] ?? null;
        } else {
          const dashboard = ctx.hasPortfolioAccess ? await ctx.getCachedPortfolio() : null;
          evaluation = evaluateRiskGuardrails(dashboard?.snapshot ?? null, [rule])[0] ?? null;
        }
        if (evaluation) {
          rule.lastState = evaluation.nextState;
          rule.lastObservedValue = evaluation.observedValue;
          if (evaluation.nextState === "breached") rule.lastTriggeredAt = nowIso;
        }
        ctx.upsertGuardrail(rule);
        ctx.emitCard({
          kind: "guardrail_proposal",
          cardId: `grp_${crypto.randomUUID().slice(0, 8)}`,
          title: rule.label,
          rationale: args.rationale?.trim() || (isMacroGuardrailKind(rule.kind) ? "已按你的指令生效，后续宏观数据同步时将自动监控。" : "已按你的指令生效，后续持仓同步时将自动监控。"),
          guardrail: {
            ruleId: rule.ruleId,
            kind: rule.kind,
            ticker: rule.ticker,
            label: rule.label,
            threshold: rule.threshold,
            unit: rule.unit,
            enabled: rule.enabled,
          },
          appliedRuleId: rule.ruleId,
          decision: "accepted",
        });
        return JSON.stringify({ applied: true, guardrail: rule, evaluation });
      },
    ),

    wrap(
      "simulate_position_change",
      "Deterministically simulate proposed position adjustments (trim_pct, add_pct, set_target_weight_pct, delta_amount, close_position) on the user's real portfolio snapshot and emit an interactive Rebalance Simulation card comparing before/after exposure, concentration, margin buffer, and stress-test drawdowns.",
      {
        type: "object",
        properties: {
          title: { type: "string", description: "Short card title, e.g. '减仓 20% 风险推演'." },
          summary: { type: "string", description: "1-2 sentence takeaway on what this rebalance improves." },
          actions: {
            type: "array",
            minItems: 1,
            maxItems: 8,
            items: {
              type: "object",
              properties: {
                ticker: { type: "string" },
                positionId: { type: ["string", "null"] },
                action: {
                  type: "string",
                  enum: ["trim_pct", "add_pct", "set_target_weight_pct", "delta_amount", "close_position"],
                },
                value: { type: "number" },
                note: { type: ["string", "null"] },
              },
              required: ["ticker", "action", "value"],
              additionalProperties: false,
            },
          },
        },
        required: ["actions"],
        additionalProperties: false,
      },
      async (rawArgs) => {
        const args = simulateArgs.parse(rawArgs);
        if (!ctx.hasPortfolioAccess) {
          return JSON.stringify({ error: "当前账号未接入真实持仓，无法基于实盘快照进行调仓推演。" });
        }
        const dashboard = await ctx.getCachedPortfolio();
        if (!dashboard?.snapshot || dashboard.snapshot.positions.length === 0) {
          return JSON.stringify({ error: "当前没有可供推演的持仓头寸。" });
        }
        const actions: RebalanceActionInput[] = args.actions.map((a) => ({
          ticker: normalizeSymbolTicker(a.ticker),
          positionId: a.positionId ?? null,
          action: a.action,
          value: a.value,
          note: a.note ?? null,
        }));
        const simulation = simulatePortfolioRebalance(dashboard.snapshot, actions, dashboard.marketContext);
        const card: RebalanceSimCard = {
          kind: "rebalance_sim",
          cardId: `sim_${crypto.randomUUID().slice(0, 8)}`,
          title: args.title?.trim() || "调仓前后风控推演",
          summary: args.summary?.trim() || simulation.appliedSummary.join("；"),
          simulation,
          editable: true,
        };
        ctx.emitCard(card);
        return trimJsonResult({ cardId: card.cardId, simulation });
      },
    ),

    wrap(
      "attach_report_card",
      "Attach an interactive deep-link card in the conversation stream so the user can tap directly into the full Spontra company filing report, valuation stage, market report, live macro stage, or portfolio stage.",
      {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["filing", "valuation", "company_stream", "market_report", "macro_stage", "portfolio"] },
          ticker: { type: ["string", "null"] },
          filingKey: { type: "string" },
          accessionNumber: { type: ["string", "null"] },
          form: { type: ["string", "null"] },
          researchKind: { type: "string", enum: ["macro", "industry", "capital_flow"] },
          reportId: { type: "string" },
          focusTab: { type: ["string", "null"] },
          seriesId: { type: ["string", "null"] },
          signalId: { type: ["string", "null"] },
          badge: { type: "string" },
          title: { type: "string" },
          summary: { type: "string" },
          publishedAt: { type: ["string", "null"] },
        },
        required: ["kind", "badge", "title", "summary"],
        additionalProperties: false,
      },
      async (rawArgs) => {
        const args = attachReportArgs.parse(rawArgs);
        const ticker = args.ticker ? normalizeSymbolTicker(args.ticker) : null;
        let target: UserBriefingTarget;
        if (args.kind === "filing" && ticker && (args.filingKey || args.accessionNumber)) {
          target = {
            kind: "filing",
            ticker,
            filingKey: args.filingKey || args.accessionNumber || "",
            accessionNumber: args.accessionNumber ?? null,
            form: args.form ?? null,
            title: args.title,
          };
        } else if (args.kind === "valuation" && ticker) {
          target = { kind: "valuation", ticker };
        } else if (args.kind === "company_stream" && ticker) {
          target = { kind: "company_stream", ticker };
        } else if (args.kind === "market_report" && args.reportId) {
          target = {
            kind: "market_report",
            researchKind: args.researchKind ?? "macro",
            reportId: args.reportId,
            title: args.title,
          };
        } else if (args.kind === "macro_stage") {
          target = {
            kind: "macro_stage",
            focusTab: args.focusTab ?? null,
            seriesId: args.seriesId ?? null,
            signalId: args.signalId ?? null,
          };
        } else {
          target = { kind: "portfolio" };
        }
        const card: ReportLinkCard = {
          kind: "report_link",
          cardId: `rep_${crypto.randomUUID().slice(0, 8)}`,
          badge: args.badge,
          title: args.title,
          summary: args.summary,
          ticker,
          publishedAt: args.publishedAt ?? null,
          target,
        };
        ctx.emitCard(card);
        return JSON.stringify({ attached: true, cardId: card.cardId });
      },
    ),

    wrap(
      "web_search",
      "Search the live web using DeepSeek's official Search API for real-time financial news, market moves, earnings commentary, macro releases, and industry developments. Never use for SEC EDGAR filings (use read_company_research instead).",
      {
        type: "object",
        properties: {
          query: { type: "string", description: "Concise financial search query." },
          maxResults: { type: "number", minimum: 1, maximum: 8 },
        },
        required: ["query"],
        additionalProperties: false,
      },
      async (rawArgs, signal) => {
        const args = webSearchArgs.parse(rawArgs);
        const apiKey = deepseekApiKeyOf(ctx.env);
        if (!apiKey) return JSON.stringify({ error: "DeepSeek official API key is not configured for web search." });
        const provider = new DeepSeekWebProvider({
          apiKey,
          signal,
          record: (call) =>
            recordAiUsage(
              ctx.env,
              aiUsageFromMetrics(
                { stage: call.stage, model: "search-fetch-api", ...(call.error ? { error: call.error } : {}) },
                {
                  at: new Date(Date.now() - call.durationMs).toISOString(),
                  durationMs: call.durationMs,
                  provider: "deepseek",
                  kind: "user-chat",
                  searchCalls: call.searchCalls,
                  userHash: ctx.userHash,
                  conversationId: ctx.operationId,
                },
              ),
            ),
        });
        const data = await provider.search({
          query: args.query,
          maxResults: args.maxResults ?? 6,
          excludeDomains: [SEC_DOMAIN],
        });
        return trimJsonResult({
          query: args.query,
          hits: data.results.map((h) => ({
            title: h.title,
            url: h.url,
            snippet: h.snippet,
            publishedAt: h.publishedAt,
          })),
        });
      },
    ),

    wrap(
      "web_fetch",
      "Fetch full markdown content of a public financial news/article URL returned by web_search via DeepSeek's official Fetch API.",
      {
        type: "object",
        properties: {
          url: { type: "string", description: "Public HTTPS URL from web_search results." },
        },
        required: ["url"],
        additionalProperties: false,
      },
      async (rawArgs, signal) => {
        const args = webFetchArgs.parse(rawArgs);
        const apiKey = deepseekApiKeyOf(ctx.env);
        if (!apiKey) return JSON.stringify({ error: "DeepSeek official API key is not configured for web fetch." });
        const provider = new DeepSeekWebProvider({
          apiKey,
          signal,
          record: (call) =>
            recordAiUsage(
              ctx.env,
              aiUsageFromMetrics(
                { stage: call.stage, model: "search-fetch-api", ...(call.error ? { error: call.error } : {}) },
                {
                  at: new Date(Date.now() - call.durationMs).toISOString(),
                  durationMs: call.durationMs,
                  provider: "deepseek",
                  kind: "user-chat",
                  searchCalls: 0,
                  userHash: ctx.userHash,
                  conversationId: ctx.operationId,
                },
              ),
            ),
        });
        const data = await provider.fetchContent({ url: args.url });
        return trimJsonResult({ url: data.url, text: data.text.slice(0, 12_000) });
      },
    ),

    wrap(
      "run_quant_sandbox",
      "Run a Python 3.12 quantitative analysis script inside the isolated SpontraSandbox container (on-demand) for complex portfolio math, option payoff curves, VaR/Monte Carlo, or custom sensitivity models. Inputs are pre-mounted at /workspace/in/portfolio.json and /workspace/in/guardrails.json.",
      {
        type: "object",
        properties: {
          script: { type: "string", description: "Self-contained Python 3 script to execute." },
          timeoutSec: { type: "number", minimum: 5, maximum: 120 },
        },
        required: ["script"],
        additionalProperties: false,
      },
      async (rawArgs) => {
        quantSandboxArgs.parse(rawArgs);
        return JSON.stringify({
          error: "SpontraSandbox container binding has been retired; use built-in analytical tools or simulate_position_change.",
        });
      },
    ),
  ];
}
