import { sha256 } from "../../../lib/sha256.ts";
import {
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
): Promise<MacroFrozenLedger> {
  const [harness, rows, pointsMap, previous] = await Promise.all([
    readMacroHarnessConfig(env.DB),
    listMacroSeriesRows(env.DB),
    readRecentPointsMap(env.DB, 260),
    readLatestMacroSnapshotRecord(env.DB),
  ]);

  const { regime, regimeConfidence, liquidityRegime, liquiditySummary, pillarScores, anomalies } = evaluateMacroRegimeAndAnomalies(
    rows,
    pointsMap,
    harness,
  );

  const todayIso = now.slice(0, 10);
  const asOfDates = rows
    .map(r => r.latestDate)
    .filter((d): d is string => Boolean(d))
    .filter(d => d <= todayIso)
    .sort();
  const asOf = asOfDates[asOfDates.length - 1] ?? todayIso;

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

export async function readLatestMacroValuationPack(db: D1Database): Promise<MacroValuationPack | null> {
  const latest = await readLatestMacroSnapshotRecord(db);
  if (!latest) return null;
  const todayIso = new Date().toISOString().slice(0, 10);
  if (latest.valuationPack.asOf <= todayIso) return latest.valuationPack;
  const fallbackAsOf = latest.createdAt.slice(0, 10);
  return {
    ...latest.valuationPack,
    asOf: fallbackAsOf <= todayIso ? fallbackAsOf : todayIso,
  };
}
