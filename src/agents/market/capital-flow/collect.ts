import { withRuns } from "../../../ai/durable-runs/binding.ts";
import { sha256 } from "../../../lib/sha256.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { effectiveProviderFor, modelFor, reasoningFor } from "../../../ai/config.ts";
import { freezePublicResearchInput, type PublicResearchRunInput } from "../shared/engine.ts";
import { listPublicResearch, readPublicResearch } from "../shared/store.ts";
import { getCatalogSeries } from "./catalog.ts";
import { computePointMetrics, synthesizeDerivedSeries } from "./compute.ts";
import type { CapitalFlowPillar, CapitalFlowSyncResult } from "./contract.ts";
import { CAPITAL_FLOW_RESEARCH_STRATEGY } from "./policy.ts";
import { fetchCftcSeries } from "./providers/cftc.ts";
import { fetchDefiLlamaSeries } from "./providers/defillama.ts";
import { fetchFredSeries } from "./providers/fred.ts";
import { fetchInternalSecSeries } from "./providers/internal-sec.ts";
import { fetchMarketProxySeries } from "./providers/market-proxy.ts";
import { fetchNyFedSeries } from "./providers/nyfed.ts";
import { fetchOfrSeries } from "./providers/ofr.ts";
import { fetchOptionalPaidSeries } from "./providers/optional-paid.ts";
import { fetchTreasurySeries } from "./providers/treasury.ts";
import type { ObservedPointInput, ProviderSyncError, ProviderSyncResult, RawArchiveWriter, SeriesBatchOutput } from "./providers/types.ts";
import { capitalFlowTriggerRunSchema } from "./schema.ts";
import { buildAndFreezeLedger } from "./snapshot.ts";
import { readActiveCapitalFlowHarnessConfig } from "./stage/policy.ts";
import {
  ensureCapitalFlowCatalogSeeded,
  readEnabledSeriesIds,
  readLatestSnapshot,
  upsertSeriesBatch,
} from "./store.ts";

const stableJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b)))
      : x,
  );

function makeRawWriter(env: AnalysisEnv, syncId: string, now: Date): RawArchiveWriter {
  const datePart = now.toISOString().slice(0, 10);
  return async (pathSuffix, body, contentType = "application/json") => {
    const contentHash = await sha256(body);
    const key = `capital-flow/raw/${datePart}/${syncId}/${pathSuffix}`;
    if (env.SEC_FILINGS) {
      await env.SEC_FILINGS.put(key, body, { httpMetadata: { contentType } });
    }
    return { key, contentHash };
  };
}

async function loadExistingPointsForSeries(db: D1Database, seriesIds: string[]): Promise<Map<string, ObservedPointInput[]>> {
  const map = new Map<string, ObservedPointInput[]>();
  const cutoff = new Date(Date.now() - 420 * 86_400_000).toISOString().slice(0, 10);
  for (const id of seriesIds) {
    const rows = await db
      .prepare("SELECT obs_date, value FROM capital_flow_points WHERE series_id = ? AND status = 'observed' AND value IS NOT NULL AND obs_date >= ? ORDER BY obs_date ASC")
      .bind(id, cutoff)
      .all<{ obs_date: string; value: number }>();
    if (rows.results.length) {
      map.set(id, rows.results.map((r) => ({ obsDate: r.obs_date, value: r.value })));
    }
  }
  return map;
}

export async function syncCapitalFlowTelemetry(
  env: AnalysisEnv,
  options: { trigger?: "manual" | "cron" | "internal_event"; pillars?: CapitalFlowPillar[] } = {},
  fetcher: typeof fetch = fetch,
  now = new Date(),
): Promise<CapitalFlowSyncResult> {
  if (!env.DB) throw new Error("D1 database unavailable for capital-flow sync");
  const db = env.DB;
  const startedAt = now.toISOString();
  const syncId = `cf-sync-${startedAt.replace(/[:.]/g, "-")}-${crypto.randomUUID().slice(0, 6)}`;
  const triggerKind = options.trigger ?? "manual";

  await ensureCapitalFlowCatalogSeeded(db);
  const enabledSeries = await readEnabledSeriesIds(db, options.pillars);

  await db.prepare(`
    INSERT INTO capital_flow_sync_runs (sync_id, trigger_kind, status, started_at)
    VALUES (?, ?, 'running', ?)
  `).bind(syncId, triggerKind, startedAt).run();

  const writeRaw = makeRawWriter(env, syncId, now);
  const allErrors: ProviderSyncError[] = [];
  const rawSeriesById = new Map<string, SeriesBatchOutput>();

  const providerCalls: Array<Promise<ProviderSyncResult>> = [
    fetchNyFedSeries(enabledSeries, writeRaw, fetcher),
    fetchTreasurySeries(enabledSeries, writeRaw, fetcher),
    fetchOfrSeries(enabledSeries, writeRaw, fetcher),
    fetchFredSeries(enabledSeries, env.FRED_API_KEY, writeRaw, fetcher),
    fetchCftcSeries(enabledSeries, env.CFTC_APP_TOKEN, writeRaw, fetcher),
    fetchDefiLlamaSeries(enabledSeries, writeRaw, fetcher),
    fetchMarketProxySeries(enabledSeries, writeRaw, fetcher, now),
    fetchInternalSecSeries(db, enabledSeries, writeRaw, now),
    fetchOptionalPaidSeries(enabledSeries, env),
  ];

  const settled = await Promise.allSettled(providerCalls);
  for (const res of settled) {
    if (res.status === "rejected") {
      allErrors.push({ provider: "sync", message: res.reason instanceof Error ? res.reason.message : String(res.reason) });
      continue;
    }
    allErrors.push(...res.value.errors);
    for (const batch of res.value.series) {
      const existing = rawSeriesById.get(batch.seriesId);
      // Prefer FRED IORB over NY Fed EFFR target-range proxy when FRED returned real points.
      if (!existing || (batch.provider === "fred" && batch.points.length > 0) || (existing.points.length === 0 && batch.points.length > 0)) {
        rawSeriesById.set(batch.seriesId, batch);
      }
    }
  }

  // Gather points for derived synthesis (using freshly fetched points or existing D1 history if partial)
  const pointsMap = new Map<string, ObservedPointInput[]>();
  const dependencyIds = ["fred_walcl", "us_tga_balance", "nyfed_on_rrp", "nyfed_sofr", "nyfed_iorb"];
  const missingDeps = dependencyIds.filter((id) => !(rawSeriesById.get(id)?.points.length));
  const fallbackDeps = missingDeps.length ? await loadExistingPointsForSeries(db, missingDeps) : new Map<string, ObservedPointInput[]>();

  for (const [id, batch] of rawSeriesById.entries()) {
    if (batch.points.length) pointsMap.set(id, batch.points);
  }
  for (const [id, pts] of fallbackDeps.entries()) {
    if (!pointsMap.has(id)) pointsMap.set(id, pts);
  }

  const derivedMap = synthesizeDerivedSeries(pointsMap, enabledSeries);
  for (const [derivedId, pts] of derivedMap.entries()) {
    rawSeriesById.set(derivedId, {
      seriesId: derivedId,
      provider: "derived",
      points: pts,
      rawKey: null,
      contentHash: null,
    });
  }

  // Persist every batch into D1 with computed 1W/4W/13W deltas, 3Y percentile, 1Y Z-score.
  let seriesObserved = 0;
  let seriesMissing = 0;
  const fetchedAt = new Date().toISOString();

  for (const batch of rawSeriesById.values()) {
    const def = getCatalogSeries(batch.seriesId);
    const lagDays = def?.lagDays ?? 0;
    if (batch.points.length > 0) {
      const computed = computePointMetrics(batch.points);
      await upsertSeriesBatch(db, batch.seriesId, computed, {
        fetchedAt,
        lagDays,
        rawKey: batch.rawKey,
        contentHash: batch.contentHash,
        lastError: batch.error ?? null,
      });
      seriesObserved++;
    } else {
      await upsertSeriesBatch(db, batch.seriesId, [], {
        fetchedAt,
        lagDays,
        rawKey: null,
        contentHash: null,
        lastError: batch.error ?? "No observation returned",
      });
      seriesMissing++;
    }
  }

  const harness = await readActiveCapitalFlowHarnessConfig(db);
  const snapshotId = `cf-snap-${fetchedAt.replace(/[:.]/g, "-")}`;
  const snapshotRes = await buildAndFreezeLedger(env, {
    snapshotId,
    asOf: fetchedAt,
    config: harness.config,
    harnessConfigVersion: harness.version,
    now,
  });

  const seriesAttempted = rawSeriesById.size;
  const status: CapitalFlowSyncResult["status"] =
    seriesObserved > 0 ? (allErrors.length > 0 || seriesMissing > 0 ? "partial" : "completed") : "failed";

  await db.prepare(`
    UPDATE capital_flow_sync_runs
    SET status = ?,
        series_attempted = ?,
        series_observed = ?,
        series_missing = ?,
        errors_json = ?,
        snapshot_id = ?,
        finished_at = ?
    WHERE sync_id = ?
  `).bind(
    status,
    seriesAttempted,
    seriesObserved,
    seriesMissing,
    JSON.stringify(allErrors.slice(0, 40)),
    snapshotId,
    fetchedAt,
    syncId,
  ).run();

  return {
    syncId,
    status,
    snapshotId,
    versionHash: snapshotRes.summary.versionHash,
    seriesAttempted,
    seriesObserved,
    seriesMissing,
    errors: allErrors,
    anomalyTriggered: snapshotRes.ledger.anomalyTriggersHit,
  };
}

/** Zero-network sync for internal SEC corporate flows triggered by pipeline events. */
export async function syncInternalCorporateCapitalFlows(env: AnalysisEnv, now = new Date()): Promise<{ syncId: string; seriesObserved: number }> {
  if (!env.DB) return { syncId: "no-db", seriesObserved: 0 };
  const db = env.DB;
  const syncId = `cf-sec-${now.toISOString().replace(/[:.]/g, "-")}`;
  await ensureCapitalFlowCatalogSeeded(db);
  const enabledSeries = await readEnabledSeriesIds(db, ["corporate_cross_border"]);
  const writeRaw = makeRawWriter(env, syncId, now);
  const res = await fetchInternalSecSeries(db, enabledSeries, writeRaw, now);
  const fetchedAt = new Date().toISOString();
  let seriesObserved = 0;

  for (const batch of res.series) {
    if (!batch.points.length) continue;
    const def = getCatalogSeries(batch.seriesId);
    const existing = await loadExistingPointsForSeries(db, [batch.seriesId]);
    const mergedMap = new Map((existing.get(batch.seriesId) ?? []).map((p) => [p.obsDate, p]));
    for (const p of batch.points) mergedMap.set(p.obsDate, p);
    const computed = computePointMetrics([...mergedMap.values()]);
    await upsertSeriesBatch(db, batch.seriesId, computed, {
      fetchedAt,
      lagDays: def?.lagDays ?? 1,
      rawKey: batch.rawKey,
      contentHash: batch.contentHash,
      lastError: null,
    });
    seriesObserved++;
  }

  return { syncId, seriesObserved };
}

type WorkflowRunnerBinding = {
  create(options: { id: string; params: unknown }): Promise<unknown>;
};

export async function triggerCapitalFlowResearchRun(
  env: AnalysisEnv,
  rawInput: unknown = {},
): Promise<{ runId: string; reportId: string; state: string; version: string | null; reused?: boolean; snapshotId: string | null }> {
  if (!env.DB) throw new Error("Database unavailable");
  const db = env.DB;
  const input = capitalFlowTriggerRunSchema.parse(rawInput);

  let latestSnap = await readLatestSnapshot(db);
  if (!latestSnap) {
    await syncCapitalFlowTelemetry(env, { trigger: "manual" });
    latestSnap = await readLatestSnapshot(db);
  }

  const harness = await readActiveCapitalFlowHarnessConfig(db);
  const asOf = input.asOf ?? new Date().toISOString();
  const question =
    input.question ??
    `Produce an institutional 6-pillar capital-flow & liquidity research stage as of ${asOf}. Combine Track 1 frozen ledger data (liquidity plumbing, OFR FICC/Form PF, CFTC TFF, sector rotation, commodities, DefiLlama stablecoins, internal SEC corporate flows) with Track 2 live web intelligence (GS/MS Prime Book leverage, BofA FMS/Flow Show, CTA/Vol-Control positioning, FINRA margin, NAAIM, SPX dealer gamma GEX, spot crypto ETF flows, TIC/ICI flows). Render a declarative stageSpec compliant with harness config v${harness.version}.`;

  let macroDependencies: PublicResearchRunInput["dependencies"] = [];
  try {
    const publishedMacros = await listPublicResearch(env, { type: "macro" });
    const latestMacro = publishedMacros.reports[0];
    if (latestMacro?.reportId && latestMacro?.version) {
      const readMacro = await readPublicResearch(env, latestMacro.reportId, { version: latestMacro.version });
      const claimIds = (readMacro.report?.claims ?? []).slice(0, 6).map(c => c.id);
      if (claimIds.length) {
        macroDependencies = claimIds.map(claimId => ({
          reportId: latestMacro.reportId,
          version: latestMacro.version,
          claimId,
        }));
      }
    }
  } catch {
    macroDependencies = [];
  }

  const runInput: PublicResearchRunInput = {
    reportId: input.reportId,
    type: "capital-flow",
    scope: {
      regions: ["Global", "US"],
      currency: "USD",
      industryId: null,
      flowScope: "global-cross-asset",
      description: "Six-pillar global capital flows, USD liquidity plumbing, hedge fund leverage, and cross-asset positioning.",
    },
    asOf,
    language: input.language,
    question,
    model: input.model || modelFor(env, "capital-flow"),
    effort: input.effort || reasoningFor(env, "capital-flow"),
    providerId: input.providerId || (!input.model ? effectiveProviderFor(env, "capital-flow") : undefined),
    maxCalls: 96,
    maxTokens: 2_000_000,
    sourceUrls: [],
    allowedDomains: harness.config.webResearch.allowedDomains,
    filings: [],
    dependencies: macroDependencies,
  };

  const runner = (withRuns(env) as AnalysisEnv & { PUBLIC_RESEARCH_WORKFLOW?: WorkflowRunnerBinding }).PUBLIC_RESEARCH_WORKFLOW;
  if (!runner) throw new Error("Durable research runner unavailable");

  const strategies = {
    macro: CAPITAL_FLOW_RESEARCH_STRATEGY,
    industry: CAPITAL_FLOW_RESEARCH_STRATEGY,
    "capital-flow": CAPITAL_FLOW_RESEARCH_STRATEGY,
  };
  const preFingerprint = await sha256(stableJson({ runInput, snapshotId: latestSnap?.snapshotId ?? null, harnessVersion: harness.version }));
  const frozen = await freezePublicResearchInput(env, runInput, "pending", preFingerprint, strategies);
  const fingerprint = await sha256(stableJson({ runInput, frozenExtra: frozen.frozenExtra ?? null }));
  const runId = `public-${fingerprint.slice(0, 40)}`;

  const existing = await db
    .prepare("SELECT run_id, state, result_version FROM public_research_runs WHERE report_id = ? AND input_fingerprint = ?")
    .bind(runInput.reportId, fingerprint)
    .first<{ run_id: string; state: string; result_version: string | null }>();
  if (existing) {
    return {
      runId: existing.run_id,
      reportId: runInput.reportId,
      state: existing.state,
      version: existing.result_version,
      reused: true,
      snapshotId: latestSnap?.snapshotId ?? null,
    };
  }

  const spec = { ...frozen, runId, inputFingerprint: fingerprint };
  const at = new Date().toISOString();
  await db.prepare(`
    INSERT OR IGNORE INTO public_research_runs (
      run_id, report_id, input_fingerprint, state, params_json, max_calls, max_tokens, created_at, updated_at
    )
    SELECT ?, ?, ?, 'queued', ?, ?, ?, ?, ?
    WHERE (SELECT COUNT(*) FROM public_research_runs WHERE state IN ('queued', 'running')) < 2
  `).bind(runId, runInput.reportId, fingerprint, JSON.stringify(spec), runInput.maxCalls, runInput.maxTokens, at, at).run();

  const admitted = await db.prepare("SELECT run_id FROM public_research_runs WHERE run_id = ?").bind(runId).first();
  if (!admitted) {
    throw new Error("Two public research runs are already active; skipped queuing new capital-flow run");
  }

  try {
    await runner.create({ id: runId, params: spec });
  } catch (error) {
    if (!/already_exists/.test(String(error))) {
      await db.prepare("UPDATE public_research_runs SET state = 'failed', error = ?, updated_at = ? WHERE run_id = ?")
        .bind(String(error).slice(0, 1000), at, runId).run();
      throw error;
    }
  }

  return {
    runId,
    reportId: runInput.reportId,
    state: "queued",
    version: null,
    snapshotId: latestSnap?.snapshotId ?? null,
  };
}

function isScheduleWindow(cadence: "daily" | "twice_weekly" | "weekly", now: Date): boolean {
  const day = now.getUTCDay(); // 0 Sun .. 6 Sat
  const minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  const postUsClose = minutes >= 21 * 60 + 30; // >= 21:30 UTC
  if (!postUsClose) return false;
  if (cadence === "daily") return day >= 1 && day <= 5;
  if (cadence === "twice_weekly") return day === 2 || day === 5; // Tue & Fri
  return day === 5; // Fri
}

export async function maybeScheduleCapitalFlowRun(
  env: AnalysisEnv,
  now = new Date(),
): Promise<{ triggered: boolean; reason: string; runId?: string }> {
  if (!env.DB) return { triggered: false, reason: "no_db" };
  const db = env.DB;
  const runner = (withRuns(env) as AnalysisEnv & { PUBLIC_RESEARCH_WORKFLOW?: WorkflowRunnerBinding }).PUBLIC_RESEARCH_WORKFLOW;
  if (!runner) return { triggered: false, reason: "no_workflow_runner" };

  const harness = await readActiveCapitalFlowHarnessConfig(db);
  if (!harness.config.publishing.autoPublishEnabled) {
    return { triggered: false, reason: "auto_publish_disabled" };
  }

  const active = await db.prepare("SELECT COUNT(*) AS cnt FROM public_research_runs WHERE state IN ('queued', 'running')").first<{ cnt: number }>();
  if ((active?.cnt ?? 0) >= 2) {
    return { triggered: false, reason: "concurrency_limit" };
  }

  const lastRun = await db.prepare(`
    SELECT r.created_at
    FROM public_research_runs r
    WHERE json_extract(r.params_json, '$.type') = 'capital-flow'
    ORDER BY r.created_at DESC
    LIMIT 1
  `).first<{ created_at: string }>();

  const cooldownMs = harness.config.publishing.cooldownHours * 3_600_000;
  if (lastRun && now.getTime() - Date.parse(lastRun.created_at) < cooldownMs) {
    return { triggered: false, reason: "cooldown_active" };
  }

  const latestSnap = await readLatestSnapshot(db);
  const anomalyHit = (latestSnap?.summary.anomalyTriggersHit.length ?? 0) > 0;
  const scheduledWindow = isScheduleWindow(harness.config.publishing.scheduleCadence, now);
  if (!anomalyHit && !scheduledWindow) {
    return { triggered: false, reason: "outside_schedule_and_no_anomaly" };
  }

  try {
    const res = await triggerCapitalFlowResearchRun(env, { asOf: now.toISOString() });
    return {
      triggered: true,
      reason: anomalyHit ? `anomaly:${latestSnap!.summary.anomalyTriggersHit.join(",")}` : `schedule:${harness.config.publishing.scheduleCadence}`,
      runId: res.runId,
    };
  } catch (err) {
    return { triggered: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

/** Self-throttled telemetry sync + conditional research scheduling for the Worker's hourly cron. */
export async function refreshCapitalFlowTelemetryAndSchedule(
  env: AnalysisEnv,
  now = new Date(),
): Promise<{ synced: boolean; syncStatus?: string; scheduled: { triggered: boolean; reason: string; runId?: string } }> {
  if (!env.DB) return { synced: false, scheduled: { triggered: false, reason: "no_db" } };
  const lastSync = await env.DB
    .prepare("SELECT started_at FROM capital_flow_sync_runs ORDER BY started_at DESC LIMIT 1")
    .first<{ started_at: string }>();

  const fourHoursMs = 4 * 3_600_000;
  let synced = false;
  let syncStatus: string | undefined;

  if (!lastSync || now.getTime() - Date.parse(lastSync.started_at) >= fourHoursMs) {
    const res = await syncCapitalFlowTelemetry(env, { trigger: "cron" }, fetch, now);
    synced = true;
    syncStatus = res.status;
  }

  const scheduled = await maybeScheduleCapitalFlowRun(env, now);
  return { synced, syncStatus, scheduled };
}
