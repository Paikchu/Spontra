import { diagnoseLivePortfolio, readPortfolioDashboard } from "../../agents/user/portfolio-risk/index.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { authenticateAdmin } from "./auth.ts";
import { json } from "./http.ts";

const privateJson = (value: unknown, status = 200) => json(value, status, { "x-content-type-options": "nosniff" });

/** Read-only SnapTrade Personal portfolio dashboard + AI diagnosis endpoint for Web Admin. */
export async function handlePortfolioAdminRequest(
  request: Request,
  env: AnalysisEnv,
  ctx?: { waitUntil(promise: Promise<unknown>): void },
): Promise<Response> {
  if (!await authenticateAdmin(request, env.REPORT_ADMIN_PASSWORD, Date.now())) {
    return privateJson({ error: "请登录管理后台。" }, 401);
  }
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "");
  try {
    const forceRefresh = url.searchParams.get("refresh") === "1" || url.searchParams.get("refresh") === "true";
    if (path === "/admin/portfolio/dashboard" && request.method === "GET") {
      const diagnosisId = url.searchParams.get("diagnosisId")?.trim() || undefined;
      const { dashboard } = await readPortfolioDashboard(env, {
        diagnosisId,
        forceRefresh,
        waitUntil: ctx ? (promise) => ctx.waitUntil(promise) : undefined,
      });
      return privateJson(dashboard);
    }
    if (path === "/admin/portfolio/diagnose" && request.method === "POST") {
      return privateJson(await diagnoseLivePortfolio(env, { forceRefresh }));
    }
    return privateJson({ error: "Not found" }, 404);
  } catch (error) {
    return privateJson({ error: error instanceof Error ? error.message : String(error) }, 400);
  }
}
