import { accessConfig, verifyAccessClaims } from "../../foundation/auth/cloudflare-access.ts";
import { isResearchSkillId } from "../../agents/research/contract.ts";
import { markInternalAdminRequest } from "./auth.ts";
import { json } from "./http.ts";
import { FEATURES } from "../../foundation/policy/features-contract.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { PROFILE_HOST } from "../../lib/site.ts";

const MAX_BODY = 8192;
const MAX_RESEARCH_BODY = 262_144;
const FEATURE = `(?:${FEATURES.join("|")})`;
const companyWrite = new RegExp(`^companies\\/[A-Z][A-Z0-9.-]{0,11}(?:\\/presentation|\\/features\\/${FEATURE})?$`);
const featureWrite = new RegExp(`^features\\/${FEATURE}$`);
const accessDenied = { unauthorized: { error: "需要登录", status: 401 }, unavailable: { error: "登录服务不可用", status: 503 } } as const;

function applyAdminSecurityHeaders(response: Response, extra?: Record<string, string>): Response {
  const secured = new Response(response.body, response);
  secured.headers.set("cache-control", "private, no-store");
  secured.headers.set("x-robots-tag", "noindex, nofollow");
  secured.headers.set("x-content-type-options", "nosniff");
  secured.headers.set("x-frame-options", "DENY");
  secured.headers.set("referrer-policy", "strict-origin-when-cross-origin");
  if (extra) for (const [k, v] of Object.entries(extra)) secured.headers.set(k, v);
  return secured;
}

export async function serveAdminSpa(request: Request, env: Pick<AnalysisEnv, "ASSETS">): Promise<Response> {
  if (!["GET", "HEAD"].includes(request.method)) {
    return applyAdminSecurityHeaders(new Response("Method not allowed", { status: 405 }));
  }
  if (!env.ASSETS) {
    return applyAdminSecurityHeaders(json({ error: "管理后台静态资源不可用" }, 503));
  }
  const response = await env.ASSETS.fetch(new Request(new URL("/admin", request.url), request));
  return applyAdminSecurityHeaders(response);
}

export function isAccountNewsPath(path: string) {
  return path === "/api/admin/portfolio/news" || path === "/api/admin/portfolio/news/run";
}

export async function handleAdminGatewayRequest(
  request: Request,
  env: AnalysisEnv,
  dispatchBackend: (request: Request, env: AnalysisEnv) => Promise<Response>,
  fetcher: typeof fetch = (input, init) => fetch(input, init),
): Promise<Response> {
  const url = new URL(request.url);
  if (url.hostname === PROFILE_HOST) {
    // A profile assertion grants no other Admin access. The portfolio owner check still applies.
    if (!isAccountNewsPath(url.pathname)) return applyAdminSecurityHeaders(json({ error: "Not found" }, 404));
    if (!env.PROFILE_ACCESS_AUD?.trim() || !env.ACCESS_TEAM_DOMAIN?.trim()) {
      return applyAdminSecurityHeaders(json({ error: "账户登录服务未配置。" }, 503));
    }
    env = { ...env, ACCESS_AUD: env.PROFILE_ACCESS_AUD };
  }
  const access = accessConfig(env);
  const verified = access ? await verifyAccessClaims(request, access, fetcher) : null;
  const verdict = verified?.status ?? "ok";
  let response: Response;
  if (verdict !== "ok") {
    const { error, status } = accessDenied[verdict];
    response = Response.json({ error }, { status });
  } else if (!["GET", "POST", "PUT", "PATCH"].includes(request.method)) {
    response = new Response("Method not allowed", { status: 405, headers: { allow: "GET, POST, PUT, PATCH" } });
  } else {
    let path: string[];
    try { path = url.pathname.slice("/api/admin/".length).split("/").map(decodeURIComponent); }
    catch { path = []; }
    const email = verified?.status === "ok" ? verified.claims.email : null;
    response = await dispatchAdminApi(request, path, env, dispatchBackend, typeof email === "string" ? email : "");
  }
  return applyAdminSecurityHeaders(response, !access ? { "x-admin-auth": "unconfigured" } : undefined);
}

async function dispatchAdminApi(
  request: Request,
  path: string[],
  env: AnalysisEnv,
  dispatchBackend: (request: Request, env: AnalysisEnv) => Promise<Response>,
  accessEmail: string,
): Promise<Response> {
  if (!path.length || !/^(research|financials|business-map|ai|macro|portfolio)$/.test(path[0]!) || path.length > (path[0] === "financials" || path[0] === "ai" ? 6 : path[0] === "business-map" ? 5 : 4)) {
    return json({ error: "Not found" }, 404);
  }
  const owner = env.PORTFOLIO_OWNER_EMAIL?.trim().toLowerCase();
  const portfolioOwner = Boolean(owner) && accessEmail.trim().toLowerCase() === owner;
  if (path[0] === "research") {
    const route = path.slice(1).join("/");
    const read = request.method === "GET" && /^(?:skills|runs|runs\/[A-Za-z0-9._:-]{1,128}|publications|publications\/[A-Za-z0-9._:-]{1,128})$/.test(route);
    const put = request.method === "PUT" && path.length === 3 && path[1] === "skills" && isResearchSkillId(path[2]);
    const patch = request.method === "PATCH" && /^runs\/[A-Za-z0-9._:-]{1,128}\/plan$/.test(route);
    const post = request.method === "POST" && (route === "runs" || /^runs\/[A-Za-z0-9._:-]{1,128}\/(?:start|cancel|retry|steer)$/.test(route));
    if (!read && !put && !patch && !post) return json({ error: "Not found" }, 404);
  }
  if (path[0] === "portfolio") {
    const route = path.slice(1).join("/");
    const read = request.method === "GET" && (route === "dashboard" || route === "news");
    const write = (request.method === "POST" && (route === "diagnose" || route === "news/run"))
      || (request.method === "PUT" && route === "news");
    if (!read && !write) return json({ error: "Not found" }, 404);
    if (route === "news" || route === "news/run") {
      if (!accessConfig(env)) return json({ error: "请使用持仓账户登录查看新闻。" }, 503);
      if (!owner) return json({ error: "请先配置持仓所有者邮箱。" }, 503);
      if (!portfolioOwner) return json({ error: "仅持仓所有者可管理持仓新闻。" }, 403);
    }
  }
  if (path[0] === "macro") {
    const route = path.slice(1).join("/");
    const read = request.method === "GET" && (route === "status" || route === "series-points");
    const write = request.method === "POST"
      && (/^(?:sync|harness-config)$/.test(route) || /^series\/[A-Za-z0-9._:-]{1,128}(?:\/toggle)?$/.test(route));
    if (!read && !write) return json({ error: "Not found" }, 404);
  }
  if (path[0] === "business-map") {
    const route = path.slice(1).join("/");
    const read = request.method === "GET" && (/^companies(?:\/[A-Z][A-Z0-9.-]{0,11}\/(?:charts|usage))?$/.test(route) || route === "messages" || route === "issuers" || route === "directory" || route === "scheduled-analysis/preview");
    const write = request.method === "POST" && (route === "messages/read" || route === "scheduled-analysis" || companyWrite.test(route) || featureWrite.test(route));
    if (!read && !write) return json({ error: "Not found" }, 404);
  }
  if (path[0] === "ai") {
    const route = path.slice(1).join("/");
    const read = request.method === "GET" && route === "models";
    const write = request.method === "POST" && (/^models\/[a-z-]{2,40}$/.test(route) || route === "providers" || route === "providers/activate" || route === "providers/verify" || route === "providers/delete" || route === "providers/refresh");
    if (!read && !write) return json({ error: "Not found" }, 404);
  }
  if (path[0] === "financials") {
    const route = path.slice(1).join("/");
    const read = request.method === "GET" && /^companies(?:\/[A-Z][A-Z0-9.-]{0,11}(?:\/documents\/[a-f0-9]{64}\/statements)?)?$/.test(route);
    const write = request.method === "POST" && /^(companies\/[A-Z][A-Z0-9.-]{0,11}\/actions|tasks\/[A-Za-z0-9_-]{1,160}\/cancel)$/.test(route);
    if (!read && !write) return json({ error: "Not found" }, 404);
  }
  if (request.method !== "GET") {
    if (request.headers.get("origin") !== new URL(request.url).origin) return json({ error: "请求来源无效" }, 403);
  }
  const macroHarness = path[0] === "macro" && path[1] === "harness-config";
  const maxBody = path[0] === "research" || macroHarness ? MAX_RESEARCH_BODY : MAX_BODY;
  if (request.url.length > 2048 || Number(request.headers.get("content-length") ?? 0) > maxBody) return json({ error: "请求过大" }, 413);
  if (!env.REPORT_ADMIN_PASSWORD) return json({ error: "管理后台尚未配置。" }, 503);
  try {
    const headers = new Headers({
      accept: "application/json",
    });
    const ip = request.headers.get("cf-connecting-ip");
    if (ip) headers.set("cf-connecting-ip", ip);
    const idempotency = request.headers.get("idempotency-key");
    if (idempotency) headers.set("idempotency-key", idempotency);
    const d1Bookmark = request.headers.get("x-d1-bookmark");
    if (d1Bookmark) headers.set("x-d1-bookmark", d1Bookmark);
    let body: string | undefined;
    if (request.method !== "GET") {
      body = await request.text();
      if (new TextEncoder().encode(body).length > maxBody) return json({ error: "请求过大" }, 413);
      headers.set("content-type", "application/json");
    }
    const target = new URL(`/admin/${path.map(encodeURIComponent).join("/")}`, "https://spontra-analysis.internal");
    target.search = new URL(request.url).search;
    const internalRequest = markInternalAdminRequest(new Request(target, { method: request.method, headers, body }), portfolioOwner);
    const result = await dispatchBackend(internalRequest, env);
    if (![200, 202, 400, 401, 403, 404, 405, 409, 413, 429, 503].includes(result.status)) return json({ error: "研究服务不可用" }, 503);
    const responseHeaders: Record<string, string> = {
      "content-type": result.headers.get("content-type") === "text/plain; charset=utf-8" ? "text/plain; charset=utf-8" : "application/json",
      "x-content-type-options": "nosniff",
    };
    const responseBookmark = result.headers.get("x-d1-bookmark");
    if (responseBookmark) responseHeaders["x-d1-bookmark"] = responseBookmark;
    return new Response(result.body, { status: result.status, headers: responseHeaders });
  } catch { return json({ error: "研究服务不可用" }, 503); }
}
