import { sha256 } from "../../../lib/sha256.ts";
import type {
  CapitalFlowHarnessConfig,
  CapitalFlowSnapshotSummary,
  FrozenFlowLedger,
  FrozenFlowSeriesEntry,
} from "./contract.ts";
import { evaluateRegimeAndAnomalies, formatFlowValue } from "./compute.ts";
import { readInternalCorporatePulse } from "./providers/internal-sec.ts";
import {
  ensureCapitalFlowCatalogSeeded,
  readAllSeriesWithLatest,
  readLatestSnapshot,
  type CapitalFlowDbEnv,
} from "./store.ts";

type HistoryPointRow = {
  series_id: string;
  obs_date: string;
  value: number | null;
  status: "observed" | "missing";
  delta_1w: number | null;
  delta_4w: number | null;
  delta_13w: number | null;
  pct_rank_3y: number | null;
  zscore_1y: number | null;
};

export async function buildAndFreezeLedger(
  env: CapitalFlowDbEnv,
  options: {
    snapshotId: string;
    asOf: string;
    config: CapitalFlowHarnessConfig;
    harnessConfigVersion: number;
    now?: Date;
  },
): Promise<{ ledger: FrozenFlowLedger; ledgerR2Key: string; summary: CapitalFlowSnapshotSummary }> {
  if (!env.DB) throw new Error("D1 unavailable for snapshot");
  const now = options.now ?? new Date();
  await ensureCapitalFlowCatalogSeeded(env.DB);

  const seriesStatuses = await readAllSeriesWithLatest(env);
  const cutoff1y = new Date(now.getTime() - 400 * 86_400_000).toISOString().slice(0, 10);
  const historyRows = await env.DB.prepare(`
    SELECT series_id, obs_date, value, status, delta_1w, delta_4w, delta_13w, pct_rank_3y, zscore_1y
    FROM capital_flow_points
    WHERE obs_date >= ?
    ORDER BY series_id, obs_date ASC
  `).bind(cutoff1y).all<HistoryPointRow>();

  const historyBySeries = new Map<string, FrozenFlowSeriesEntry["history"]>();
  for (const row of historyRows.results) {
    const list = historyBySeries.get(row.series_id) ?? [];
    list.push({
      obsDate: row.obs_date,
      value: row.value,
      status: row.status,
      delta1w: row.delta_1w,
      delta4w: row.delta_4w,
      delta13w: row.delta_13w,
      pctRank3y: row.pct_rank_3y,
      zscore1y: row.zscore_1y,
    });
    historyBySeries.set(row.series_id, list);
  }

  // Ensure quarterly/sparse series (e.g. Form PF) still get their recent observations even if > 400d
  for (const item of seriesStatuses) {
    if ((historyBySeries.get(item.seriesId)?.length ?? 0) === 0 && item.latest?.obsDate) {
      const sparseRows = await env.DB.prepare(`
        SELECT series_id, obs_date, value, status, delta_1w, delta_4w, delta_13w, pct_rank_3y, zscore_1y
        FROM capital_flow_points
        WHERE series_id = ?
        ORDER BY obs_date DESC
        LIMIT 24
      `).bind(item.seriesId).all<HistoryPointRow>();
      if (sparseRows.results.length) {
        historyBySeries.set(
          item.seriesId,
          sparseRows.results.reverse().map((r) => ({
            obsDate: r.obs_date,
            value: r.value,
            status: r.status,
            delta1w: r.delta_1w,
            delta4w: r.delta_4w,
            delta13w: r.delta_13w,
            pctRank3y: r.pct_rank_3y,
            zscore1y: r.zscore_1y,
          })),
        );
      }
    }
  }

  const latestBySeries = new Map(
    seriesStatuses.map((s) => [
      s.seriesId,
      s.latest ?? {
        obsDate: null,
        value: null,
        formattedValue: formatFlowValue(null, s.unit),
        status: "missing" as const,
        delta1w: null,
        delta4w: null,
        delta13w: null,
        pctRank3y: null,
        zscore1y: null,
      },
    ]),
  );

  const evalRes = evaluateRegimeAndAnomalies(latestBySeries, options.config);
  const seriesMap: Record<string, FrozenFlowSeriesEntry> = {};
  const missingSeries: FrozenFlowLedger["missingSeries"] = [];
  let observedCount = 0;

  for (const s of seriesStatuses) {
    const latest = latestBySeries.get(s.seriesId)!;
    const history = historyBySeries.get(s.seriesId) ?? [];
    if (latest.status === "observed" && latest.value !== null) {
      observedCount++;
    } else if (s.enabled) {
      missingSeries.push({
        seriesId: s.seriesId,
        pillar: s.pillar,
        provider: s.provider,
        labelZh: s.labelZh,
        labelEn: s.labelEn,
        reason: s.lastError ?? (s.providerConfigured ? "No observation available" : "Optional key not configured"),
      });
    }
    seriesMap[s.seriesId] = {
      seriesId: s.seriesId,
      pillar: s.pillar,
      basis: s.basis,
      provider: s.provider,
      labelZh: s.labelZh,
      labelEn: s.labelEn,
      unit: s.unit,
      currency: s.currency,
      frequency: s.frequency,
      lagDays: s.lagDays,
      sourceUrl: s.sourceUrl,
      definition: s.definition,
      isPaidOptional: s.isPaidOptional,
      componentSeriesIds: s.componentSeriesIds,
      enabled: s.enabled,
      latest,
      history,
      lastFetchedAt: s.lastFetchedAt,
      lastError: s.lastError,
    };
  }

  const corporatePulse = await readInternalCorporatePulse(env.DB, now, 12);
  const ledgerBodyWithoutHash = {
    schemaVersion: "capital-flow-ledger.v1" as const,
    snapshotId: options.snapshotId,
    asOf: options.asOf,
    regime: evalRes.regime,
    regimeLabelZh: evalRes.regimeLabelZh,
    regimeLabelEn: evalRes.regimeLabelEn,
    series: seriesMap,
    corporatePulse,
    anomalyTriggersHit: evalRes.anomalyTriggersHit,
    missingSeries,
  };
  const versionHash = await sha256(JSON.stringify(ledgerBodyWithoutHash));
  const ledger: FrozenFlowLedger = { ...ledgerBodyWithoutHash, versionHash };

  const ledgerR2Key = `capital-flow/ledgers/${options.snapshotId}.json`;
  if (env.SEC_FILINGS) {
    await env.SEC_FILINGS.put(ledgerR2Key, JSON.stringify(ledger), {
      httpMetadata: { contentType: "application/json" },
    });
  }

  const summaryPayload: CapitalFlowSnapshotSummary["summary"] = {
    observedCount,
    missingCount: missingSeries.length,
    anomalyTriggersHit: evalRes.anomalyTriggersHit,
    netLiquidityUsdBn: latestBySeries.get("us_net_liquidity")?.value ?? latestBySeries.get("us_tga_plus_rrp_drain")?.value ?? null,
    sofrIorbBps: latestBySeries.get("sofr_iorb_spread_bps")?.value ?? null,
    stablecoinMcapUsdBn: latestBySeries.get("crypto_stablecoin_mcap")?.value ?? null,
  };
  const createdAt = now.toISOString();

  await env.DB.prepare(`
    INSERT INTO capital_flow_snapshots (
      snapshot_id, as_of, version_hash, regime, ledger_r2_key,
      harness_config_version, freshness, summary_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'valid', ?, ?)
  `).bind(
    options.snapshotId,
    options.asOf,
    versionHash,
    evalRes.regime,
    ledgerR2Key,
    options.harnessConfigVersion,
    JSON.stringify(summaryPayload),
    createdAt,
  ).run();

  return {
    ledger,
    ledgerR2Key,
    summary: {
      snapshotId: options.snapshotId,
      asOf: options.asOf,
      versionHash,
      regime: evalRes.regime,
      ledgerR2Key,
      stageReportId: null,
      stageVersion: null,
      stageR2Key: null,
      harnessConfigVersion: options.harnessConfigVersion,
      freshness: "valid",
      summary: summaryPayload,
      publishedAt: null,
      createdAt,
    },
  };
}

export async function readFrozenLedger(
  env: CapitalFlowDbEnv,
  snapshotId?: string,
): Promise<FrozenFlowLedger | null> {
  if (!env.DB) return null;
  const row = snapshotId
    ? await env.DB.prepare("SELECT snapshot_id, ledger_r2_key FROM capital_flow_snapshots WHERE snapshot_id = ?").bind(snapshotId).first<{ snapshot_id: string; ledger_r2_key: string }>()
    : await env.DB.prepare("SELECT snapshot_id, ledger_r2_key FROM capital_flow_snapshots ORDER BY created_at DESC LIMIT 1").first<{ snapshot_id: string; ledger_r2_key: string }>();

  if (row && env.SEC_FILINGS) {
    const obj = await env.SEC_FILINGS.get(row.ledger_r2_key);
    if (obj) {
      try {
        return JSON.parse(await obj.text()) as FrozenFlowLedger;
      } catch {
        // Fall through to D1 materialization
      }
    }
  }

  // Fallback: materialize directly from D1 points if R2 archive absent or snapshot not yet frozen
  const latestSnap = await readLatestSnapshot(env.DB);
  const seriesStatuses = await readAllSeriesWithLatest(env);
  if (!seriesStatuses.some((s) => s.latest?.status === "observed")) return null;
  const now = new Date();
  const cutoff1y = new Date(now.getTime() - 400 * 86_400_000).toISOString().slice(0, 10);
  const pts = await env.DB.prepare(`
    SELECT series_id, obs_date, value, status, delta_1w, delta_4w, delta_13w, pct_rank_3y, zscore_1y
    FROM capital_flow_points WHERE obs_date >= ? ORDER BY series_id, obs_date ASC
  `).bind(cutoff1y).all<HistoryPointRow>();

  const historyMap = new Map<string, FrozenFlowSeriesEntry["history"]>();
  for (const r of pts.results) {
    const list = historyMap.get(r.series_id) ?? [];
    list.push({
      obsDate: r.obs_date,
      value: r.value,
      status: r.status,
      delta1w: r.delta_1w,
      delta4w: r.delta_4w,
      delta13w: r.delta_13w,
      pctRank3y: r.pct_rank_3y,
      zscore1y: r.zscore_1y,
    });
    historyMap.set(r.series_id, list);
  }

  const seriesMap: Record<string, FrozenFlowSeriesEntry> = {};
  const missingSeries: FrozenFlowLedger["missingSeries"] = [];
  for (const s of seriesStatuses) {
    const latest = s.latest ?? {
      obsDate: null,
      value: null,
      formattedValue: formatFlowValue(null, s.unit),
      status: "missing" as const,
      delta1w: null,
      delta4w: null,
      delta13w: null,
      pctRank3y: null,
      zscore1y: null,
    };
    if (latest.status !== "observed" && s.enabled) {
      missingSeries.push({
        seriesId: s.seriesId,
        pillar: s.pillar,
        provider: s.provider,
        labelZh: s.labelZh,
        labelEn: s.labelEn,
        reason: s.lastError ?? "No observation available",
      });
    }
    seriesMap[s.seriesId] = {
      seriesId: s.seriesId,
      pillar: s.pillar,
      basis: s.basis,
      provider: s.provider,
      labelZh: s.labelZh,
      labelEn: s.labelEn,
      unit: s.unit,
      currency: s.currency,
      frequency: s.frequency,
      lagDays: s.lagDays,
      sourceUrl: s.sourceUrl,
      definition: s.definition,
      isPaidOptional: s.isPaidOptional,
      componentSeriesIds: s.componentSeriesIds,
      enabled: s.enabled,
      latest,
      history: historyMap.get(s.seriesId) ?? [],
      lastFetchedAt: s.lastFetchedAt,
      lastError: s.lastError,
    };
  }

  return {
    schemaVersion: "capital-flow-ledger.v1",
    snapshotId: latestSnap?.snapshotId ?? `cf-d1-${now.toISOString().slice(0, 10)}`,
    asOf: latestSnap?.asOf ?? now.toISOString(),
    versionHash: latestSnap?.versionHash ?? "d1-materialized",
    regime: latestSnap?.regime ?? "neutral_mixed",
    regimeLabelZh: "流动性跟踪快照",
    regimeLabelEn: "Liquidity Telemetry Snapshot",
    series: seriesMap,
    corporatePulse: await readInternalCorporatePulse(env.DB, now, 12),
    anomalyTriggersHit: latestSnap?.summary.anomalyTriggersHit ?? [],
    missingSeries,
  };
}
