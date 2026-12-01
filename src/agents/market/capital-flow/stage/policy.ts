import type { CapitalFlowHarnessConfig, CapitalFlowHarnessConfigRecord } from "../contract.ts";
import { capitalFlowHarnessConfigSchema } from "../schema.ts";

export const DEFAULT_CAPITAL_FLOW_HARNESS_CONFIG: CapitalFlowHarnessConfig = {
  stylePreset: "institutional_minimal",
  layout: {
    minBlocks: 5,
    maxBlocks: 12,
    minCharts: 2,
    maxCharts: 6,
    maxSignals: 8,
    maxWebIntelCards: 8,
    maxSeriesPerChart: 4,
    maxAnnotationsPerChart: 4,
  },
  requiredPillars: ["liquidity_plumbing", "hedge_fund_leverage"],
  requireCrossAssetLinkage: true,
  charts: {
    allowedTypes: [
      "line",
      "area",
      "stacked_area",
      "bar",
      "dual_axis",
      "waterfall",
      "percentile_gauge",
      "spread_band",
    ],
    forbidLiteralNumbersInTitles: true,
  },
  webResearch: {
    enabled: true,
    maxSearchesPerBranch: 8,
    maxWebReadsPerBranch: 12,
    allowedDomains: [
      "newyorkfed.org",
      "federalreserve.gov",
      "treasury.gov",
      "financialresearch.gov",
      "cftc.gov",
      "ici.org",
      "finra.org",
      "naaim.org",
      "reuters.com",
      "bloomberg.com",
      "ft.com",
      "wsj.com",
      "zerohedge.com",
      "farside.co.uk",
      "defillama.com",
      "coinshares.com",
    ],
    mandatoryTopics: [
      "Goldman Sachs Morgan Stanley Prime Book hedge fund gross net leverage",
      "BofA Global Fund Manager Survey cash level and Flow Show",
      "CTA systematic vol-control equity positioning trigger",
      "FINRA margin debt and NAAIM exposure index",
      "SPX dealer gamma GEX and spot Bitcoin Ethereum ETF flows",
      "US Treasury TIC foreign official holdings and ICI money market fund flows",
    ],
  },
  publishing: {
    autoPublishEnabled: true,
    scheduleCadence: "twice_weekly",
    cooldownHours: 48,
    anomalyTriggers: {
      netLiquidityDelta4wBnThreshold: 120,
      sofrIorbSpreadBpsThreshold: 10,
      hyOasDelta1wBpsThreshold: 40,
      vixTermInversionThreshold: 1.02,
      stablecoinMint7dPctThreshold: 3.5,
    },
  },
};

type DbOrEnv = D1Database | { DB?: D1Database } | undefined;

function extractDb(input: DbOrEnv): D1Database | undefined {
  if (!input) return undefined;
  return "prepare" in input ? input : input.DB;
}

export async function readActiveCapitalFlowHarnessConfig(dbOrEnv?: DbOrEnv): Promise<CapitalFlowHarnessConfigRecord> {
  const db = extractDb(dbOrEnv);
  if (!db) {
    return {
      version: 1,
      config: DEFAULT_CAPITAL_FLOW_HARNESS_CONFIG,
      updatedBy: "system-default",
      updatedAt: new Date(0).toISOString(),
    };
  }
  const row = await db
    .prepare("SELECT version, config_json, updated_by, updated_at FROM capital_flow_harness_config ORDER BY version DESC LIMIT 1")
    .first<{ version: number; config_json: string; updated_by: string; updated_at: string }>();
  if (!row) {
    return {
      version: 1,
      config: DEFAULT_CAPITAL_FLOW_HARNESS_CONFIG,
      updatedBy: "system-default",
      updatedAt: new Date(0).toISOString(),
    };
  }
  const parsed = capitalFlowHarnessConfigSchema.safeParse(JSON.parse(row.config_json));
  return {
    version: row.version,
    config: parsed.success ? parsed.data : DEFAULT_CAPITAL_FLOW_HARNESS_CONFIG,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

export async function readCapitalFlowHarnessConfigHistory(
  dbOrEnv?: DbOrEnv,
  limit = 15,
): Promise<Array<{ version: number; updatedBy: string; updatedAt: string }>> {
  const db = extractDb(dbOrEnv);
  if (!db) return [];
  const rows = await db
    .prepare("SELECT version, updated_by, updated_at FROM capital_flow_harness_config ORDER BY version DESC LIMIT ?")
    .bind(limit)
    .all<{ version: number; updated_by: string; updated_at: string }>();
  return rows.results.map((r) => ({ version: r.version, updatedBy: r.updated_by, updatedAt: r.updated_at }));
}

export async function saveCapitalFlowHarnessConfig(
  dbOrEnv: DbOrEnv,
  rawConfig: unknown,
  updatedBy = "admin",
): Promise<CapitalFlowHarnessConfigRecord> {
  const db = extractDb(dbOrEnv);
  if (!db) throw new Error("Database unavailable for capital-flow harness config");
  const config = capitalFlowHarnessConfigSchema.parse(rawConfig);
  const updatedAt = new Date().toISOString();
  const inserted = await db
    .prepare("INSERT INTO capital_flow_harness_config (config_json, updated_by, updated_at) VALUES (?, ?, ?) RETURNING version")
    .bind(JSON.stringify(config), updatedBy, updatedAt)
    .first<{ version: number }>();
  return {
    version: inserted?.version ?? 1,
    config,
    updatedBy,
    updatedAt,
  };
}
