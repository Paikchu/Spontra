import {
  configurePortfolioNews, diagnoseLivePortfolio, portfolioNewsStatus, readPortfolioDashboard, runPortfolioNews,
} from "../../agents/user/portfolio-risk/index.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { authenticateAdmin, isInternalAdminRequest } from "./auth.ts";
import { json } from "./http.ts";

const privateJson = (value: unknown, status = 200) => json(value, status, { "x-content-type-options": "nosniff" });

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
  if (path.startsWith("/admin/portfolio/news") && !isInternalAdminRequest(request)) {
    return privateJson({ error: "请通过后台 Access 登录持仓账户。" }, 403);
  }
  try {
    if (path === "/admin/portfolio/news" && request.method === "GET") {
      return privateJson(await portfolioNewsStatus(env));
    }
    if (path === "/admin/portfolio/news" && request.method === "PUT") {
      const body = await request.json<{ enabled?: unknown }>().catch(() => null);
      if (typeof body?.enabled !== "boolean") return privateJson({ error: "请指定是否开启持仓新闻。" }, 400);
      return privateJson(await configurePortfolioNews(env, body.enabled));
    }
    if (path === "/admin/portfolio/news/run" && request.method === "POST") {
      if (!(await portfolioNewsStatus(env)).enabled) return privateJson({ error: "请先开启持仓新闻。" }, 409);
      await runPortfolioNews(env, { manual: true });
      return privateJson(await portfolioNewsStatus(env));
    }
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
