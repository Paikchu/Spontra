import { diagnoseLivePortfolio, readLivePortfolioDashboard } from "../../agents/user/portfolio-risk/index.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { authenticateAdmin } from "./auth.ts";

const NO_STORE_HEADERS = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
};

function privateJson(value: unknown, status = 200): Response {
  return Response.json(value, { status, headers: NO_STORE_HEADERS });
}

/** Read-only SnapTrade Personal portfolio dashboard + AI diagnosis endpoint for Web Admin. */
export async function handlePortfolioAdminRequest(request: Request, env: AnalysisEnv): Promise<Response> {
  if (!await authenticateAdmin(request, env.REPORT_ADMIN_PASSWORD, Date.now())) {
    return privateJson({ error: "请登录管理后台。" }, 401);
  }
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "");
  try {
    if (path === "/admin/portfolio/dashboard" && request.method === "GET") {
      const diagnosisId = url.searchParams.get("diagnosisId")?.trim() || undefined;
      return privateJson(await readLivePortfolioDashboard(env, { diagnosisId }));
    }
    if (path === "/admin/portfolio/diagnose" && request.method === "POST") {
      return privateJson(await diagnoseLivePortfolio(env));
    }
    return privateJson({ error: "Not found" }, 404);
  } catch (error) {
    return privateJson({ error: error instanceof Error ? error.message : String(error) }, 400);
  }
}
