import { requireDb } from "../../core.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { authenticateAdmin } from "./auth.ts";
import {
  macroHarnessConfigSchema,
  macroHarnessPatchSchema,
  macroSeriesToggleRequestSchema,
  macroSyncRequestSchema,
  macroTriggerResearchRequestSchema,
  readMacroAdminSeriesPoints,
  readMacroAdminStatus,
  readMacroHarnessConfig,
  saveMacroHarnessConfig,
  setMacroSeriesEnabled,
  syncMacroTelemetry,
  triggerMacroResearchRun,
  type MacroSeriesPointsRange,
} from "../../agents/market/macro/index.ts";

const VALID_SERIES_RANGES = new Set<MacroSeriesPointsRange>(["1m", "3m", "1y", "3y"]);
import { dispatchMacroSignalEvents } from "../../agents/user/chat/index.ts";

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

async function readJsonBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (!text.trim()) return {};
  return JSON.parse(text);
}

export async function handleMacroAdminRequest(request: Request, env: AnalysisEnv): Promise<Response> {
  if (!await authenticateAdmin(request, env.REPORT_ADMIN_PASSWORD, Date.now())) {
    return json({ error: "请登录管理后台。" }, 401);
  }
  const db = requireDb(env);
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api(?=\/admin\/)/, "");

  try {
    if (request.method === "GET" && path === "/admin/macro/status") {
      return json(await readMacroAdminStatus({ DB: db, SEC_FILINGS: env.SEC_FILINGS }));
    }

    if (request.method === "GET" && path === "/admin/macro/series-points") {
      const rawRange = url.searchParams.get("range");
      if (rawRange && !VALID_SERIES_RANGES.has(rawRange as MacroSeriesPointsRange)) {
        return json({ error: "Invalid range; expected 1m, 3m, 1y, or 3y" }, 400);
      }
      return json(await readMacroAdminSeriesPoints({ DB: db }, (rawRange as MacroSeriesPointsRange | null) ?? "1y"));
    }

    if (request.method === "POST" && path === "/admin/macro/sync") {
      const raw = await readJsonBody(request);
      const parsed = macroSyncRequestSchema.safeParse(raw);
      if (!parsed.success) {
        return json({ error: "Invalid sync payload", issues: parsed.error.issues }, 400);
      }
      const outcome = await syncMacroTelemetry(env, "manual", new Date(), parsed.data);
      const userAgentFanout = await dispatchMacroSignalEvents(env, {
        snapshotId: outcome.snapshot.snapshotId,
        asOf: outcome.snapshot.asOf,
        signals: outcome.notableSignals,
        yieldCurveAnalysis: outcome.yieldCurveAnalysis,
        valuationPack: outcome.snapshot.valuationPack,
      }).catch(() => ({ dispatched: 0, triggered: 0 }));
      return json({
        ok: true,
        runId: outcome.runId,
        snapshotId: outcome.snapshot.snapshotId,
        materialAnchorHash: outcome.snapshot.materialAnchorHash,
        materialityDiff: outcome.snapshot.materialityDiff,
        seriesSynced: outcome.seriesSynced,
        pointsUpserted: outcome.pointsUpserted,
        anomalies: outcome.anomalies,
        signals: outcome.signals,
        notableSignals: outcome.notableSignals,
        yieldCurveAnalysis: outcome.yieldCurveAnalysis,
        userAgentFanout,
        scheduledReportId: outcome.scheduledReportId,
        valuationPack: outcome.snapshot.valuationPack,
      });
    }

    if (request.method === "POST" && path === "/admin/macro/trigger-run") {
      const raw = await readJsonBody(request);
      const parsed = macroTriggerResearchRequestSchema.safeParse(raw);
      if (!parsed.success) {
        return json({ error: "Invalid trigger-run payload", issues: parsed.error.issues }, 400);
      }
      const started = await triggerMacroResearchRun(env, parsed.data);
      return json({ ok: true, ...started });
    }

    if ((request.method === "POST" || request.method === "PATCH" || request.method === "PUT") && path === "/admin/macro/harness-config") {
      const raw = await readJsonBody(request);
      const patch = macroHarnessPatchSchema.safeParse(raw);
      if (!patch.success) {
        const first = patch.error.issues[0];
        const detail = first ? `: ${first.path.join(".") || "config"} (${first.message})` : "";
        return json({ error: `Invalid harness config patch${detail}`, issues: patch.error.issues }, 400);
      }
      const current = await readMacroHarnessConfig(db);
      const merged = macroHarnessConfigSchema.safeParse({
        ...current,
        ...patch.data,
        anomalyTrigger: { ...current.anomalyTrigger, ...(patch.data.anomalyTrigger ?? {}) },
        materialityGate: { ...current.materialityGate, ...(patch.data.materialityGate ?? {}) },
        providers: { ...current.providers, ...(patch.data.providers ?? {}) },
        webResearch: { ...current.webResearch, ...(patch.data.webResearch ?? {}) },
        valuationOverrides: { ...current.valuationOverrides, ...(patch.data.valuationOverrides ?? {}) },
      });
      if (!merged.success) {
        const first = merged.error.issues[0];
        const detail = first ? `: ${first.path.join(".") || "config"} (${first.message})` : "";
        return json({ error: `Invalid harness config${detail}`, issues: merged.error.issues }, 400);
      }
      const saved = await saveMacroHarnessConfig(db, merged.data, "admin");
      return json({ ok: true, config: saved });
    }

    const seriesMatch = /^\/admin\/macro\/series\/([^/]+?)(?:\/toggle)?$/.exec(path);
    if ((request.method === "POST" || request.method === "PATCH") && seriesMatch) {
      const seriesId = decodeURIComponent(seriesMatch[1]!);
      const raw = await readJsonBody(request);
      const parsed = macroSeriesToggleRequestSchema.safeParse(raw);
      if (!parsed.success) {
        return json({ error: "Invalid series toggle payload", issues: parsed.error.issues }, 400);
      }
      const updated = await setMacroSeriesEnabled(db, seriesId, parsed.data.enabled);
      if (!updated) return json({ error: `Series not found: ${seriesId}` }, 404);
      return json({ ok: true, series: updated });
    }

    return json({ error: "Not found" }, 404);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : String(error) }, 500);
  }
}
