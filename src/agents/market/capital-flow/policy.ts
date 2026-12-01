import { z } from "zod";
import { defineTool } from "../../../ai/tools/registry.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { PublicResearchDraft } from "../shared/contract.ts";
import type { MarketResearchStrategy, PublicResearchState } from "../shared/engine.ts";
import { CAPITAL_FLOW_PILLAR_META } from "./catalog.ts";
import type { CapitalFlowHarnessConfig, FrozenFlowLedger } from "./contract.ts";
import { readFrozenLedger } from "./snapshot.ts";
import { compileCapitalFlowStage } from "./stage/compile.ts";
import { DEFAULT_CAPITAL_FLOW_HARNESS_CONFIG, readActiveCapitalFlowHarnessConfig } from "./stage/policy.ts";
import { capitalFlowStageSpecSchema } from "./stage/schema.ts";
import { readLatestSnapshot } from "./store.ts";

const BRANCH_1_LEDGER_DIRECTIVE =
  "Track 1 — Six-Pillar Hard Ledger & Official Disclosures: Start by calling `read_flow_ledger` to inspect the frozen 6-pillar ledger (liquidity_plumbing, hedge_fund_leverage, equity_sector_rotation, commodities, crypto_liquidity, corporate_cross_border) and internal SEC corporate flows. Verify key official releases via search/read_web on approved domains (newyorkfed.org, federalreserve.gov, treasury.gov, financialresearch.gov, cftc.gov, ici.org, finra.org, naaim.org) and register exact excerpts before citing. Note every missing or lagged series honestly.";

const BRANCH_2_WEB_INTEL_DIRECTIVE =
  "Track 2 — Institutional Positioning & Cross-Asset Counter-Evidence: Independently search approved primary/institutional domains for: (1) Goldman Sachs & Morgan Stanley Prime Book hedge fund gross/net leverage, (2) BofA Global Fund Manager Survey cash level & Flow Show, (3) CTA & Vol-Control systematic positioning & de-leveraging thresholds, (4) FINRA margin debt & NAAIM exposure, (5) SPX dealer gamma (GEX) & spot BTC/ETH ETF net flows, (6) US Treasury TIC foreign official holdings & JPY carry unwind risk. Actively look for evidence that contradicts surface risk-on/risk-off consensus.";

type FrozenExtraShape = {
  snapshotId?: string;
  ledgerVersionHash?: string;
  harnessConfigVersion?: number;
  harnessConfig?: CapitalFlowHarnessConfig;
};

function resolveHarnessConfig(frozenExtra?: Record<string, unknown>): { version: number; config: CapitalFlowHarnessConfig } {
  const extra = (frozenExtra ?? {}) as FrozenExtraShape;
  return {
    version: typeof extra.harnessConfigVersion === "number" ? extra.harnessConfigVersion : 1,
    config: extra.harnessConfig ?? DEFAULT_CAPITAL_FLOW_HARNESS_CONFIG,
  };
}

export const CAPITAL_FLOW_RESEARCH_STRATEGY: MarketResearchStrategy = {
  type: "capital-flow",
  autoPublishOnApproval: true,
  domainDirective:
    "Capital-flow & liquidity research: analyze USD liquidity plumbing (WALCL, TGA, ON RRP, SOFR-IORB), hedge fund leverage (OFR FICC Sponsored Repo, Form PF, CFTC TFF, Prime Books, CTA/Vol-Control), equity sector rotation, commodities positioning, crypto stablecoin/ETF liquidity, and corporate/cross-border flows. Never invent numbers or literal chart coordinates: `stageSpec` uses declarative `seriesId` bindings and `{value}` / `{delta_1w}` / `{delta_4w}` / `{pct_3y}` / `{obs_date}` templates only. During synthesis, ALWAYS call `preview_compiled_stage` until `ok: true` before calling `submit_report`, and attach `stageSpec` and `harnessConfigVersion` to `submit_report`.",
  reviewerNote:
    "Capital-flow auto-publication requires strict verification: verify every claim against registered excerpts or frozen ledger series, confirm `stageSpec` is present and valid with no literal chart figures in titles/templates, and confirm every `web_intel_brief` card cites an existing registered `sourceId`.",
  branchDirectives: [BRANCH_1_LEDGER_DIRECTIVE, BRANCH_2_WEB_INTEL_DIRECTIVE],
  webBudget: (run) => {
    const { config } = resolveHarnessConfig(run.frozenExtra);
    if (!config.webResearch.enabled) return { searches: 0, webReads: 0 };
    return {
      searches: config.webResearch.maxSearchesPerBranch,
      webReads: config.webResearch.maxWebReadsPerBranch,
    };
  },
  freezeExtra: async (env) => {
    const [harness, snap] = await Promise.all([
      readActiveCapitalFlowHarnessConfig(env.DB),
      readLatestSnapshot(env.DB),
    ]);
    return {
      snapshotId: snap?.snapshotId ?? null,
      ledgerVersionHash: snap?.versionHash ?? null,
      harnessConfigVersion: harness.version,
      harnessConfig: harness.config,
    };
  },
  extraTools: ({ env, run, stage }) => {
    const tool = defineTool<PublicResearchState>();
    const { snapshotId } = (run.frozenExtra ?? {}) as FrozenExtraShape;
    const { version: harnessVersion, config } = resolveHarnessConfig(run.frozenExtra);
    const tools = [
      tool({
        name: "read_flow_ledger",
        description:
          "Read the frozen 6-pillar capital-flow telemetry ledger (values, 1W/4W/13W deltas, 3Y percentiles, 1Y Z-scores, anomaly triggers, internal SEC corporate pulse, and missing-series gaps).",
        parameters: z.object({
          pillar: z
            .enum([
              "all",
              "liquidity_plumbing",
              "hedge_fund_leverage",
              "equity_sector_rotation",
              "commodities",
              "crypto_liquidity",
              "corporate_cross_border",
            ])
            .default("all"),
          includeHistoryPoints: z.number().int().min(0).max(30).default(5),
        }),
        execute: async ({ pillar, includeHistoryPoints }) => {
          const ledger = await readFrozenLedger(env, snapshotId ?? undefined);
          if (!ledger) {
            return {
              status: "unavailable",
              reason: "No capital-flow telemetry snapshot synced yet. State this as a concrete gap.",
            };
          }
          const entries = Object.values(ledger.series).filter((s) => pillar === "all" || s.pillar === pillar);
          return {
            schemaVersion: ledger.schemaVersion,
            snapshotId: ledger.snapshotId,
            asOf: ledger.asOf,
            versionHash: ledger.versionHash,
            regime: ledger.regime,
            regimeLabelZh: ledger.regimeLabelZh,
            regimeLabelEn: ledger.regimeLabelEn,
            harnessConfigVersion: harnessVersion,
            stylePreset: config.stylePreset,
            requiredPillars: config.requiredPillars,
            anomalyTriggersHit: ledger.anomalyTriggersHit,
            pillarLabels: CAPITAL_FLOW_PILLAR_META,
            series: entries.map((s) => ({
              seriesId: s.seriesId,
              pillar: s.pillar,
              basis: s.basis,
              provider: s.provider,
              labelZh: s.labelZh,
              labelEn: s.labelEn,
              unit: s.unit,
              frequency: s.frequency,
              lagDays: s.lagDays,
              latest: s.latest,
              recentHistory: includeHistoryPoints > 0 ? s.history.slice(-includeHistoryPoints) : [],
              lastError: s.lastError,
            })),
            corporatePulse: ledger.corporatePulse,
            missingSeries: ledger.missingSeries,
          };
        },
        observe: (_a, v) => JSON.stringify(v),
      }),
    ];

    if (stage === "synthesis" || stage === "repair") {
      tools.push(
        tool({
          name: "preview_compiled_stage",
          description:
            "Deterministically validate and compile a candidate CapitalFlowStageSpec against the frozen ledger and harness policy before calling submit_report.",
          strict: false,
          parameters: z.object({ stageSpec: z.unknown() }),
          execute: async ({ stageSpec }, ctx) => {
            const ledger: FrozenFlowLedger | null = await readFrozenLedger(env, snapshotId ?? undefined);
            if (!ledger) {
              return { ok: false, diagnostics: [{ code: "LEDGER_UNAVAILABLE", path: "ledger", message: "No frozen ledger available" }] };
            }
            const result = compileCapitalFlowStage(
              stageSpec,
              ledger,
              { claims: [], sources: ctx.state.sources },
              config,
            );
            if (!result.ok) {
              return { ok: false, diagnostics: result.diagnostics };
            }
            return {
              ok: true,
              stylePreset: result.compiled.stylePreset,
              signalsCount: result.compiled.signals.length,
              blocksCount: result.compiled.blocks.length,
              chartCount: result.compiled.blocks.filter((b) => b.kind === "chart").length,
              harnessConfigVersion: harnessVersion,
            };
          },
          observe: (_a, v) => JSON.stringify(v),
        }),
      );
    }

    return tools;
  },
  validateDraft(draft: PublicResearchDraft) {
    if (draft.coverage === "complete" && new Set(draft.observations.filter((o) => o.status === "observed").map((o) => `${o.label}:${o.unit}`)).size < 5) {
      throw new Error("Capital-flow full coverage requires at least five sourced actual variables; otherwise declare limited coverage and precise gaps");
    }
    if (!draft.stageSpec) {
      throw new Error("Capital-flow draft requires stageSpec (use preview_compiled_stage to verify before submit_report)");
    }
    const spec = capitalFlowStageSpecSchema.parse(draft.stageSpec);
    const sourceIds = new Set(draft.sources.map((s) => s.id));
    const claimIds = new Set(draft.claims.map((c) => c.id));
    for (const block of spec.blocks) {
      if (block.kind === "web_intel_brief") {
        for (const card of block.cards) {
          if (!sourceIds.has(card.sourceId)) {
            throw new Error(`web_intel_brief card ${card.id} references unregistered sourceId ${card.sourceId}`);
          }
        }
      }
      if (block.kind === "claim_brief") {
        for (const cid of block.claimIds) {
          if (!claimIds.has(cid)) {
            throw new Error(`claim_brief block ${block.id} references unknown claimId ${cid}`);
          }
        }
      }
    }
  },
  onBeforeAutoPublish: async (env: AnalysisEnv, draft: PublicResearchDraft, version: string) => {
    const ledger = await readFrozenLedger(env);
    if (!ledger) {
      throw new Error("Cannot publish capital-flow stage without a frozen telemetry ledger");
    }
    const harness = await readActiveCapitalFlowHarnessConfig(env.DB);
    const compiled = compileCapitalFlowStage(draft.stageSpec, ledger, draft, harness.config);
    if (!compiled.ok) {
      throw new Error(`Capital-flow stage compilation failed: ${compiled.diagnostics.map((d) => `${d.path}: ${d.message}`).join("; ")}`);
    }
    const compiledPayload = {
      ...compiled.compiled,
      harnessConfigVersion: draft.harnessConfigVersion ?? harness.version,
      reportId: draft.reportId,
      version,
      snapshotId: ledger.snapshotId,
      ledgerVersionHash: ledger.versionHash,
      compiledAt: new Date().toISOString(),
    };
    const stageR2Key = `capital-flow/stages/${draft.reportId}/${version}.json`;
    await env.SEC_FILINGS.put(stageR2Key, JSON.stringify(compiledPayload), {
      httpMetadata: { contentType: "application/json" },
    });
    const publishedAt = new Date().toISOString();
    await env.DB!.prepare(`
      UPDATE capital_flow_snapshots
      SET stage_report_id = ?,
          stage_version = ?,
          stage_r2_key = ?,
          harness_config_version = ?,
          freshness = 'valid',
          published_at = ?
      WHERE snapshot_id = ?
    `).bind(
      draft.reportId,
      version,
      stageR2Key,
      draft.harnessConfigVersion ?? harness.version,
      publishedAt,
      ledger.snapshotId,
    ).run();
  },
};
