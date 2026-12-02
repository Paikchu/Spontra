import { CAPITAL_FLOW_PILLAR_META } from "./catalog.ts";
import {
  CAPITAL_FLOW_PILLARS,
  type CapitalFlowAdminStatus,
  type CapitalFlowPillar,
} from "./contract.ts";
import { detectOptionalPaidProviders } from "./providers/optional-paid.ts";
import { readFrozenLedger } from "./snapshot.ts";
import { buildTelemetryOnlyStageResponse, compileCapitalFlowStage } from "./stage/compile.ts";
import type { CompiledCapitalFlowStageResponse } from "./stage/contract.ts";
import { readActiveCapitalFlowHarnessConfig } from "./stage/policy.ts";
import {
  readAllSeriesWithLatest,
  readCapitalFlowSeries,
  readLatestSnapshot,
  readSnapshots,
  readSyncRuns,
  type CapitalFlowDbEnv,
} from "./store.ts";
import type { PublicResearchList, PublicResearchRead, PublicReportVersion } from "../shared/contract.ts";
import { listPublicResearch, readPublicResearch, type PublicResearchEnv } from "../shared/store.ts";

export { readCapitalFlowSeries };

export async function listCapitalFlowReports(
  env: PublicResearchEnv,
  options: { asOf?: string; allVersions?: boolean } = {},
): Promise<PublicResearchList> {
  return listPublicResearch(env, { type: "capital-flow", asOf: options.asOf, allVersions: options.allVersions });
}

export async function readCapitalFlowReport(
  env: PublicResearchEnv,
  reportId: string,
  options: { version?: string; asOf?: string } = {},
): Promise<PublicResearchRead> {
  const result = await readPublicResearch(env, reportId, options);
  if (result.report && result.report.type !== "capital-flow") {
    return { status: "unavailable", report: null, history: [], reason: "type_mismatch" };
  }
  return result;
}

export async function readLatestCapitalFlowReport(
  env: PublicResearchEnv,
  options: { asOf?: string } = {},
): Promise<PublicReportVersion | null> {
  const list = await listCapitalFlowReports(env, options);
  const first = list.reports[0];
  if (!first) return null;
  const read = await readCapitalFlowReport(env, first.reportId, { version: first.version, asOf: options.asOf });
  return read.status === "available" ? read.report : null;
}

export async function readCompiledCapitalFlowStage(
  env: PublicResearchEnv,
  options: { lang?: "zh-CN" | "en"; asOf?: string; reportId?: string; version?: string } = {},
): Promise<CompiledCapitalFlowStageResponse> {
  const lang = options.lang ?? "zh-CN";
  const dbEnv = env as unknown as CapitalFlowDbEnv;
  const harness = await readActiveCapitalFlowHarnessConfig(dbEnv.DB);
  const latestSnap = await readLatestSnapshot(dbEnv.DB);

  let report: PublicReportVersion | null = null;
  if (options.reportId) {
    const read = await readCapitalFlowReport(env, options.reportId, { version: options.version, asOf: options.asOf });
    report = read.status === "available" ? read.report : null;
  } else {
    report = await readLatestCapitalFlowReport(env, { asOf: options.asOf });
  }

  let targetSnap = latestSnap;
  if (report && dbEnv.DB) {
    const matched = await dbEnv.DB.prepare(
      `SELECT snapshot_id, stage_report_id, stage_version, stage_r2_key
       FROM capital_flow_snapshots
       WHERE stage_report_id = ? AND stage_version = ?
       ORDER BY created_at DESC LIMIT 1`,
    ).bind(report.reportId, report.version).first<{
      snapshot_id: string;
      stage_report_id: string | null;
      stage_version: string | null;
      stage_r2_key: string | null;
    }>();
    if (matched) {
      targetSnap = {
        ...(latestSnap ?? {
          snapshotId: matched.snapshot_id,
          asOf: report.asOf,
          versionHash: "",
          regime: "unavailable",
          ledgerR2Key: "",
          stageReportId: matched.stage_report_id,
          stageVersion: matched.stage_version,
          stageR2Key: matched.stage_r2_key,
          harnessConfigVersion: harness.version,
          freshness: report.freshnessStatus,
          summary: {
            observedCount: 0,
            missingCount: 0,
            anomalyTriggersHit: [],
            netLiquidityUsdBn: null,
            sofrIorbBps: null,
            stablecoinMcapUsdBn: null,
          },
          publishedAt: report.publishedAt,
          createdAt: report.generatedAt,
        }),
        snapshotId: matched.snapshot_id,
        stageReportId: matched.stage_report_id,
        stageVersion: matched.stage_version,
        stageR2Key: matched.stage_r2_key,
      };
    }
  }

  const ledger = await readFrozenLedger(dbEnv, targetSnap?.snapshotId);

  // 1. Try compiled R2 stage if matching a valid published capital-flow report
  if (report && targetSnap?.stageReportId === report.reportId && targetSnap?.stageVersion === report.version && targetSnap?.stageR2Key) {
    const obj = await env.SEC_FILINGS.get(targetSnap.stageR2Key);
    if (obj && ledger) {
      try {
        const compiled = JSON.parse(await obj.text()) as {
          stylePreset: CompiledCapitalFlowStageResponse["stylePreset"];
          harnessConfigVersion: number;
          regime: CompiledCapitalFlowStageResponse["regime"];
          signals: CompiledCapitalFlowStageResponse["signals"];
          blocks: CompiledCapitalFlowStageResponse["blocks"];
        };
        const allSeries = Object.values(ledger.series);
        const observedSeriesCount = allSeries.filter((s) => s.latest.status === "observed").length;
        return {
          schemaVersion: "capital-flow-stage.v1",
          status: "available",
          reportId: report.reportId,
          version: report.version,
          snapshotId: targetSnap.snapshotId,
          asOf: report.asOf,
          publishedAt: report.publishedAt,
          freshnessStatus: report.freshnessStatus,
          stylePreset: compiled.stylePreset,
          harnessConfigVersion: compiled.harnessConfigVersion,
          language: lang,
          regime: compiled.regime,
          signals: compiled.signals,
          blocks: compiled.blocks,
          coverage: {
            mode: ledger.missingSeries.length === 0 ? "full" : "partial",
            observedSeriesCount,
            missingSeriesCount: ledger.missingSeries.length,
            missingSeries: ledger.missingSeries.map((m) => ({
              seriesId: m.seriesId,
              label: lang === "zh-CN" ? m.labelZh : m.labelEn,
              pillar: m.pillar,
              provider: m.provider,
              reason: m.reason,
            })),
            pillars: CAPITAL_FLOW_PILLARS.map((pillar) => {
              const group = allSeries.filter((s) => s.pillar === pillar);
              return {
                pillar,
                label: lang === "zh-CN" ? CAPITAL_FLOW_PILLAR_META[pillar].labelZh : CAPITAL_FLOW_PILLAR_META[pillar].labelEn,
                observedCount: group.filter((s) => s.latest.status === "observed").length,
                totalCount: group.length,
              };
            }),
          },
          provenance: {
            ledgerVersionHash: ledger.versionHash,
            sources: report.sources.map((s) => ({
              id: s.id,
              title: s.title,
              uri: s.uri,
              publishedAt: s.publishedAt,
              usage: s.usage,
            })),
          },
        };
      } catch {
        // Fall through to on-the-fly compilation or telemetry fallback
      }
    }
  }

  // 2. Compile on the fly from report.stageSpec + frozen ledger if available
  if (report && report.stageSpec && ledger) {
    const compiled = compileCapitalFlowStage(report.stageSpec, ledger, report, harness.config);
    if (compiled.ok) {
      const allSeries = Object.values(ledger.series);
      const observedSeriesCount = allSeries.filter((s) => s.latest.status === "observed").length;
      return {
        schemaVersion: "capital-flow-stage.v1",
        status: "available",
        reportId: report.reportId,
        version: report.version,
        snapshotId: ledger.snapshotId,
        asOf: report.asOf,
        publishedAt: report.publishedAt,
        freshnessStatus: report.freshnessStatus,
        stylePreset: compiled.compiled.stylePreset,
        harnessConfigVersion: report.harnessConfigVersion ?? harness.version,
        language: lang,
        regime: compiled.compiled.regime,
        signals: compiled.compiled.signals,
        blocks: compiled.compiled.blocks,
        coverage: {
          mode: ledger.missingSeries.length === 0 ? "full" : "partial",
          observedSeriesCount,
          missingSeriesCount: ledger.missingSeries.length,
          missingSeries: ledger.missingSeries.map((m) => ({
            seriesId: m.seriesId,
            label: lang === "zh-CN" ? m.labelZh : m.labelEn,
            pillar: m.pillar,
            provider: m.provider,
            reason: m.reason,
          })),
          pillars: CAPITAL_FLOW_PILLARS.map((pillar) => {
            const group = allSeries.filter((s) => s.pillar === pillar);
            return {
              pillar,
              label: lang === "zh-CN" ? CAPITAL_FLOW_PILLAR_META[pillar].labelZh : CAPITAL_FLOW_PILLAR_META[pillar].labelEn,
              observedCount: group.filter((s) => s.latest.status === "observed").length,
              totalCount: group.length,
            };
          }),
        },
        provenance: {
          ledgerVersionHash: ledger.versionHash,
          sources: report.sources.map((s) => ({
            id: s.id,
            title: s.title,
            uri: s.uri,
            publishedAt: s.publishedAt,
            usage: s.usage,
          })),
        },
      };
    }
  }

  // 3. Telemetry-only deterministic fallback when synced data exists without a published AI report
  if (ledger) {
    return buildTelemetryOnlyStageResponse(ledger, harness.config, harness.version, lang);
  }

  // 4. Empty unavailable response
  const zh = lang === "zh-CN";
  return {
    schemaVersion: "capital-flow-stage.v1",
    status: "unavailable",
    reportId: null,
    version: null,
    snapshotId: null,
    asOf: new Date().toISOString(),
    publishedAt: null,
    freshnessStatus: "unavailable",
    stylePreset: harness.config.stylePreset,
    harnessConfigVersion: harness.version,
    language: lang,
    regime: {
      status: "unavailable",
      label: zh ? "暂无资金面快照" : "No Capital Flow Snapshot",
      headline: zh ? "资金面遥测尚未完成首次同步" : "Capital-flow telemetry has not been synced yet",
      summary: zh ? "请在运维后台触发六维数据源同步。" : "Trigger initial six-pillar telemetry sync in admin.",
      marketImpliedView: "—",
      variantPerception: "—",
      whatChanged: [zh ? "等待首次六维数据采集。" : "Awaiting initial six-pillar sync."],
      keyTension: "—",
    },
    signals: [],
    blocks: [],
    coverage: {
      mode: "telemetry_only",
      observedSeriesCount: 0,
      missingSeriesCount: 0,
      missingSeries: [],
      pillars: CAPITAL_FLOW_PILLARS.map((pillar) => ({
        pillar,
        label: zh ? CAPITAL_FLOW_PILLAR_META[pillar].labelZh : CAPITAL_FLOW_PILLAR_META[pillar].labelEn,
        observedCount: 0,
        totalCount: 0,
      })),
    },
    provenance: {
      ledgerVersionHash: null,
      sources: [],
    },
  };
}

export async function readCapitalFlowAdminStatus(env: CapitalFlowDbEnv): Promise<CapitalFlowAdminStatus> {
  const [series, latestSnapshot, snapshots, syncRuns, harnessConfig, reportsList] = await Promise.all([
    readAllSeriesWithLatest(env),
    readLatestSnapshot(env.DB),
    readSnapshots(env.DB, 15),
    readSyncRuns(env.DB, 15),
    readActiveCapitalFlowHarnessConfig(env.DB),
    env.DB && env.SEC_FILINGS
      ? listCapitalFlowReports(env as unknown as PublicResearchEnv)
      : Promise.resolve({ status: "unavailable" as const, reports: [] }),
  ]);

  const researchRuns = env.DB
    ? (await env.DB.prepare(`
        SELECT run_id, report_id, state, result_version, calls_reserved, max_calls, error, created_at, updated_at
        FROM public_research_runs
        WHERE json_extract(params_json, '$.type') = 'capital-flow'
        ORDER BY created_at DESC
        LIMIT 20
      `).all<{
        run_id: string;
        report_id: string;
        state: string;
        result_version: string | null;
        calls_reserved: number;
        max_calls: number;
        error: string | null;
        created_at: string;
        updated_at: string;
      }>()).results.map((r) => ({
        runId: r.run_id,
        reportId: r.report_id,
        state: r.state,
        resultVersion: r.result_version,
        callsReserved: r.calls_reserved,
        maxCalls: r.max_calls,
        error: r.error,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }))
    : [];

  const pillars = CAPITAL_FLOW_PILLARS.map((pillar: CapitalFlowPillar) => {
    const group = series.filter((s) => s.pillar === pillar);
    const observedCount = group.filter((s) => s.latest?.status === "observed").length;
    return {
      pillar,
      labelZh: CAPITAL_FLOW_PILLAR_META[pillar].labelZh,
      labelEn: CAPITAL_FLOW_PILLAR_META[pillar].labelEn,
      seriesCount: group.length,
      observedCount,
      missingCount: group.length - observedCount,
    };
  });

  return {
    pillars,
    series,
    latestSnapshot,
    snapshots,
    syncRuns,
    researchRuns,
    reports: reportsList.reports,
    harnessConfig,
    envProviders: {
      fredConfigured: Boolean(env.FRED_API_KEY?.trim()),
      cftcTokenConfigured: Boolean(env.CFTC_APP_TOKEN?.trim()),
      ...detectOptionalPaidProviders(env),
    },
  };
}
