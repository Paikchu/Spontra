import { withRuns } from "../../../ai/durable-runs/binding.ts";
import { requireDb } from "../../../core.ts";
import { sha256 } from "../../../lib/sha256.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { effectiveProviderFor, modelFor, reasoningFor } from "../../../ai/config.ts";
import { freezePublicResearchInput, type PublicResearchRunInput } from "../shared/engine.ts";
import { listPublicResearch } from "../shared/store.ts";
import { MACRO_SERIES_CATALOG } from "./catalog.ts";
import { computeMacroPointMetrics, synthesizeDerivedMacroSeries } from "./compute.ts";
import type {
  MacroAnomalySignal,
  MacroHarnessConfig,
  MacroSignal,
  MacroSyncRunRecord,
  MacroValuationPack,
  MacroYieldCurveAnalysis,
} from "./contract.ts";
import { selectNotableMacroSignals } from "./monitors.ts";
import { MACRO_RESEARCH_STRATEGY } from "./policy.ts";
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
  completeMacroSyncRun,
  ensureMacroSeriesCatalogSeeded,
  insertMacroSyncRun,
  listMacroSeriesRows,
  listRecentMacroSyncRuns,
  readMacroHarnessConfig,
  readRecentPointsMap,
  upsertMacroSeriesPoints,
} from "./store.ts";

const stableJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b)))
      : x,
  );

export type MacroSyncOutcome = {
  runId: string;
  snapshot: MacroFrozenLedger;
  seriesSynced: number;
  pointsUpserted: number;
  anomalies: MacroAnomalySignal[];
  signals: MacroSignal[];
  notableSignals: MacroSignal[];
  yieldCurveAnalysis: MacroYieldCurveAnalysis | null;
  scheduledReportId: string | null;
};

export async function syncMacroTelemetry(
  env: AnalysisEnv,
  triggerType: "manual" | "cron" = "manual",
  now = new Date(),
  options?: { forceResearch?: boolean },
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

    const batchResults = await Promise.all([
      fetchTreasuryCurveSeries(treasuryDefs, now),
      fetchTreasuryFiscalSeries(treasuryFiscalDefs, now),
      fetchNyFedMacroSeries(nyfedDefs, now),
      fetchFredMacroSeries(fredDefs, now, env.FRED_API_KEY),
      fetchOfrMacroSeries(ofrDefs, now),
      fetchCftcMacroSeries(cftcDefs, now, env.CFTC_APP_TOKEN),
      fetchDefiLlamaMacroSeries(defillamaDefs, now),
      fetchYahooMacroProxies(yahooDefs, now),
    ]);

    const flatResults: ProviderSeriesResult[] = batchResults.flat();
    const defById = new Map(MACRO_SERIES_CATALOG.map(d => [d.seriesId, d]));
    const todayIso = nowIso.slice(0, 10);

    let seriesSynced = 0;
    let pointsUpserted = 0;
    for (const res of flatResults) {
      const def = defById.get(res.seriesId);
      if (!def) continue;
      const cleanPoints = sortAndDedupePoints(res.points).filter(p => p.date <= todayIso);
      const metrics = computeMacroPointMetrics(cleanPoints);
      const upserted = await upsertMacroSeriesPoints(db, def, cleanPoints, metrics, nowIso, res.error);
      if (cleanPoints.length) seriesSynced += 1;
      pointsUpserted += upserted;
    }

    const pointsMap: Map<string, ProviderPoint[]> = await readRecentPointsMap(db, 520);
    const derivedMap = synthesizeDerivedMacroSeries(pointsMap);
    for (const [derivedId, derivedPoints] of derivedMap.entries()) {
      if (!enabledIds.has(derivedId)) continue;
      const def = defById.get(derivedId);
      if (!def) continue;
      const metrics = computeMacroPointMetrics(derivedPoints);
      const upserted = await upsertMacroSeriesPoints(db, def, derivedPoints, metrics, nowIso);
      if (derivedPoints.length) seriesSynced += 1;
      pointsUpserted += upserted;
    }

    const snapshot = await buildAndFreezeMacroLedger(snapEnv, nowIso);

    let scheduledReportId: string | null = null;
    if (options?.forceResearch) {
      const triggered = await triggerMacroResearchRun(env, {
        reason: "Manual sync requested research run",
        force: true,
        snapshot,
      });
      scheduledReportId = triggered.reportId;
    } else if (triggerType === "cron") {
      scheduledReportId = await maybeScheduleMacroRun(env, snapshot, harness, now);
    }

    run.status = "completed";
    run.seriesSynced = seriesSynced;
    run.pointsUpserted = pointsUpserted;
    run.anomalies = snapshot.summary.anomalies;
    run.snapshotId = snapshot.snapshotId;
    run.scheduledReportId = scheduledReportId;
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
      scheduledReportId,
    };
  } catch (error) {
    run.status = "failed";
    run.error = error instanceof Error ? error.message : String(error);
    run.completedAt = new Date().toISOString();
    await completeMacroSyncRun(db, run);
    throw error;
  }
}

export async function triggerMacroResearchRun(
  env: AnalysisEnv,
  opts?: { reason?: string; force?: boolean; snapshot?: MacroFrozenLedger },
): Promise<{ reportId: string; runId: string; snapshotId: string; reused?: boolean }> {
  const db = requireDb(env);
  const snapEnv = { DB: db, SEC_FILINGS: env.SEC_FILINGS };
  const snapshot = opts?.snapshot ?? (await buildAndFreezeMacroLedger(snapEnv));
  const harness = await readMacroHarnessConfig(db);
  const now = new Date().toISOString();
  const reportId = `macro_us_${now.slice(0, 10).replaceAll("-", "")}_${snapshot.snapshotId.slice(-6)}`;

  const runInput: PublicResearchRunInput = {
    reportId,
    type: "macro",
    scope: {
      regions: ["US", "Global"],
      currency: "USD",
      industryId: null,
      description: "US & global macro telemetry, USD liquidity plumbing, institutional positioning/capital flows, yield curve, credit spreads, and direct valuation anchors.",
    },
    asOf: now,
    language: "zh-CN",
    question:
      opts?.reason
      ?? `Produce a disciplined institutional macro, liquidity & valuation-anchor research stage as of ${snapshot.asOf}. Combine frozen 8-pillar telemetry (growth, inflation, Treasury curve, credit/ERP, FX/commodities, policy, USD liquidity plumbing, institutional leverage & positioning) with verified primary web intelligence and emit valuation-aligned discount/growth/liquidity/scenario claims plus stageSpec for snapshot ${snapshot.snapshotId}.`,
    model: modelFor(env, "macro"),
    effort: reasoningFor(env, "macro"),
    providerId: effectiveProviderFor(env, "macro"),
    maxCalls: 96,
    maxTokens: 2_000_000,
    sourceUrls: [],
    allowedDomains: harness.webResearch.allowedDomains,
    filings: [],
    dependencies: [],
  };

  const strategies = {
    macro: MACRO_RESEARCH_STRATEGY,
    industry: MACRO_RESEARCH_STRATEGY,
  };
  const preFingerprint = await sha256(stableJson({ runInput, snapshotId: snapshot.snapshotId }));
  const frozen = await freezePublicResearchInput(env, runInput, "pending", preFingerprint, strategies);
  const fingerprint = await sha256(stableJson({ runInput, frozenExtra: frozen.frozenExtra ?? null }));
  const runId = `public-${fingerprint.slice(0, 40)}`;

  const existing = await db
    .prepare("SELECT run_id, state FROM public_research_runs WHERE report_id = ? AND input_fingerprint = ?")
    .bind(runInput.reportId, fingerprint)
    .first<{ run_id: string; state: string }>();
  if (existing) {
    return { reportId, runId: existing.run_id, snapshotId: snapshot.snapshotId, reused: true };
  }

  const spec = { ...frozen, runId, inputFingerprint: fingerprint };
  await db.prepare(
    `INSERT OR IGNORE INTO public_research_runs (
       run_id, report_id, input_fingerprint, state, params_json, max_calls, max_tokens, created_at, updated_at
     )
     SELECT ?, ?, ?, 'queued', ?, ?, ?, ?, ?
     WHERE (SELECT COUNT(*) FROM public_research_runs WHERE state IN ('queued', 'running')) < 2`,
  ).bind(runId, runInput.reportId, fingerprint, JSON.stringify(spec), runInput.maxCalls, runInput.maxTokens, now, now).run();

  const admitted = await db.prepare("SELECT run_id FROM public_research_runs WHERE run_id = ?").bind(runId).first();
  if (!admitted) {
    throw new Error("Two public research runs are already active; skipped queuing new macro run");
  }

  const runner = (withRuns(env) as AnalysisEnv & { PUBLIC_RESEARCH_WORKFLOW?: { create: (opts: { id: string; params: unknown }) => Promise<unknown> } }).PUBLIC_RESEARCH_WORKFLOW;
  if (!runner) throw new Error("Durable research runner unavailable");

  try {
    await runner.create({ id: runId, params: spec });
  } catch (error) {
    if (!/already_exists/.test(String(error))) {
      await db.prepare("UPDATE public_research_runs SET state = 'failed', error = ?, updated_at = ? WHERE run_id = ?")
        .bind(String(error).slice(0, 1000), now, runId).run();
      throw error;
    }
  }

  return { reportId, runId, snapshotId: snapshot.snapshotId };
}

export function evaluateMacroResearchScheduleDecision(input: {
  snapshot: Pick<MacroFrozenLedger, "summary" | "materialityDiff">;
  harness: MacroHarnessConfig;
  latestReportPublishedAt: string | null;
  lastScheduledCompletedAt: string | null;
  nowMs: number;
}): { shouldSchedule: boolean; reason: string | null } {
  const { snapshot, harness, latestReportPublishedAt, lastScheduledCompletedAt, nowMs } = input;
  const parseTs = (iso: string | null): number => {
    if (!iso) return 0;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : 0;
  };

  const cooldownMs = harness.researchCooldownHours * 3_600_000;
  const lastRunTime = Math.max(parseTs(latestReportPublishedAt), parseTs(lastScheduledCompletedAt));
  if (lastRunTime > 0 && nowMs - lastRunTime < cooldownMs) {
    return { shouldSchedule: false, reason: null };
  }

  const triggerPillars = new Set(
    snapshot.summary.anomalies.filter(a => a.severity === "trigger").map(a => a.pillar),
  );
  const isFreshActionableTransition = (t: MacroSignal["transition"]): boolean =>
    t === "new" || t === "escalated" || t === "uninverted";
  const criticalSignalTriggers = (snapshot.summary.signals ?? []).filter(
    s =>
      (s.severity === "critical" && isFreshActionableTransition(s.transition))
      || (s.category === "yield_curve" && (s.severity === "alert" || s.severity === "critical") && isFreshActionableTransition(s.transition))
      || ((s.severity === "alert" || s.severity === "critical") && s.transition === "uninverted"),
  );
  const curveInversionFlipTriggered = Boolean(
    harness.materialityGate.invalidateOnCurveInversionFlip
    && snapshot.materialityDiff.curveInversionFlipped,
  );
  const anomalyTriggered = harness.anomalyTrigger.enabled
    && (triggerPillars.size >= harness.anomalyTrigger.minCorroboratingPillars || criticalSignalTriggers.length > 0);

  const cadenceMs = harness.researchCadenceHours * 3_600_000;
  const latestPublishedMs = parseTs(latestReportPublishedAt);
  const cadenceElapsed = latestPublishedMs === 0 || nowMs - latestPublishedMs >= cadenceMs;
  const shouldRunCadence = cadenceElapsed && (snapshot.materialityDiff.isMaterial || latestPublishedMs === 0);

  if (!anomalyTriggered && !curveInversionFlipTriggered && !shouldRunCadence) {
    return { shouldSchedule: false, reason: null };
  }

  const reason = harness.anomalyTrigger.enabled && criticalSignalTriggers.length > 0
    ? `Critical macro monitor signal triggered: ${criticalSignalTriggers.map(s => s.titleEn).join("; ")}`
    : curveInversionFlipTriggered
      ? `Yield curve inversion state flipped (${snapshot.summary.yieldCurveAnalysis?.headlineEn ?? snapshot.summary.regime})`
      : anomalyTriggered
        ? `Corroborated macro anomaly across ${triggerPillars.size} pillars (${[...triggerPillars].join(", ")})`
        : `Scheduled weekly macro & valuation anchor cadence (${snapshot.summary.regime})`;

  return { shouldSchedule: true, reason };
}

async function maybeScheduleMacroRun(
  env: AnalysisEnv,
  snapshot: MacroFrozenLedger,
  harness: Awaited<ReturnType<typeof readMacroHarnessConfig>>,
  now: Date,
): Promise<string | null> {
  const db = requireDb(env);
  const reportsList = await listPublicResearch(env, { type: "macro" });
  const latestReport = reportsList.reports[0];
  const recentRuns = await listRecentMacroSyncRuns(db, 15);
  const lastScheduled = recentRuns.find(r => r.scheduledReportId && r.status === "completed");

  const decision = evaluateMacroResearchScheduleDecision({
    snapshot,
    harness,
    latestReportPublishedAt: latestReport?.publishedAt ?? null,
    lastScheduledCompletedAt: lastScheduled?.completedAt ?? null,
    nowMs: now.getTime(),
  });
  if (!decision.shouldSchedule || !decision.reason) {
    return null;
  }

  const started = await triggerMacroResearchRun(env, { reason: decision.reason, snapshot });
  return started.reportId;
}

export async function refreshMacroTelemetryAndSchedule(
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
  scheduledReportId?: string | null;
}> {
  const db = requireDb(env);
  await ensureMacroSeriesCatalogSeeded(db, now.toISOString());
  const harness = await readMacroHarnessConfig(db);
  if (!harness.enabled) {
    return { ok: true, skipped: "disabled" };
  }

  const recentRuns = await listRecentMacroSyncRuns(db, 3);
  const lastCompleted = recentRuns.find(r => r.status === "completed" && r.completedAt);
  if (lastCompleted?.completedAt) {
    const elapsedMs = now.getTime() - Date.parse(lastCompleted.completedAt);
    if (elapsedMs < harness.telemetrySyncIntervalMinutes * 60_000) {
      return { ok: true, skipped: "interval_not_elapsed" };
    }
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
    scheduledReportId: outcome.scheduledReportId,
  };
}
