import {
  capitalFlowHarnessConfigSchema,
  capitalFlowSeriesToggleSchema,
  capitalFlowSyncRequestSchema,
  capitalFlowTriggerRunSchema,
  readActiveCapitalFlowHarnessConfig,
  readCapitalFlowAdminStatus,
  saveCapitalFlowHarnessConfig,
  syncCapitalFlowTelemetry,
  toggleCapitalFlowSeries,
  triggerCapitalFlowResearchRun,
} from "../../agents/market/capital-flow/index.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { authenticateAdmin } from "./auth.ts";
import { json } from "./http.ts";

async function readOptionalJson(request: Request): Promise<unknown> {
  const text = await request.text();
  if (!text.trim()) return {};
  return JSON.parse(text);
}

/** Admin API for the six-pillar capital-flow telemetry ledger, harness config, and research runs. */
export async function handleCapitalFlowAdminRequest(request: Request, env: AnalysisEnv): Promise<Response> {
  if (!await authenticateAdmin(request, env.REPORT_ADMIN_PASSWORD, Date.now())) {
    return json({ error: "请登录管理后台。" }, 401);
  }
  if (!env.DB) return json({ error: "Capital flow database unavailable" }, 503);
  const path = new URL(request.url).pathname.replace(/\/$/, "");
  try {
    if (path === "/admin/capital-flow/status" && request.method === "GET") {
      return json(await readCapitalFlowAdminStatus(env));
    }
    if (path === "/admin/capital-flow/sync" && request.method === "POST") {
      const input = capitalFlowSyncRequestSchema.parse(await readOptionalJson(request));
      return json(await syncCapitalFlowTelemetry(env, input));
    }
    if (path === "/admin/capital-flow/harness-config") {
      if (request.method === "GET") {
        return json(await readActiveCapitalFlowHarnessConfig(env));
      }
      if (request.method === "POST") {
        const raw = await request.json() as unknown;
        const wrapped = typeof raw === "object" && raw !== null && "config" in raw
          ? (raw as { config: unknown; updatedBy?: unknown })
          : { config: raw, updatedBy: undefined };
        const config = capitalFlowHarnessConfigSchema.parse(wrapped.config);
        const updatedBy = typeof wrapped.updatedBy === "string" && wrapped.updatedBy.trim()
          ? wrapped.updatedBy.trim().slice(0, 120)
          : "admin";
        return json(await saveCapitalFlowHarnessConfig(env, config, updatedBy));
      }
      return json({ error: "Method not allowed" }, 405);
    }
    if (path === "/admin/capital-flow/trigger-run" && request.method === "POST") {
      const input = capitalFlowTriggerRunSchema.parse(await readOptionalJson(request));
      const result = await triggerCapitalFlowResearchRun(env, input);
      return json(result, 202);
    }
    const seriesToggle = /^\/admin\/capital-flow\/series\/([^/]+)\/toggle$/.exec(path);
    if (seriesToggle && request.method === "POST") {
      const seriesId = decodeURIComponent(seriesToggle[1]!);
      if (!/^[A-Za-z0-9._:-]{1,128}$/.test(seriesId)) return json({ error: "Invalid series ID" }, 400);
      const { enabled } = capitalFlowSeriesToggleSchema.parse(await request.json());
      return json(await toggleCapitalFlowSeries(env, seriesId, enabled));
    }
    return json({ error: "Not found" }, 404);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : String(error) }, 400);
  }
}
