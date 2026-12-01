import type {
  CapitalFlowPillar,
  CapitalFlowSeriesDetailResponse,
  CapitalFlowSeriesLatest,
  CapitalFlowSeriesRange,
  CapitalFlowSeriesStatus,
  CapitalFlowSnapshotSummary,
  CapitalFlowSyncRun,
  FlowBasis,
} from "./contract.ts";
import { CAPITAL_FLOW_CATALOG, getCatalogSeries } from "./catalog.ts";
import { formatFlowValue, type ComputedPoint } from "./compute.ts";
import { isProviderConfigured, type OptionalPaidKeys } from "./providers/optional-paid.ts";

export type CapitalFlowDbEnv = OptionalPaidKeys & {
  DB?: D1Database;
  FRED_API_KEY?: string;
  CFTC_APP_TOKEN?: string;
  SEC_FILINGS?: {
    get(key: string): Promise<{ text(): Promise<string> } | null>;
    put(key: string, value: string, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  };
};

type SeriesRow = {
  series_id: string;
  pillar: CapitalFlowPillar;
  basis: FlowBasis;
  provider: string;
  label_zh: string;
  label_en: string;
  unit: string;
  currency: string | null;
  frequency: "daily" | "weekly" | "monthly" | "quarterly" | "event";
  lag_days: number;
  source_url: string;
  definition: string;
  enabled: number;
  last_fetched_at: string | null;
  last_observation_date: string | null;
  last_error: string | null;
  updated_at: string;
};

type PointRow = {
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

type SnapshotRow = {
  snapshot_id: string;
  as_of: string;
  version_hash: string;
  regime: CapitalFlowSnapshotSummary["regime"];
  ledger_r2_key: string;
  stage_report_id: string | null;
  stage_version: string | null;
  stage_r2_key: string | null;
  harness_config_version: number;
  freshness: CapitalFlowSnapshotSummary["freshness"];
  summary_json: string;
  published_at: string | null;
  created_at: string;
};

type SyncRunRow = {
  sync_id: string;
  trigger_kind: string;
  status: CapitalFlowSyncRun["status"];
  series_attempted: number;
  series_observed: number;
  series_missing: number;
  errors_json: string | null;
  snapshot_id: string | null;
  started_at: string;
  finished_at: string | null;
};

export const RANGE_DAYS: Record<CapitalFlowSeriesRange, number> = {
  "1m": 32,
  "3m": 95,
  "6m": 185,
  "1y": 368,
  "3y": 1098,
  "5y": 1830,
};

export async function seedCapitalFlowCatalog(db: D1Database, nowIso = new Date().toISOString()): Promise<void> {
  const stmts = CAPITAL_FLOW_CATALOG.map((item) =>
    db.prepare(`
      INSERT INTO capital_flow_series (
        series_id, pillar, basis, provider, label_zh, label_en, unit, currency,
        frequency, lag_days, source_url, definition, enabled, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      ON CONFLICT(series_id) DO UPDATE SET
        pillar = excluded.pillar,
        basis = excluded.basis,
        provider = excluded.provider,
        label_zh = excluded.label_zh,
        label_en = excluded.label_en,
        unit = excluded.unit,
        currency = excluded.currency,
        frequency = excluded.frequency,
        lag_days = excluded.lag_days,
        source_url = excluded.source_url,
        definition = excluded.definition,
        updated_at = excluded.updated_at
    `).bind(
      item.seriesId,
      item.pillar,
      item.basis,
      item.provider,
      item.labelZh,
      item.labelEn,
      item.unit,
      item.currency,
      item.frequency,
      item.lagDays,
      item.sourceUrl,
      item.definition,
      nowIso,
    ),
  );
  for (let i = 0; i < stmts.length; i += 40) {
    await db.batch(stmts.slice(i, i + 40));
  }
}

export async function ensureCapitalFlowCatalogSeeded(db: D1Database): Promise<void> {
  const row = await db.prepare("SELECT COUNT(*) AS cnt FROM capital_flow_series").first<{ cnt: number }>();
  if (!row || row.cnt < CAPITAL_FLOW_CATALOG.length) {
    await seedCapitalFlowCatalog(db);
  }
}

export async function readEnabledSeriesIds(db: D1Database, filterPillars?: CapitalFlowPillar[]): Promise<Set<string>> {
  await ensureCapitalFlowCatalogSeeded(db);
  const rows = await db.prepare("SELECT series_id, pillar FROM capital_flow_series WHERE enabled = 1")
    .all<{ series_id: string; pillar: CapitalFlowPillar }>();
  const allowedPillars = filterPillars?.length ? new Set(filterPillars) : null;
  return new Set(
    rows.results
      .filter((r) => !allowedPillars || allowedPillars.has(r.pillar))
      .map((r) => r.series_id),
  );
}

export async function upsertSeriesBatch(
  db: D1Database,
  seriesId: string,
  points: ComputedPoint[],
  meta: {
    fetchedAt: string;
    lagDays: number;
    rawKey: string | null;
    contentHash: string | null;
    lastError: string | null;
  },
): Promise<void> {
  const latest = points.at(-1) ?? null;
  const stmts: D1PreparedStatement[] = [];

  for (const pt of points) {
    const availableAt = new Date(Date.parse(`${pt.obsDate}T00:00:00Z`) + meta.lagDays * 86_400_000).toISOString();
    stmts.push(
      db.prepare(`
        INSERT INTO capital_flow_points (
          series_id, obs_date, value, status, delta_1w, delta_4w, delta_13w,
          pct_rank_3y, zscore_1y, r2_raw_key, content_hash, available_at, collected_at
        ) VALUES (?, ?, ?, 'observed', ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(series_id, obs_date) DO UPDATE SET
          value = excluded.value,
          status = excluded.status,
          delta_1w = excluded.delta_1w,
          delta_4w = excluded.delta_4w,
          delta_13w = excluded.delta_13w,
          pct_rank_3y = excluded.pct_rank_3y,
          zscore_1y = excluded.zscore_1y,
          r2_raw_key = COALESCE(excluded.r2_raw_key, capital_flow_points.r2_raw_key),
          content_hash = COALESCE(excluded.content_hash, capital_flow_points.content_hash),
          available_at = excluded.available_at,
          collected_at = excluded.collected_at
      `).bind(
        seriesId,
        pt.obsDate,
        pt.value,
        pt.delta1w,
        pt.delta4w,
        pt.delta13w,
        pt.pctRank3y,
        pt.zscore1y,
        meta.rawKey,
        meta.contentHash,
        availableAt,
        meta.fetchedAt,
      ),
    );
  }

  for (let i = 0; i < stmts.length; i += 45) {
    await db.batch(stmts.slice(i, i + 45));
  }

  await db.prepare(`
    UPDATE capital_flow_series
    SET last_fetched_at = ?,
        last_observation_date = COALESCE(?, last_observation_date),
        last_error = ?,
        updated_at = ?
    WHERE series_id = ?
  `).bind(
    meta.fetchedAt,
    latest?.obsDate ?? null,
    meta.lastError,
    meta.fetchedAt,
    seriesId,
  ).run();
}

export async function toggleCapitalFlowSeries(
  env: CapitalFlowDbEnv,
  seriesId: string,
  enabled: boolean,
): Promise<{ seriesId: string; enabled: boolean; updatedAt: string }> {
  if (!env.DB) throw new Error("Database unavailable");
  await ensureCapitalFlowCatalogSeeded(env.DB);
  const updatedAt = new Date().toISOString();
  const res = await env.DB
    .prepare("UPDATE capital_flow_series SET enabled = ?, updated_at = ? WHERE series_id = ?")
    .bind(enabled ? 1 : 0, updatedAt, seriesId)
    .run();
  if (!res.meta.changes) {
    throw new Error(`Unknown capital-flow series: ${seriesId}`);
  }
  return { seriesId, enabled, updatedAt };
}

export async function readAllSeriesWithLatest(env: CapitalFlowDbEnv): Promise<CapitalFlowSeriesStatus[]> {
  if (!env.DB) return [];
  await ensureCapitalFlowCatalogSeeded(env.DB);
  const rows = await env.DB.prepare("SELECT * FROM capital_flow_series ORDER BY pillar, series_id").all<SeriesRow>();
  const latestRows = await env.DB.prepare(`
    SELECT p.series_id, p.obs_date, p.value, p.status, p.delta_1w, p.delta_4w, p.delta_13w, p.pct_rank_3y, p.zscore_1y
    FROM capital_flow_points p
    JOIN (
      SELECT series_id, MAX(obs_date) AS max_date
      FROM capital_flow_points
      GROUP BY series_id
    ) latest ON latest.series_id = p.series_id AND latest.max_date = p.obs_date
  `).all<PointRow>();

  const latestMap = new Map<string, PointRow>(latestRows.results.map((r) => [r.series_id, r]));
  return rows.results.map((row) => {
    const def = getCatalogSeries(row.series_id);
    const pt = latestMap.get(row.series_id);
    const latest: CapitalFlowSeriesLatest | null = pt
      ? {
          obsDate: pt.obs_date,
          value: pt.value,
          formattedValue: formatFlowValue(pt.value, row.unit),
          status: pt.status,
          delta1w: pt.delta_1w,
          delta4w: pt.delta_4w,
          delta13w: pt.delta_13w,
          pctRank3y: pt.pct_rank_3y,
          zscore1y: pt.zscore_1y,
        }
      : null;
    return {
      seriesId: row.series_id,
      pillar: row.pillar,
      basis: row.basis,
      provider: row.provider,
      labelZh: row.label_zh,
      labelEn: row.label_en,
      unit: row.unit,
      currency: row.currency,
      frequency: row.frequency,
      lagDays: row.lag_days,
      sourceUrl: row.source_url,
      definition: row.definition,
      isPaidOptional: Boolean(def?.isPaidOptional),
      componentSeriesIds: def?.componentSeriesIds,
      enabled: row.enabled === 1,
      providerConfigured: isProviderConfigured(row.provider, env),
      lastFetchedAt: row.last_fetched_at,
      lastObservationDate: row.last_observation_date,
      lastError: row.last_error,
      updatedAt: row.updated_at,
      latest,
    };
  });
}

export async function readCapitalFlowSeries(
  env: CapitalFlowDbEnv,
  seriesId: string,
  range: CapitalFlowSeriesRange = "3m",
): Promise<CapitalFlowSeriesDetailResponse | null> {
  if (!env.DB) return null;
  await ensureCapitalFlowCatalogSeeded(env.DB);
  const meta = await env.DB.prepare("SELECT * FROM capital_flow_series WHERE series_id = ?").bind(seriesId).first<SeriesRow>();
  if (!meta) return null;

  const days = RANGE_DAYS[range] ?? 95;
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const pts = await env.DB.prepare(`
    SELECT series_id, obs_date, value, status, delta_1w, delta_4w, delta_13w, pct_rank_3y, zscore_1y
    FROM capital_flow_points
    WHERE series_id = ? AND obs_date >= ?
    ORDER BY obs_date ASC
  `).bind(seriesId, cutoff).all<PointRow>();

  // Fall back to latest 60 observations if range window is sparse (e.g. quarterly Form PF)
  const effectivePts = pts.results.length
    ? pts.results
    : (await env.DB.prepare(`
        SELECT series_id, obs_date, value, status, delta_1w, delta_4w, delta_13w, pct_rank_3y, zscore_1y
        FROM capital_flow_points
        WHERE series_id = ?
        ORDER BY obs_date DESC
        LIMIT 60
      `).bind(seriesId).all<PointRow>()).results.reverse();

  const lastPt = effectivePts.at(-1);
  const latest: CapitalFlowSeriesLatest = lastPt
    ? {
        obsDate: lastPt.obs_date,
        value: lastPt.value,
        formattedValue: formatFlowValue(lastPt.value, meta.unit),
        status: lastPt.status,
        delta1w: lastPt.delta_1w,
        delta4w: lastPt.delta_4w,
        delta13w: lastPt.delta_13w,
        pctRank3y: lastPt.pct_rank_3y,
        zscore1y: lastPt.zscore_1y,
      }
    : {
        obsDate: null,
        value: null,
        formattedValue: null,
        status: "missing",
        delta1w: null,
        delta4w: null,
        delta13w: null,
        pctRank3y: null,
        zscore1y: null,
      };

  const def = getCatalogSeries(seriesId);
  const components: CapitalFlowSeriesDetailResponse["components"] = [];
  for (const compId of def?.componentSeriesIds ?? []) {
    const compMeta = await env.DB.prepare("SELECT series_id, label_zh, label_en, unit, basis FROM capital_flow_series WHERE series_id = ?")
      .bind(compId).first<{ series_id: string; label_zh: string; label_en: string; unit: string; basis: FlowBasis }>();
    if (!compMeta) continue;
    const compPts = await env.DB.prepare(`
      SELECT obs_date, value
      FROM capital_flow_points
      WHERE series_id = ? AND obs_date >= ?
      ORDER BY obs_date ASC
    `).bind(compId, cutoff).all<{ obs_date: string; value: number | null }>();
    components.push({
      seriesId: compMeta.series_id,
      labelZh: compMeta.label_zh,
      labelEn: compMeta.label_en,
      unit: compMeta.unit,
      basis: compMeta.basis,
      latestValue: compPts.results.at(-1)?.value ?? null,
      points: compPts.results.map((r) => ({ obsDate: r.obs_date, value: r.value })),
    });
  }

  const seriesStatus: CapitalFlowSeriesStatus = {
    seriesId: meta.series_id,
    pillar: meta.pillar,
    basis: meta.basis,
    provider: meta.provider,
    labelZh: meta.label_zh,
    labelEn: meta.label_en,
    unit: meta.unit,
    currency: meta.currency,
    frequency: meta.frequency,
    lagDays: meta.lag_days,
    sourceUrl: meta.source_url,
    definition: meta.definition,
    isPaidOptional: Boolean(def?.isPaidOptional),
    componentSeriesIds: def?.componentSeriesIds,
    enabled: meta.enabled === 1,
    providerConfigured: isProviderConfigured(meta.provider, env),
    lastFetchedAt: meta.last_fetched_at,
    lastObservationDate: meta.last_observation_date,
    lastError: meta.last_error,
    updatedAt: meta.updated_at,
    latest,
  };

  return {
    schemaVersion: "capital-flow-series.v1",
    series: seriesStatus,
    range,
    latest,
    points: effectivePts.map((r) => ({
      obsDate: r.obs_date,
      value: r.value,
      status: r.status,
      delta1w: r.delta_1w,
      delta4w: r.delta_4w,
      delta13w: r.delta_13w,
      pctRank3y: r.pct_rank_3y,
      zscore1y: r.zscore_1y,
    })),
    components,
  };
}

function mapSnapshotRow(row: SnapshotRow): CapitalFlowSnapshotSummary {
  const parsed = JSON.parse(row.summary_json) as Partial<CapitalFlowSnapshotSummary["summary"]>;
  return {
    snapshotId: row.snapshot_id,
    asOf: row.as_of,
    versionHash: row.version_hash,
    regime: row.regime,
    ledgerR2Key: row.ledger_r2_key,
    stageReportId: row.stage_report_id,
    stageVersion: row.stage_version,
    stageR2Key: row.stage_r2_key,
    harnessConfigVersion: row.harness_config_version,
    freshness: row.freshness,
    summary: {
      observedCount: parsed.observedCount ?? 0,
      missingCount: parsed.missingCount ?? 0,
      anomalyTriggersHit: parsed.anomalyTriggersHit ?? [],
      netLiquidityUsdBn: parsed.netLiquidityUsdBn ?? null,
      sofrIorbBps: parsed.sofrIorbBps ?? null,
      stablecoinMcapUsdBn: parsed.stablecoinMcapUsdBn ?? null,
    },
    publishedAt: row.published_at,
    createdAt: row.created_at,
  };
}

export async function readLatestSnapshot(db?: D1Database): Promise<CapitalFlowSnapshotSummary | null> {
  if (!db) return null;
  const row = await db.prepare("SELECT * FROM capital_flow_snapshots ORDER BY created_at DESC LIMIT 1").first<SnapshotRow>();
  return row ? mapSnapshotRow(row) : null;
}

export async function readSnapshots(db?: D1Database, limit = 15): Promise<CapitalFlowSnapshotSummary[]> {
  if (!db) return [];
  const rows = await db.prepare("SELECT * FROM capital_flow_snapshots ORDER BY created_at DESC LIMIT ?").bind(limit).all<SnapshotRow>();
  return rows.results.map(mapSnapshotRow);
}

export async function readSyncRuns(db?: D1Database, limit = 15): Promise<CapitalFlowSyncRun[]> {
  if (!db) return [];
  const rows = await db.prepare("SELECT * FROM capital_flow_sync_runs ORDER BY started_at DESC LIMIT ?").bind(limit).all<SyncRunRow>();
  return rows.results.map((r) => ({
    syncId: r.sync_id,
    triggerKind: r.trigger_kind,
    status: r.status,
    seriesAttempted: r.series_attempted,
    seriesObserved: r.series_observed,
    seriesMissing: r.series_missing,
    errors: r.errors_json ? (JSON.parse(r.errors_json) as CapitalFlowSyncRun["errors"]) : [],
    snapshotId: r.snapshot_id,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
  }));
}

export async function clearCapitalFlowSnapshotStage(
  env: { DB?: D1Database },
  reportId: string,
  version: string,
): Promise<void> {
  if (!env.DB) return;
  await env.DB.prepare(`
    UPDATE capital_flow_snapshots
    SET stage_report_id = NULL, stage_version = NULL, stage_r2_key = NULL, freshness = 'unavailable'
    WHERE stage_report_id = ? AND stage_version = ?
  `).bind(reportId, version).run();
}
