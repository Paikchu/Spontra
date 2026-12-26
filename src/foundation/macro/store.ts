import { MACRO_SERIES_CATALOG, macroSeriesById } from "./catalog.ts";
import type { ComputedSeriesMetrics } from "./compute.ts";
import type {
  MacroAdminSeriesPointsResponse,
  MacroAnomalySignal,
  MacroHarnessConfig,
  MacroPillar,
  MacroRegime,
  MacroSeriesDefinition,
  MacroSeriesDetailResponse,
  MacroSeriesPointsRange,
  MacroSeriesRow,
  MacroSeriesTier,
  MacroSnapshotSummary,
  MacroSyncRunRecord,
  MacroValuationPack,
} from "./contract.ts";
import type { ProviderPoint } from "./providers/types.ts";

export function defaultMacroHarnessConfig(): MacroHarnessConfig {
  return {
    enabled: true,
    telemetrySyncIntervalMinutes: 360,
    researchCadenceHours: 168,
    researchCooldownHours: 120,
    anomalyTrigger: {
      enabled: true,
      ust10y5dChangeBpsThreshold: 35,
      hyOas5dChangeBpsThreshold: 75,
      vixThreshold: 28,
      zScoreThreshold: 2.2,
      minCorroboratingPillars: 2,
      netLiquidity4wChangeBnThreshold: 120,
      sofrIorbSpreadBpsThreshold: 12,
      vixTermRatioThreshold: 1.02,
      curve10y2yInversionBpsThreshold: 0,
      curve10y3mInversionBpsThreshold: 0,
      curveDeepInversionBpsThreshold: -25,
      sahmRuleThresholdPp: 0.5,
      realRate10yThresholdPct: 2.25,
      corePceAlertPct: 3.0,
    },
    materialityGate: {
      enabled: true,
      riskFree10yBps: 50,
      impliedErpBps: 50,
      hyOasBps: 100,
      longRunNominalGrowthBps: 40,
      curveSlopeBps: 35,
      invalidateOnRegimeFlip: true,
      invalidateOnCurveInversionFlip: true,
      invalidateClaimIds: [
        "macro_valuation_discount_anchor",
        "macro_valuation_terminal_anchor",
        "macro_valuation_scenario_bridge",
        "macro_rates_curve",
        "macro_yield_curve_signal",
        "macro_credit_spreads",
        "macro_growth_trend",
        "macro_inflation_trend",
        "macro_liquidity_plumbing",
        "macro_leverage_positioning",
      ],
    },
    providers: {
      treasuryCurveEnabled: true,
      treasuryFiscalEnabled: true,
      nyfedEnabled: true,
      fredEnabled: true,
      ofrEnabled: true,
      cftcEnabled: true,
      defillamaEnabled: true,
      yahooFallbackEnabled: true,
    },
    webResearch: {
      maxSearches: 12,
      maxWebReads: 6,
      allowedDomains: [
        "federalreserve.gov",
        "bls.gov",
        "bea.gov",
        "home.treasury.gov",
        "fiscaldata.treasury.gov",
        "newyorkfed.org",
        "fred.stlouisfed.org",
        "financialresearch.gov",
        "cftc.gov",
        "ici.org",
        "finra.org",
        "naaim.org",
        "imf.org",
        "bis.org",
        "oecd.org",
        "eia.gov",
      ],
    },
    valuationOverrides: {
      researchedErp: null,
    },
  };
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function readMacroHarnessConfig(db: D1Database): Promise<MacroHarnessConfig> {
  const row = await db.prepare("SELECT config_json FROM macro_harness_config WHERE id = 1").first<{ config_json: string }>();
  const defaults = defaultMacroHarnessConfig();
  if (!row) return defaults;
  const parsed = parseJson<Partial<MacroHarnessConfig>>(row.config_json, {});
  const isLegacyPreMigration = parsed.providers?.ofrEnabled === undefined;
  const isLegacyPreCurveUpgrade = parsed.materialityGate?.invalidateOnCurveInversionFlip === undefined;
  const mergedAllowedDomains = isLegacyPreMigration && parsed.webResearch?.allowedDomains
    ? [...new Set([...parsed.webResearch.allowedDomains, ...defaults.webResearch.allowedDomains])]
    : (parsed.webResearch?.allowedDomains ?? defaults.webResearch.allowedDomains);
  const mergedInvalidateClaimIds = isLegacyPreCurveUpgrade && parsed.materialityGate?.invalidateClaimIds
    ? [...new Set([...parsed.materialityGate.invalidateClaimIds, "macro_yield_curve_signal"])]
    : (parsed.materialityGate?.invalidateClaimIds ?? defaults.materialityGate.invalidateClaimIds);
  return {
    ...defaults,
    ...parsed,
    anomalyTrigger: { ...defaults.anomalyTrigger, ...(parsed.anomalyTrigger ?? {}) },
    materialityGate: {
      ...defaults.materialityGate,
      ...(parsed.materialityGate ?? {}),
      invalidateClaimIds: mergedInvalidateClaimIds,
    },
    providers: { ...defaults.providers, ...(parsed.providers ?? {}) },
    webResearch: {
      ...defaults.webResearch,
      ...(parsed.webResearch ?? {}),
      allowedDomains: mergedAllowedDomains,
    },
    valuationOverrides: { ...defaults.valuationOverrides, ...(parsed.valuationOverrides ?? {}) },
  };
}

export async function saveMacroHarnessConfig(
  db: D1Database,
  config: MacroHarnessConfig,
  updatedBy = "admin",
  now = new Date().toISOString(),
): Promise<MacroHarnessConfig> {
  await db.prepare(
    `INSERT INTO macro_harness_config (id, config_json, updated_at, updated_by)
     VALUES (1, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       config_json = excluded.config_json,
       updated_at = excluded.updated_at,
       updated_by = excluded.updated_by`,
  ).bind(JSON.stringify(config), now, updatedBy).run();
  return config;
}

export async function ensureMacroSeriesCatalogSeeded(db: D1Database, now = new Date().toISOString()): Promise<void> {
  const stmts = MACRO_SERIES_CATALOG.map(def =>
    db.prepare(
      `INSERT INTO macro_series (
         series_id, pillar, tier, title_en, title_zh, unit, frequency,
         source_name, source_series_code, source_url, is_derived, enabled, status, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'pending', ?)
       ON CONFLICT(series_id) DO UPDATE SET
         pillar = excluded.pillar,
         tier = excluded.tier,
         title_en = excluded.title_en,
         title_zh = excluded.title_zh,
         unit = excluded.unit,
         frequency = excluded.frequency,
         source_name = excluded.source_name,
         source_series_code = excluded.source_series_code,
         source_url = excluded.source_url,
         is_derived = excluded.is_derived`,
    ).bind(
      def.seriesId,
      def.pillar,
      def.tier,
      def.titleEn,
      def.titleZh,
      def.unit,
      def.frequency,
      def.sourceName,
      def.sourceSeriesCode,
      def.sourceUrl,
      def.isDerived ? 1 : 0,
      now,
    ),
  );
  for (let i = 0; i < stmts.length; i += 35) {
    await db.batch(stmts.slice(i, i + 35));
  }
}

export function filterChangedMacroPoints(
  points: ProviderPoint[],
  existingByDate?: Map<string, number>,
  maxPoints = 780,
): ProviderPoint[] {
  const trimmed = points.slice(-maxPoints);
  if (!existingByDate) return trimmed;
  return trimmed.filter(pt => {
    const prev = existingByDate.get(pt.date);
    return prev === undefined || Math.abs(prev - pt.value) > 1e-9;
  });
}

export function prepareMacroSeriesUpdateStatement(
  db: D1Database,
  def: MacroSeriesDefinition,
  metrics: ComputedSeriesMetrics,
  now: string,
  error?: string,
): D1PreparedStatement {
  const nextStatus = error && !metrics.latestDate ? "error" : metrics.latestDate ? "ok" : "pending";
  return db.prepare(
    `UPDATE macro_series
     SET latest_date = COALESCE(?, latest_date),
         latest_value = COALESCE(?, latest_value),
         prev_value = COALESCE(?, prev_value),
         delta_abs = COALESCE(?, delta_abs),
         delta_pct = COALESCE(?, delta_pct),
         z_score_3y = COALESCE(?, z_score_3y),
         pct_rank_3y = COALESCE(?, pct_rank_3y),
         status = ?,
         last_error = ?,
         updated_at = ?
     WHERE series_id = ?`,
  ).bind(
    metrics.latestDate,
    metrics.latestValue,
    metrics.prevValue,
    metrics.deltaAbs,
    metrics.deltaPct,
    metrics.zScore3y,
    metrics.pctRank3y,
    nextStatus,
    error ?? null,
    now,
    def.seriesId,
  );
}

export async function batchUpdateMacroSeriesRows(db: D1Database, stmts: D1PreparedStatement[]): Promise<void> {
  for (let i = 0; i < stmts.length; i += 35) {
    await db.batch(stmts.slice(i, i + 35));
  }
}

export async function deleteFutureMacroPoints(db: D1Database, todayIso: string): Promise<void> {
  await db.prepare("DELETE FROM macro_points WHERE obs_date > ?").bind(todayIso).run();
}

export async function failStaleRunningMacroSyncRuns(
  db: D1Database,
  staleBeforeIso: string,
  completedAtIso: string,
): Promise<void> {
  await db.prepare(
    `UPDATE macro_sync_runs
     SET status = 'failed',
         error = COALESCE(error, 'Sync interrupted or timed out before completion'),
         completed_at = ?
     WHERE status = 'running' AND started_at < ?`,
  ).bind(completedAtIso, staleBeforeIso).run();
}

export async function upsertMacroSeriesPoints(
  db: D1Database,
  def: MacroSeriesDefinition,
  points: ProviderPoint[],
  metrics: ComputedSeriesMetrics,
  now: string,
  error?: string,
  options?: {
    existingByDate?: Map<string, number>;
    skipFutureDelete?: boolean;
    skipSeriesRowUpdate?: boolean;
  },
): Promise<number> {
  let upserted = 0;
  if (points.length) {
    if (!options?.skipFutureDelete) {
      await db.prepare("DELETE FROM macro_points WHERE series_id = ? AND obs_date > ?")
        .bind(def.seriesId, now.slice(0, 10))
        .run();
    }
    const toWrite = filterChangedMacroPoints(points, options?.existingByDate, 780);
    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < toWrite.length; i += 20) {
      const rowChunk = toWrite.slice(i, i + 20);
      const placeholders = rowChunk.map(() => "(?, ?, ?, 'latest', ?)").join(", ");
      const binds = rowChunk.flatMap(pt => [def.seriesId, pt.date, pt.value, now]);
      stmts.push(
        db.prepare(
          `INSERT INTO macro_points (series_id, obs_date, value, revision_tag, ingested_at)
           VALUES ${placeholders}
           ON CONFLICT(series_id, obs_date) DO UPDATE SET
             value = excluded.value,
             ingested_at = excluded.ingested_at`,
        ).bind(...binds),
      );
    }
    for (let i = 0; i < stmts.length; i += 20) {
      await db.batch(stmts.slice(i, i + 20));
    }
    upserted = toWrite.length;
  }

  if (!options?.skipSeriesRowUpdate) {
    await prepareMacroSeriesUpdateStatement(db, def, metrics, now, error).run();
  }

  return upserted;
}

export async function setMacroSeriesEnabled(
  db: D1Database,
  seriesId: string,
  enabled: boolean,
  now = new Date().toISOString(),
): Promise<MacroSeriesRow | null> {
  await db.prepare("UPDATE macro_series SET enabled = ?, updated_at = ? WHERE series_id = ?")
    .bind(enabled ? 1 : 0, now, seriesId)
    .run();
  const row = await db.prepare("SELECT * FROM macro_series WHERE series_id = ?").bind(seriesId).first<RawSeriesDbRow>();
  return row ? mapSeriesRow(row) : null;
}

type RawSeriesDbRow = {
  series_id: string;
  pillar: string;
  tier: string;
  title_en: string;
  title_zh: string;
  unit: string;
  frequency: string;
  source_name: string;
  source_series_code: string;
  source_url: string;
  is_derived: number;
  enabled: number;
  latest_date: string | null;
  latest_value: number | null;
  prev_value: number | null;
  delta_abs: number | null;
  delta_pct: number | null;
  z_score_3y: number | null;
  pct_rank_3y: number | null;
  status: string;
  last_error: string | null;
  updated_at: string;
};

function mapSeriesRow(r: RawSeriesDbRow): MacroSeriesRow {
  return {
    seriesId: r.series_id,
    pillar: r.pillar as MacroPillar,
    tier: r.tier as MacroSeriesTier,
    titleEn: r.title_en,
    titleZh: r.title_zh,
    unit: r.unit,
    frequency: r.frequency,
    sourceName: r.source_name,
    sourceSeriesCode: r.source_series_code,
    sourceUrl: r.source_url,
    isDerived: r.is_derived === 1,
    enabled: r.enabled === 1,
    latestDate: r.latest_date,
    latestValue: r.latest_value,
    prevValue: r.prev_value,
    deltaAbs: r.delta_abs,
    deltaPct: r.delta_pct,
    zScore3y: r.z_score_3y,
    pctRank3y: r.pct_rank_3y,
    status: (r.status as MacroSeriesRow["status"]) ?? "pending",
    lastError: r.last_error,
    updatedAt: r.updated_at,
  };
}

export async function listMacroSeriesRows(db: D1Database): Promise<MacroSeriesRow[]> {
  const { results } = await db.prepare("SELECT * FROM macro_series ORDER BY pillar, is_derived, series_id").all<RawSeriesDbRow>();
  return results.map(mapSeriesRow);
}

export async function readRecentPointsMap(
  db: D1Database,
  limitPerSeries = 400,
  minDateIso?: string,
): Promise<Map<string, ProviderPoint[]>> {
  const todayIso = new Date().toISOString().slice(0, 10);
  const floorIso = minDateIso ?? new Date(Date.now() - 6 * 366 * 86_400_000).toISOString().slice(0, 10);
  const { results } = await db.prepare(
    `SELECT series_id, obs_date, value FROM macro_points
     WHERE obs_date >= ? AND obs_date <= ?
     ORDER BY series_id, obs_date DESC`,
  ).bind(floorIso, todayIso).all<{ series_id: string; obs_date: string; value: number }>();

  const out = new Map<string, ProviderPoint[]>();
  for (const row of results) {
    let list = out.get(row.series_id);
    if (!list) {
      list = [];
      out.set(row.series_id, list);
    }
    if (list.length < limitPerSeries) list.push({ date: row.obs_date, value: row.value });
  }
  for (const list of out.values()) list.reverse();
  return out;
}

export async function readMacroSeriesDetail(
  db: D1Database,
  seriesId: string,
  range: "1m" | "3m" | "1y" | "3y" = "3m",
): Promise<MacroSeriesDetailResponse | null> {
  if (!macroSeriesById(seriesId)) return null;
  const row = await db.prepare("SELECT * FROM macro_series WHERE series_id = ?").bind(seriesId).first<RawSeriesDbRow>();
  const series = row ? mapSeriesRow(row) : null;
  if (!series) return null;

  const days = range === "1m" ? 31 : range === "3m" ? 95 : range === "1y" ? 370 : 1110;
  const nowMs = Date.now();
  const todayIso = new Date(nowMs).toISOString().slice(0, 10);
  const cutoff = new Date(nowMs - days * 86_400_000).toISOString().slice(0, 10);
  const { results } = await db.prepare(
    `SELECT obs_date AS date, value FROM macro_points
     WHERE series_id = ? AND obs_date >= ? AND obs_date <= ?
     ORDER BY obs_date ASC`,
  ).bind(seriesId, cutoff, todayIso).all<{ date: string; value: number }>();

  const values = results.map(p => p.value);
  const min = values.length ? Math.min(...values) : null;
  const max = values.length ? Math.max(...values) : null;
  const mean = values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

  return {
    series,
    points: results,
    stats: {
      min,
      max,
      mean: mean !== null ? Math.round(mean * 10000) / 10000 : null,
      zScore3y: series.zScore3y,
      pctRank3y: series.pctRank3y,
    },
  };
}

/**
 * Min-max bucket downsampling that preserves the first/last points and all local spikes/troughs
 * (such as brief yield curve inversions or volatility spikes) within `maxPoints`.
 */
export function downsampleSeriesPoints(
  points: Array<{ date: string; value: number }>,
  maxPoints = 96,
): Array<{ date: string; value: number }> {
  if (points.length <= maxPoints || maxPoints < 4) return points;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const interior = points.slice(1, -1);
  const bucketCount = Math.floor((maxPoints - 2) / 2);
  if (bucketCount < 1) return [first, last];

  const middle: Array<{ date: string; value: number }> = [];
  for (let b = 0; b < bucketCount; b += 1) {
    const start = Math.floor((b * interior.length) / bucketCount);
    const end = Math.floor(((b + 1) * interior.length) / bucketCount);
    if (start >= end) continue;
    let minIdx = start;
    let maxIdx = start;
    for (let i = start + 1; i < end; i += 1) {
      if (interior[i]!.value < interior[minIdx]!.value) minIdx = i;
      if (interior[i]!.value > interior[maxIdx]!.value) maxIdx = i;
    }
    if (minIdx < maxIdx) {
      middle.push(interior[minIdx]!, interior[maxIdx]!);
    } else if (maxIdx < minIdx) {
      middle.push(interior[maxIdx]!, interior[minIdx]!);
    } else {
      middle.push(interior[minIdx]!);
    }
  }
  return [first, ...middle, last];
}

export async function readMacroSeriesPointsBatch(
  db: D1Database,
  range: MacroSeriesPointsRange = "1y",
  maxPointsPerSeries = 96,
  nowMs = Date.now(),
): Promise<MacroAdminSeriesPointsResponse> {
  const todayIso = new Date(nowMs).toISOString().slice(0, 10);
  const days = range === "1m" ? 35 : range === "3m" ? 95 : range === "1y" ? 370 : 1110;
  const cutoff = new Date(nowMs - days * 86_400_000).toISOString().slice(0, 10);
  const cutoff3y = new Date(nowMs - 1110 * 86_400_000).toISOString().slice(0, 10);
  const lowFreqIds = MACRO_SERIES_CATALOG
    .filter(s => s.frequency === "monthly" || s.frequency === "quarterly")
    .map(s => s.seriesId);
  const needsLowFreqFallback = range !== "3y" && lowFreqIds.length > 0;

  type BatchPointRow = { series_id: string; date: string; value: number };

  const [primaryRes, lowFreqRes] = await Promise.all([
    db.prepare(
      `SELECT series_id, obs_date AS date, value FROM macro_points
       WHERE obs_date >= ? AND obs_date <= ?
       ORDER BY series_id, obs_date ASC`,
    ).bind(cutoff, todayIso).all<BatchPointRow>(),
    needsLowFreqFallback
      ? db.prepare(
          `SELECT series_id, obs_date AS date, value FROM macro_points
           WHERE series_id IN (${lowFreqIds.map(() => "?").join(", ")}) AND obs_date >= ? AND obs_date <= ?
           ORDER BY series_id, obs_date ASC`,
        ).bind(...lowFreqIds, cutoff3y, todayIso).all<BatchPointRow>()
      : Promise.resolve({ results: [] as BatchPointRow[] }),
  ]);

  const rawBySeries = new Map<string, Array<{ date: string; value: number }>>();
  for (const row of primaryRes.results) {
    let list = rawBySeries.get(row.series_id);
    if (!list) {
      list = [];
      rawBySeries.set(row.series_id, list);
    }
    list.push({ date: row.date, value: row.value });
  }

  if (needsLowFreqFallback) {
    for (const id of lowFreqIds) rawBySeries.set(id, []);
    for (const row of lowFreqRes.results) {
      rawBySeries.get(row.series_id)?.push({ date: row.date, value: row.value });
    }
  }

  const pointsBySeries: Record<string, Array<{ date: string; value: number }>> = {};
  const effectiveRangeBySeries: Record<string, MacroSeriesPointsRange> = {};
  for (const def of MACRO_SERIES_CATALOG) {
    const raw = rawBySeries.get(def.seriesId) ?? [];
    pointsBySeries[def.seriesId] = downsampleSeriesPoints(raw, maxPointsPerSeries);
    effectiveRangeBySeries[def.seriesId] =
      range !== "3y" && (def.frequency === "monthly" || def.frequency === "quarterly")
        ? "3y"
        : range;
  }

  return {
    range,
    generatedAt: new Date(nowMs).toISOString(),
    effectiveRangeBySeries,
    pointsBySeries,
  };
}

export async function insertMacroSyncRun(db: D1Database, run: MacroSyncRunRecord): Promise<void> {
  await db.prepare(
    `INSERT INTO macro_sync_runs (
       run_id, trigger_type, status, series_synced, points_upserted, anomalies_json,
       snapshot_id, scheduled_report_id, error, started_at, completed_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    run.runId,
    run.triggerType,
    run.status,
    run.seriesSynced,
    run.pointsUpserted,
    JSON.stringify(run.anomalies),
    run.snapshotId,
    run.scheduledReportId,
    run.error,
    run.startedAt,
    run.completedAt,
  ).run();
}

export async function completeMacroSyncRun(db: D1Database, run: MacroSyncRunRecord): Promise<void> {
  await db.prepare(
    `UPDATE macro_sync_runs
     SET status = ?, series_synced = ?, points_upserted = ?, anomalies_json = ?,
         snapshot_id = ?, scheduled_report_id = ?, error = ?, completed_at = ?
     WHERE run_id = ?`,
  ).bind(
    run.status,
    run.seriesSynced,
    run.pointsUpserted,
    JSON.stringify(run.anomalies),
    run.snapshotId,
    run.scheduledReportId,
    run.error,
    run.completedAt ?? new Date().toISOString(),
    run.runId,
  ).run();
}

export async function listRecentMacroSyncRuns(db: D1Database, limit = 12): Promise<MacroSyncRunRecord[]> {
  const { results } = await db.prepare(
    `SELECT run_id, trigger_type, status, series_synced, points_upserted, anomalies_json,
            snapshot_id, scheduled_report_id, error, started_at, completed_at
     FROM macro_sync_runs
     ORDER BY started_at DESC
     LIMIT ?`,
  ).bind(limit).all<{
    run_id: string;
    trigger_type: string;
    status: string;
    series_synced: number;
    points_upserted: number;
    anomalies_json: string;
    snapshot_id: string | null;
    scheduled_report_id: string | null;
    error: string | null;
    started_at: string;
    completed_at: string | null;
  }>();

  return results.map(r => ({
    runId: r.run_id,
    triggerType: r.trigger_type,
    status: r.status,
    seriesSynced: r.series_synced,
    pointsUpserted: r.points_upserted,
    anomalies: parseJson<MacroAnomalySignal[]>(r.anomalies_json, []),
    snapshotId: r.snapshot_id,
    scheduledReportId: r.scheduled_report_id,
    error: r.error,
    startedAt: r.started_at,
    completedAt: r.completed_at,
  }));
}

export type MacroSnapshotDbRecord = {
  snapshotId: string;
  ledgerHash: string;
  materialAnchorHash: string;
  asOf: string;
  regime: MacroRegime;
  regimeConfidence: number;
  valuationPack: MacroValuationPack;
  summary: MacroSnapshotSummary;
  r2Key: string;
  stageReportId: string | null;
  stageVersion: string | null;
  stageR2Key: string | null;
  createdAt: string;
};

export async function readLatestMacroSnapshotRecord(db: D1Database): Promise<MacroSnapshotDbRecord | null> {
  const row = await db.prepare(
    `SELECT snapshot_id, ledger_hash, material_anchor_hash, as_of, regime, regime_confidence,
            valuation_pack_json, summary_json, r2_key, stage_report_id, stage_version, stage_r2_key, created_at
     FROM macro_snapshots
     ORDER BY created_at DESC
     LIMIT 1`,
  ).first<{
    snapshot_id: string;
    ledger_hash: string;
    material_anchor_hash: string;
    as_of: string;
    regime: string;
    regime_confidence: number;
    valuation_pack_json: string;
    summary_json: string;
    r2_key: string;
    stage_report_id: string | null;
    stage_version: string | null;
    stage_r2_key: string | null;
    created_at: string;
  }>();

  if (!row) return null;
  return {
    snapshotId: row.snapshot_id,
    ledgerHash: row.ledger_hash,
    materialAnchorHash: row.material_anchor_hash,
    asOf: row.as_of,
    regime: row.regime as MacroRegime,
    regimeConfidence: row.regime_confidence,
    valuationPack: JSON.parse(row.valuation_pack_json) as MacroValuationPack,
    summary: JSON.parse(row.summary_json) as MacroSnapshotSummary,
    r2Key: row.r2_key,
    stageReportId: row.stage_report_id,
    stageVersion: row.stage_version,
    stageR2Key: row.stage_r2_key,
    createdAt: row.created_at,
  };
}

export async function insertMacroSnapshotRecord(db: D1Database, rec: MacroSnapshotDbRecord): Promise<void> {
  await db.prepare(
    `INSERT INTO macro_snapshots (
       snapshot_id, ledger_hash, material_anchor_hash, as_of, regime, regime_confidence,
       valuation_pack_json, summary_json, r2_key, stage_report_id, stage_version, stage_r2_key, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    rec.snapshotId,
    rec.ledgerHash,
    rec.materialAnchorHash,
    rec.asOf,
    rec.regime,
    rec.regimeConfidence,
    JSON.stringify(rec.valuationPack),
    JSON.stringify(rec.summary),
    rec.r2Key,
    rec.stageReportId,
    rec.stageVersion,
    rec.stageR2Key,
    rec.createdAt,
  ).run();
}

export async function bindMacroSnapshotStageArtifact(
  db: D1Database,
  snapshotId: string,
  reportId: string,
  version: string,
  r2Key: string,
): Promise<void> {
  await db.prepare(
    `UPDATE macro_snapshots
     SET stage_report_id = ?, stage_version = ?, stage_r2_key = ?
     WHERE snapshot_id = ?`,
  ).bind(reportId, version, r2Key, snapshotId).run();
}
