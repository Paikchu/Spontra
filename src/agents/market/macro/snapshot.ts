import { sha256 } from "../../../lib/sha256.ts";
import {
  YIELD_CURVE_INVERSION_RECESSION_SHOCK,
  buildMacroSnapshotHighlights,
  buildMacroValuationPack,
  evaluateMacroRegimeAndAnomalies,
} from "./compute.ts";
import type {
  MacroMaterialityDiff,
  MacroSeriesRow,
  MacroSnapshotSummary,
  MacroValuationPack,
} from "./contract.ts";
import { hydrateMacroSignalsFromSnapshot, toMacroSignalSummary } from "./monitors.ts";
import {
  insertMacroSnapshotRecord,
  listMacroSeriesRows,
  readLatestMacroSnapshotRecord,
  readMacroHarnessConfig,
  readRecentPointsMap,
} from "./store.ts";

export type MacroFrozenLedger = {
  snapshotId: string;
  ledgerHash: string;
  materialAnchorHash: string;
  asOf: string;
  summary: MacroSnapshotSummary;
  valuationPack: MacroValuationPack;
  materialityDiff: MacroMaterialityDiff;
  series: MacroSeriesRow[];
  recentPoints: Record<string, Array<{ date: string; value: number }>>;
};

export type MacroBucketLike = {
  get(key: string): Promise<{ text(): Promise<string> } | null>;
  put(key: string, value: string, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
};

export type MacroSnapshotEnv = {
  DB: D1Database;
  SEC_FILINGS: MacroBucketLike;
};

export async function buildAndFreezeMacroLedger(
  env: MacroSnapshotEnv,
  now = new Date().toISOString(),
  opts?: { preloadedPointsMap?: Map<string, Array<{ date: string; value: number }>> },
): Promise<MacroFrozenLedger> {
  const pointsPromise = opts?.preloadedPointsMap
    ? Promise.resolve(
        new Map(
          [...opts.preloadedPointsMap.entries()].map(([id, pts]) => [id, pts.slice(-260)]),
        ),
      )
    : readRecentPointsMap(env.DB, 260);
  const [harness, rows, pointsMap, previous] = await Promise.all([
    readMacroHarnessConfig(env.DB),
    listMacroSeriesRows(env.DB),
    pointsPromise,
    readLatestMacroSnapshotRecord(env.DB),
  ]);

  const todayIso = now.slice(0, 10);
  const asOfDates = rows
    .map(r => r.latestDate)
    .filter((d): d is string => Boolean(d))
    .filter(d => d <= todayIso)
    .sort();
  const asOf = asOfDates[asOfDates.length - 1] ?? todayIso;

  const {
    regime,
    regimeConfidence,
    liquidityRegime,
    liquiditySummary,
    pillarScores,
    yieldCurveAnalysis,
    signals,
    anomalies,
  } = evaluateMacroRegimeAndAnomalies(
    rows,
    pointsMap,
    harness,
    { previousSummary: previous?.summary ?? null, asOf },
  );

  const canonicalSeriesPayload = rows.map(r => ({
    id: r.seriesId,
    d: r.latestDate,
    v: r.latestValue,
    z: r.zScore3y,
  }));
  const ledgerHash = (await sha256(JSON.stringify({ asOf, series: canonicalSeriesPayload }))).slice(0, 24);
  const snapshotId = `macro_snap_${now.replace(/[^0-9]/g, "").slice(0, 14)}_${ledgerHash.slice(0, 8)}`;

  const { pack: valuationPack, materialityDiff } = await buildMacroValuationPack({
    snapshotId,
    asOf,
    ledgerHash,
    regime,
    regimeConfidence,
    rows,
    harness,
    yieldCurveAnalysis,
    signals,
    previousPack: previous?.valuationPack ?? null,
    sourceReportId: previous?.stageReportId ?? null,
    sourceVersion: previous?.stageVersion ?? null,
  });

  const summary: MacroSnapshotSummary = {
    snapshotId,
    ledgerHash,
    materialAnchorHash: valuationPack.materialAnchorHash,
    asOf,
    regime,
    regimeConfidence,
    liquidityRegime,
    liquiditySummary,
    pillarScores,
    yieldCurveAnalysis,
    signals,
    anomalies,
    highlights: buildMacroSnapshotHighlights(rows),
    stageReportId: null,
    stageVersion: null,
    createdAt: now,
  };

  const recentPoints: Record<string, Array<{ date: string; value: number }>> = {};
  for (const [seriesId, pts] of pointsMap.entries()) {
    recentPoints[seriesId] = pts.slice(-180);
  }

  const frozen: MacroFrozenLedger = {
    snapshotId,
    ledgerHash,
    materialAnchorHash: valuationPack.materialAnchorHash,
    asOf,
    summary,
    valuationPack,
    materialityDiff,
    series: rows,
    recentPoints,
  };

  const r2Key = `macro/snapshots/${snapshotId}.json`;
  await env.SEC_FILINGS.put(r2Key, JSON.stringify(frozen), {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });

  await insertMacroSnapshotRecord(env.DB, {
    snapshotId,
    ledgerHash,
    materialAnchorHash: valuationPack.materialAnchorHash,
    asOf,
    regime,
    regimeConfidence,
    valuationPack,
    summary,
    r2Key,
    stageReportId: null,
    stageVersion: null,
    stageR2Key: null,
    createdAt: now,
  });

  return frozen;
}

export async function readFrozenMacroLedger(
  env: MacroSnapshotEnv,
  snapshotId?: string,
): Promise<MacroFrozenLedger | null> {
  let r2Key: string | null = null;
  if (snapshotId) {
    const row = await env.DB.prepare("SELECT r2_key FROM macro_snapshots WHERE snapshot_id = ?").bind(snapshotId).first<{ r2_key: string }>();
    r2Key = row?.r2_key ?? null;
  } else {
    const latest = await readLatestMacroSnapshotRecord(env.DB);
    r2Key = latest?.r2Key ?? null;
  }
  if (!r2Key) return null;
  const obj = await env.SEC_FILINGS.get(r2Key);
  if (!obj) return null;
  return JSON.parse(await obj.text()) as MacroFrozenLedger;
}

/**
 * Hydrates a stored `MacroValuationPack` so legacy pre-upgrade D1 snapshot rows still expose
 * `yieldCurveAnalysis`, `activeSignals`, and the `yield_curve_inversion_recession` stress shock
 * before the next scheduled macro sync runs.
 */
export function hydrateMacroValuationPack(input: {
  pack: MacroValuationPack;
  summary?: MacroSnapshotSummary | null;
  asOf?: string;
}): MacroValuationPack {
  const safeAsOf = input.asOf ?? input.pack.asOf;
  const d = input.pack.discountAnchors;
  const hasCurveTenors = (d.yieldCurve?.length ?? 0) >= 2;
  const needsSlopeBackfill =
    hasCurveTenors
    && (d.curveSlope10y2yBps == null
      || d.curveSlope10y3mBps == null
      || d.curveSlope30y2yBps == null
      || d.curveSlope2y3mBps == null);
  const needsSignalHydration =
    !d.yieldCurveAnalysis
    || input.pack.activeSignals === undefined
    || needsSlopeBackfill;
  const hasInversionShock = input.pack.stressShocks.some(
    s => s.id === YIELD_CURVE_INVERSION_RECESSION_SHOCK.id,
  );

  if (!needsSignalHydration && hasInversionShock && safeAsOf === input.pack.asOf) {
    return input.pack;
  }

  const hydrated = needsSignalHydration
    ? hydrateMacroSignalsFromSnapshot({
        asOf: safeAsOf,
        summary: input.summary ?? null,
        valuationPack: input.pack,
      })
    : null;

  const resolvedYieldCurveAnalysis =
    d.yieldCurveAnalysis
    ?? hydrated?.yieldCurveAnalysis
    ?? null;
  const spreadByPair = new Map(
    (resolvedYieldCurveAnalysis?.spreads ?? []).map(sp => [sp.pair, sp.spreadBps]),
  );
  const resolvedActiveSignals =
    input.pack.activeSignals !== undefined
      ? input.pack.activeSignals
      : (hydrated?.signals ?? [])
          .filter(s => s.active || s.severity !== "normal")
          .map(toMacroSignalSummary);
  const resolvedStressShocks = hasInversionShock
    ? input.pack.stressShocks
    : [...input.pack.stressShocks, YIELD_CURVE_INVERSION_RECESSION_SHOCK];

  return {
    ...input.pack,
    asOf: safeAsOf,
    discountAnchors: {
      ...d,
      curveSlope10y2yBps: d.curveSlope10y2yBps ?? spreadByPair.get("10Y-2Y") ?? null,
      curveSlope10y3mBps: d.curveSlope10y3mBps ?? spreadByPair.get("10Y-3M") ?? null,
      curveSlope30y2yBps: d.curveSlope30y2yBps ?? spreadByPair.get("30Y-2Y") ?? null,
      curveSlope2y3mBps: d.curveSlope2y3mBps ?? spreadByPair.get("2Y-3M") ?? null,
      yieldCurveAnalysis: resolvedYieldCurveAnalysis,
    },
    stressShocks: resolvedStressShocks,
    activeSignals: resolvedActiveSignals,
  };
}

export async function readLatestMacroValuationPack(db: D1Database): Promise<MacroValuationPack | null> {
  const latest = await readLatestMacroSnapshotRecord(db);
  if (!latest) return null;
  const todayIso = new Date().toISOString().slice(0, 10);
  const fallbackAsOf = latest.createdAt.slice(0, 10);
  const safeAsOf = latest.valuationPack.asOf <= todayIso
    ? latest.valuationPack.asOf
    : (fallbackAsOf <= todayIso ? fallbackAsOf : todayIso);
  return hydrateMacroValuationPack({
    pack: latest.valuationPack,
    summary: latest.summary,
    asOf: safeAsOf,
  });
}
