import type { PublicResearchList, PublicResearchRead } from "../shared/contract.ts";
import { listPublicResearch, readPublicResearch, type PublicResearchEnv } from "../shared/store.ts";
import type {
  MacroAdminSeriesPointsResponse,
  MacroAdminStatusResponse,
  MacroRegime,
  MacroSeriesDetailResponse,
  MacroSeriesPointsRange,
  MacroValuationPack,
} from "./contract.ts";
import { hydrateMacroSignalsFromSnapshot } from "./monitors.ts";
import {
  buildAndFreezeMacroLedger,
  hydrateMacroValuationPack,
  readFrozenMacroLedger,
  readLatestMacroValuationPack,
  type MacroSnapshotEnv,
} from "./snapshot.ts";
import { compileMacroStage } from "./stage/compile.ts";
import type { MacroStageResponse, MacroStageSpec } from "./stage/contract.ts";
import {
  ensureMacroSeriesCatalogSeeded,
  listMacroSeriesRows,
  listRecentMacroSyncRuns,
  readLatestMacroSnapshotRecord,
  readMacroHarnessConfig,
  readMacroSeriesDetail,
  readMacroSeriesPointsBatch,
} from "./store.ts";

export async function listMacroReports(env: PublicResearchEnv, options: { asOf?: string; allVersions?: boolean } = {}): Promise<PublicResearchList> {
  return listPublicResearch(env, { type: "macro", asOf: options.asOf, allVersions: options.allVersions });
}

export async function readMacroReport(
  env: PublicResearchEnv,
  reportId: string,
  options: { version?: string; asOf?: string } = {},
): Promise<PublicResearchRead> {
  const result = await readPublicResearch(env, reportId, options);
  if (result.report && result.report.type !== "macro") {
    return { status: "unavailable", report: null, history: [], reason: "type_mismatch" };
  }
  return result;
}

function normalizeLang(raw?: string | null): "zh" | "en" {
  return raw?.toLowerCase().startsWith("en") ? "en" : "zh";
}

function requireSnapEnv(env: { DB?: D1Database; SEC_FILINGS: MacroSnapshotEnv["SEC_FILINGS"] }): MacroSnapshotEnv {
  if (!env.DB) throw new Error("Macro D1 database binding is missing.");
  return { DB: env.DB, SEC_FILINGS: env.SEC_FILINGS };
}

export async function readCompiledMacroStage(
  env: { DB?: D1Database; SEC_FILINGS: MacroSnapshotEnv["SEC_FILINGS"] },
  rawLang?: string | null,
  target?: { reportId?: string; version?: string },
): Promise<MacroStageResponse> {
  const lang = normalizeLang(rawLang);
  const sEnv = requireSnapEnv(env);
  await ensureMacroSeriesCatalogSeeded(sEnv.DB);

  let ledger = await readFrozenMacroLedger(sEnv);
  if (!ledger) {
    ledger = await buildAndFreezeMacroLedger(sEnv);
  }

  let targetReportId: string | null = null;
  let targetVersion: string | null = null;
  let targetTitle: string | null = null;
  let targetPublishedAt: string | null = null;
  let report: Awaited<ReturnType<typeof readPublicResearch>>["report"] = null;

  if (target?.reportId) {
    const readRes = await readPublicResearch(sEnv, target.reportId, { version: target.version });
    if (readRes.report && readRes.report.type === "macro") {
      report = readRes.report;
      targetReportId = report.reportId;
      targetVersion = report.version;
      targetTitle = report.title;
      targetPublishedAt = report.publishedAt;
    }
  } else {
    const publishedList = await listPublicResearch(sEnv, { type: "macro" });
    const latestPublished = publishedList.reports[0];
    if (latestPublished) {
      const readRes = await readPublicResearch(sEnv, latestPublished.reportId, {
        version: latestPublished.version,
      });
      report = readRes.report;
      targetReportId = latestPublished.reportId;
      targetVersion = latestPublished.version;
      targetTitle = report?.title ?? latestPublished.title;
      targetPublishedAt = report?.publishedAt ?? latestPublished.publishedAt ?? null;
    }
  }

  if (targetReportId && targetVersion) {
    let boundSpec: MacroStageSpec | null = (report?.stageSpec as MacroStageSpec | undefined) ?? null;
    const snapRow = await sEnv.DB.prepare(
      `SELECT snapshot_id, stage_r2_key FROM macro_snapshots
       WHERE stage_report_id = ? AND stage_version = ?
       ORDER BY created_at DESC LIMIT 1`,
    ).bind(targetReportId, targetVersion).first<{ snapshot_id: string; stage_r2_key: string | null }>();

    if (snapRow?.stage_r2_key) {
      const obj = await sEnv.SEC_FILINGS.get(snapRow.stage_r2_key);
      if (obj) {
        try {
          const parsed = JSON.parse(await obj.text()) as { stageSpec?: MacroStageSpec; snapshotId?: string };
          if (parsed.stageSpec) boundSpec = parsed.stageSpec;
          if (target?.reportId && parsed.snapshotId) {
            const matchedLedger = await readFrozenMacroLedger(sEnv, parsed.snapshotId);
            if (matchedLedger) ledger = matchedLedger;
          }
        } catch {
          boundSpec = (report?.stageSpec as MacroStageSpec | undefined) ?? null;
        }
      }
    } else if (target?.reportId && snapRow?.snapshot_id) {
      const matchedLedger = await readFrozenMacroLedger(sEnv, snapRow.snapshot_id);
      if (matchedLedger) ledger = matchedLedger;
    }

    return compileMacroStage({
      lang,
      mode: "compiled_report",
      ledger,
      spec: boundSpec,
      draft: report,
      reportMeta: {
        reportId: targetReportId,
        version: targetVersion,
        publishedAt: targetPublishedAt ?? ledger.summary.createdAt,
        headline: targetTitle ?? ledger.summary.pillarScores.growth.headlineZh,
        summary: report?.summary ?? ledger.summary.pillarScores.growth.headlineZh,
        approvedBy: report?.review.reviewer ?? "independent-review",
        revisionNote: report?.review.notes ?? "",
      },
    });
  }

  return compileMacroStage({
    lang,
    mode: "telemetry_only",
    ledger,
  });
}

export async function readMacroSeriesChartDetail(
  env: { DB?: D1Database },
  seriesId: string,
  range: "1m" | "3m" | "1y" | "3y" = "3m",
): Promise<MacroSeriesDetailResponse | null> {
  if (!env.DB) throw new Error("Macro D1 database binding is missing.");
  await ensureMacroSeriesCatalogSeeded(env.DB);
  return readMacroSeriesDetail(env.DB, seriesId, range);
}

export async function readMacroAdminSeriesPoints(
  env: { DB?: D1Database },
  range: MacroSeriesPointsRange = "1y",
): Promise<MacroAdminSeriesPointsResponse> {
  if (!env.DB) throw new Error("Macro D1 database binding is missing.");
  await ensureMacroSeriesCatalogSeeded(env.DB);
  return readMacroSeriesPointsBatch(env.DB, range);
}

export async function readCurrentMacroValuationPack(
  env: { DB?: D1Database; SEC_FILINGS: MacroSnapshotEnv["SEC_FILINGS"] },
): Promise<MacroValuationPack> {
  const sEnv = requireSnapEnv(env);
  await ensureMacroSeriesCatalogSeeded(sEnv.DB);
  const existing = await readLatestMacroValuationPack(sEnv.DB);
  if (existing) return existing;
  const frozen = await buildAndFreezeMacroLedger(sEnv);
  return frozen.valuationPack;
}

export async function readMacroAdminStatus(env: { DB?: D1Database; SEC_FILINGS: MacroSnapshotEnv["SEC_FILINGS"] }): Promise<MacroAdminStatusResponse> {
  const sEnv = requireSnapEnv(env);
  await ensureMacroSeriesCatalogSeeded(sEnv.DB);
  const [config, latestSnapshotRec, series, recentRuns, published] = await Promise.all([
    readMacroHarnessConfig(sEnv.DB),
    readLatestMacroSnapshotRecord(sEnv.DB),
    listMacroSeriesRows(sEnv.DB),
    listRecentMacroSyncRuns(sEnv.DB, 12),
    listPublicResearch(sEnv, { type: "macro" }),
  ]);

  const firstPublished = published.reports[0];
  const latestReport: MacroAdminStatusResponse["latestReport"] = firstPublished
    ? {
      reportId: firstPublished.reportId,
      currentVersion: firstPublished.version,
      latestVersion: firstPublished.version,
      latestState: firstPublished.freshnessStatus,
      updatedAt: firstPublished.publishedAt,
    }
    : null;

  const todayIso = new Date().toISOString().slice(0, 10);
  const safeSeriesAsOf = series
    .map(s => s.latestDate)
    .filter((d): d is string => Boolean(d))
    .filter(d => d <= todayIso)
    .sort()
    .at(-1) ?? todayIso;
  const hydrated = latestSnapshotRec
    ? hydrateMacroSignalsFromSnapshot({
        asOf: latestSnapshotRec.summary.asOf <= todayIso ? latestSnapshotRec.summary.asOf : safeSeriesAsOf,
        summary: latestSnapshotRec.summary,
        valuationPack: latestSnapshotRec.valuationPack,
        rows: series,
        harness: config,
      })
    : null;
  const latestSnapshot = latestSnapshotRec
    ? {
        ...latestSnapshotRec.summary,
        asOf: latestSnapshotRec.summary.asOf <= todayIso ? latestSnapshotRec.summary.asOf : safeSeriesAsOf,
        yieldCurveAnalysis: hydrated?.yieldCurveAnalysis ?? latestSnapshotRec.summary.yieldCurveAnalysis ?? null,
        signals: hydrated?.signals ?? latestSnapshotRec.summary.signals ?? [],
      }
    : null;
  const valuationPack = latestSnapshotRec
    ? hydrateMacroValuationPack({
        pack: latestSnapshotRec.valuationPack,
        summary: latestSnapshot,
        asOf: latestSnapshotRec.valuationPack.asOf <= todayIso
          ? latestSnapshotRec.valuationPack.asOf
          : safeSeriesAsOf,
      })
    : null;

  return {
    config,
    latestSnapshot,
    valuationPack,
    series,
    recentRuns,
    latestReport,
  };
}

export function macroRegimeOrder(): MacroRegime[] {
  return ["goldilocks", "reflation", "stagflation", "recession_risk", "neutral_transition"];
}
