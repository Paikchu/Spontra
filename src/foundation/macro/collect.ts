import { requireDb } from "../../core.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { MACRO_SERIES_CATALOG } from "./catalog.ts";
import { computeMacroPointMetrics, synthesizeDerivedMacroSeries } from "./compute.ts";
import type {
  MacroAnomalySignal,
  MacroSignal,
  MacroSyncRunRecord,
  MacroValuationPack,
  MacroYieldCurveAnalysis,
} from "./contract.ts";
import { selectNotableMacroSignals } from "./monitors.ts";
import { fetchCftcMacroSeries } from "./providers/cftc.ts";
import { fetchDefiLlamaMacroSeries } from "./providers/defillama.ts";
import { fetchFredMacroSeries } from "./providers/fred.ts";
import { fetchNyFedMacroSeries } from "./providers/nyfed.ts";
import { fetchOfrMacroSeries } from "./providers/ofr.ts";
import { fetchTreasuryCurveSeries } from "./providers/treasury-curve.ts";
import { fetchTreasuryFiscalSeries } from "./providers/treasury-fiscal.ts";
import { sortAndDedupePoints, type ProviderPoint, type ProviderSeriesResult } from "./providers/types.ts";
import { fetchYahooMacroProxies } from "./providers/yahoo-fallback.ts";
import { buildAndFreezeMacroLedger, type MacroFrozenLedger } from "./snapshot.ts";
import {
  batchUpdateMacroSeriesRows,
  completeMacroSyncRun,
  deleteFutureMacroPoints,
  ensureMacroSeriesCatalogSeeded,
  failStaleRunningMacroSyncRuns,
  insertMacroSyncRun,
  listMacroSeriesRows,
  listRecentMacroSyncRuns,
  prepareMacroSeriesUpdateStatement,
  readMacroHarnessConfig,
  readRecentPointsMap,
  upsertMacroSeriesPoints,
} from "./store.ts";

export type MacroSyncOutcome = {
  runId: string;
  snapshot: MacroFrozenLedger;
  seriesSynced: number;
  pointsUpserted: number;
  anomalies: MacroAnomalySignal[];
  signals: MacroSignal[];
  notableSignals: MacroSignal[];
  yieldCurveAnalysis: MacroYieldCurveAnalysis | null;
};

/**
 * Pure deterministic macro telemetry sync (zero LLM calls, zero macro research agent runs).
 * Collects 8-pillar data across configured providers, derives composite series, and freezes a snapshot.
 */
export async function syncMacroTelemetry(
  env: AnalysisEnv,
  triggerType: "manual" | "cron" = "manual",
  now = new Date(),
): Promise<MacroSyncOutcome> {
  const db = requireDb(env);
  const snapEnv = { DB: db, SEC_FILINGS: env.SEC_FILINGS };
  const nowIso = now.toISOString();
  const runId = `macro_sync_${nowIso.replace(/[^0-9]/g, "").slice(0, 14)}_${crypto.randomUUID().slice(0, 6)}`;

  const run: MacroSyncRunRecord = {
    runId,
    triggerType,
    status: "running",
    seriesSynced: 0,
    pointsUpserted: 0,
    anomalies: [],
    snapshotId: null,
    scheduledReportId: null,
    error: null,
    startedAt: nowIso,
    completedAt: null,
  };
  await insertMacroSyncRun(db, run);

  try {
    await ensureMacroSeriesCatalogSeeded(db, nowIso);
    const [harness, rows] = await Promise.all([
      readMacroHarnessConfig(db),
      listMacroSeriesRows(db),
    ]);
    const enabledIds = new Set(rows.filter(r => r.enabled).map(r => r.seriesId));
    const defs = MACRO_SERIES_CATALOG.filter(d => enabledIds.has(d.seriesId) && !d.isDerived);

    const treasuryDefs = harness.providers.treasuryCurveEnabled ? defs.filter(d => d.provider === "treasury_curve") : [];
    const treasuryFiscalDefs = harness.providers.treasuryFiscalEnabled ? defs.filter(d => d.provider === "treasury_fiscal") : [];
    const nyfedDefs = harness.providers.nyfedEnabled ? defs.filter(d => d.provider === "nyfed") : [];
    const fredDefs = harness.providers.fredEnabled ? defs.filter(d => d.provider === "fred") : [];
    const ofrDefs = harness.providers.ofrEnabled ? defs.filter(d => d.provider === "ofr") : [];
    const cftcDefs = harness.providers.cftcEnabled ? defs.filter(d => d.provider === "cftc") : [];
    const defillamaDefs = harness.providers.defillamaEnabled ? defs.filter(d => d.provider === "defillama") : [];
    const yahooDefs = harness.providers.yahooFallbackEnabled ? defs.filter(d => d.provider === "yahoo_fallback") : [];

    const todayIso = nowIso.slice(0, 10);
    const [, existingPointsMap, wave1Results] = await Promise.all([
      deleteFutureMacroPoints(db, todayIso),
      readRecentPointsMap(db, 780),
      Promise.all([
        fetchTreasuryCurveSeries(treasuryDefs, now),
        fetchTreasuryFiscalSeries(treasuryFiscalDefs, now),
        fetchNyFedMacroSeries(nyfedDefs, now),
        fetchOfrMacroSeries(ofrDefs, now),
        fetchCftcMacroSeries(cftcDefs, now, env.CFTC_APP_TOKEN),
        fetchDefiLlamaMacroSeries(defillamaDefs, now),
      ]),
    ]);
    const wave2Results = await Promise.all([
      fetchFredMacroSeries(fredDefs, now, env.FRED_API_KEY),
      fetchYahooMacroProxies(yahooDefs, now),
    ]);

    const flatResults: ProviderSeriesResult[] = [...wave1Results.flat(), ...wave2Results.flat()];
    const defById = new Map(MACRO_SERIES_CATALOG.map(d => [d.seriesId, d]));

    const existingBySeriesDate = new Map<string, Map<string, number>>();
    const workingPointsMap = new Map<string, ProviderPoint[]>();
    for (const [seriesId, pts] of existingPointsMap.entries()) {
      workingPointsMap.set(seriesId, pts);
      existingBySeriesDate.set(seriesId, new Map(pts.map(pt => [pt.date, pt.value])));
    }

    const metadataStmts: D1PreparedStatement[] = [];
    let seriesSynced = 0;
    let pointsUpserted = 0;
    for (const res of flatResults) {
      const def = defById.get(res.seriesId);
      if (!def) continue;
      const cleanPoints = sortAndDedupePoints(res.points).filter(p => p.date <= todayIso);
      const priorPoints = workingPointsMap.get(def.seriesId) ?? [];
      if (cleanPoints.length > 0) {
        workingPointsMap.set(def.seriesId, sortAndDedupePoints([...priorPoints, ...cleanPoints]).slice(-780));
      }
      const metrics = computeMacroPointMetrics(cleanPoints);
      const effectiveError = res.error ?? (cleanPoints.length === 0 ? "No observations returned" : undefined);
      const upserted = await upsertMacroSeriesPoints(db, def, cleanPoints, metrics, nowIso, effectiveError, {
        existingByDate: existingBySeriesDate.get(def.seriesId),
        skipFutureDelete: true,
        skipSeriesRowUpdate: true,
      });
      metadataStmts.push(prepareMacroSeriesUpdateStatement(db, def, metrics, nowIso, effectiveError));
      if (cleanPoints.length) seriesSynced += 1;
      pointsUpserted += upserted;
    }

    const derivedMap = synthesizeDerivedMacroSeries(workingPointsMap);
    for (const [derivedId, derivedPoints] of derivedMap.entries()) {
      if (!enabledIds.has(derivedId)) continue;
      const def = defById.get(derivedId);
      if (!def) continue;
      if (derivedPoints.length > 0) {
        workingPointsMap.set(derivedId, derivedPoints.slice(-780));
      }
      const metrics = computeMacroPointMetrics(derivedPoints);
      const effectiveError = derivedPoints.length === 0 ? "No observations derived" : undefined;
      const upserted = await upsertMacroSeriesPoints(db, def, derivedPoints, metrics, nowIso, effectiveError, {
        existingByDate: existingBySeriesDate.get(derivedId),
        skipFutureDelete: true,
        skipSeriesRowUpdate: true,
      });
      metadataStmts.push(prepareMacroSeriesUpdateStatement(db, def, metrics, nowIso, effectiveError));
      if (derivedPoints.length) seriesSynced += 1;
      pointsUpserted += upserted;
    }

    await batchUpdateMacroSeriesRows(db, metadataStmts);
    const snapshot = await buildAndFreezeMacroLedger(snapEnv, nowIso, { preloadedPointsMap: workingPointsMap });

    run.status = "completed";
    run.seriesSynced = seriesSynced;
    run.pointsUpserted = pointsUpserted;
    run.anomalies = snapshot.summary.anomalies;
    run.snapshotId = snapshot.snapshotId;
    run.scheduledReportId = null;
    run.completedAt = new Date().toISOString();
    await completeMacroSyncRun(db, run);

    const signals = snapshot.summary.signals ?? [];
    const notableSignals = selectNotableMacroSignals(signals);
    const yieldCurveAnalysis = snapshot.summary.yieldCurveAnalysis ?? null;

    return {
      runId,
      snapshot,
      seriesSynced,
      pointsUpserted,
      anomalies: snapshot.summary.anomalies,
      signals,
      notableSignals,
      yieldCurveAnalysis,
    };
  } catch (error) {
    run.status = "failed";
    run.error = error instanceof Error ? error.message : String(error);
    run.completedAt = new Date().toISOString();
    await completeMacroSyncRun(db, run);
    throw error;
  }
}

const CRON_LOCK_WINDOW_MS = 15 * 60_000;

export function decideMacroCronSyncAction(input: {
  enabled: boolean;
  telemetrySyncIntervalMinutes: number;
  recentRuns: MacroSyncRunRecord[];
  hasPendingEnabledSeries: boolean;
  nowMs: number;
}): { action: "run" | "skip"; reason: string } {
  if (!input.enabled) {
    return { action: "skip", reason: "disabled" };
  }

  const activeRun = input.recentRuns.find(r => {
    if (r.status !== "running") return false;
    const startedMs = Date.parse(r.startedAt);
    return Number.isFinite(startedMs) && input.nowMs - startedMs < CRON_LOCK_WINDOW_MS;
  });
  if (activeRun) {
    return { action: "skip", reason: "already_running" };
  }

  const latestRun = input.recentRuns[0];
  if (latestRun?.status === "failed") {
    const failedTs = Date.parse(latestRun.completedAt ?? latestRun.startedAt);
    if (Number.isFinite(failedTs) && input.nowMs - failedTs < CRON_LOCK_WINDOW_MS) {
      return { action: "skip", reason: "retry_backoff" };
    }
  }

  const lastCompleted = input.recentRuns.find(r => r.status === "completed" && r.completedAt);
  if (!lastCompleted?.completedAt) {
    return { action: "run", reason: "initial_sync" };
  }

  const completedMs = Date.parse(lastCompleted.completedAt);
  if (!Number.isFinite(completedMs)) {
    return { action: "run", reason: "initial_sync" };
  }
  const elapsedMs = input.nowMs - completedMs;
  if (elapsedMs >= input.telemetrySyncIntervalMinutes * 60_000) {
    return { action: "run", reason: "interval_elapsed" };
  }
  if (input.hasPendingEnabledSeries && elapsedMs >= CRON_LOCK_WINDOW_MS) {
    return { action: "run", reason: "pending_series_backfill" };
  }
  return { action: "skip", reason: "interval_not_elapsed" };
}

/** Pure telemetry cron refresh (no macro research agent scheduling). */
export async function refreshMacroTelemetry(
  env: AnalysisEnv,
  now = new Date(),
): Promise<{
  ok: boolean;
  skipped?: string;
  runId?: string;
  snapshotId?: string;
  asOf?: string;
  signals?: MacroSignal[];
  notableSignals?: MacroSignal[];
  yieldCurveAnalysis?: MacroYieldCurveAnalysis | null;
  valuationPack?: MacroValuationPack | null;
}> {
  const db = requireDb(env);
  const nowIso = now.toISOString();
  await ensureMacroSeriesCatalogSeeded(db, nowIso);
  await failStaleRunningMacroSyncRuns(db, new Date(now.getTime() - CRON_LOCK_WINDOW_MS).toISOString(), nowIso);
  const [harness, recentRuns, seriesRows] = await Promise.all([
    readMacroHarnessConfig(db),
    listRecentMacroSyncRuns(db, 10),
    listMacroSeriesRows(db),
  ]);

  const decision = decideMacroCronSyncAction({
    enabled: harness.enabled,
    telemetrySyncIntervalMinutes: harness.telemetrySyncIntervalMinutes,
    recentRuns,
    hasPendingEnabledSeries: seriesRows.some(r => r.enabled && r.status === "pending"),
    nowMs: now.getTime(),
  });
  if (decision.action === "skip") {
    return { ok: true, skipped: decision.reason };
  }

  const outcome = await syncMacroTelemetry(env, "cron", now);
  return {
    ok: true,
    runId: outcome.runId,
    snapshotId: outcome.snapshot.snapshotId,
    asOf: outcome.snapshot.asOf,
    signals: outcome.signals,
    notableSignals: outcome.notableSignals,
    yieldCurveAnalysis: outcome.yieldCurveAnalysis,
    valuationPack: outcome.snapshot.valuationPack,
  };
}
