import { accessConfig, verifyAccess } from "./access.ts";
import { createAdminSession } from "./auth.ts";
import { FEATURES } from "../../foundation/policy/features-contract.ts";
import type { AnalysisEnv } from "../../operations.ts";

const MAX_BODY = 8192;
/** A company's valuation inputs carry management's cited targets with their sources, which run past the usual limit. */
const MAX_VALUATION_INPUTS_BODY = 65536;
const valuationInputs = /^companies\/[A-Z][A-Z0-9.-]{0,11}\/valuation-inputs$/;
const FEATURE = `(?:${FEATURES.join("|")})`;
const companyWrite = new RegExp(`^companies\\/[A-Z][A-Z0-9.-]{0,11}(?:\\/presentation|\\/stage|\\/features\\/${FEATURE})?$`);
const featureWrite = new RegExp(`^features\\/${FEATURE}$`);
const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "cache-control": "private, no-store" } });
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

/** Browser `/api/admin/*` gateway: verifies Cloudflare Access when configured (`ACCESS_TEAM_DOMAIN` + `ACCESS_AUD`), and otherwise dispatches directly in-process with a fresh admin session. */
export async function handleAdminGatewayRequest(
  request: Request,
  env: AnalysisEnv,
  dispatchBackend: (request: Request, env: AnalysisEnv) => Promise<Response>,
  fetcher: typeof fetch = (input, init) => fetch(input, init),
): Promise<Response> {
  const url = new URL(request.url);
  const access = accessConfig(env);
  const verdict = access ? await verifyAccess(request, access, fetcher) : "ok";
  let response: Response;
  if (verdict !== "ok") {
    const { error, status } = accessDenied[verdict];
    response = Response.json({ error }, { status });
  } else if (!["GET", "POST"].includes(request.method)) {
    response = new Response("Method not allowed", { status: 405, headers: { allow: "GET, POST" } });
  } else {
    let path: string[];
    try { path = url.pathname.slice("/api/admin/".length).split("/").map(decodeURIComponent); }
    catch { path = []; }
    response = await dispatchAdminApi(request, path, env, dispatchBackend);
  }
  return applyAdminSecurityHeaders(response, !access ? { "x-admin-auth": "unconfigured" } : undefined);
}

async function dispatchAdminApi(
  request: Request,
  path: string[],
  env: AnalysisEnv,
  dispatchBackend: (request: Request, env: AnalysisEnv) => Promise<Response>,
): Promise<Response> {
  const checkpointRead = request.method === "GET" && path.length === 5 && /^public-research\/runs\/public-[a-f0-9]{40}\/checkpoints\/(?:research-demand|research-financing|synthesis|review|repair|review-repair)$/.test(path.join("/"));
  if (!path.length || !/^(financials|business-map|ai|library|reports|transcripts|public-research|macro|traces|portfolio)$/.test(path[0]!) || (!checkpointRead && path.length > (path[0] === "financials" || path[0] === "ai" || path[0] === "library" || path[0] === "reports" ? 6 : path[0] === "business-map" || path[0] === "reports" ? 5 : 4))) return json({ error: "Not found" }, 404);
  if (path[0] === "portfolio") {
    const route = path.slice(1).join("/");
    const read = request.method === "GET" && route === "dashboard";
    const write = request.method === "POST" && route === "diagnose";
    if (!read && !write) return json({ error: "Not found" }, 404);
  }
  if (path[0] === "traces") {
    const route = path.slice(1).join("/");
    if (request.method !== "GET" || route !== "article") return json({ error: "Not found" }, 404);
  }
  if (path[0] === "transcripts") {
    const route = path.slice(1).join("/");
    const read = request.method === "GET" && (route === "" || /^[A-Za-z0-9._:-]{1,128}$/.test(route));
    const write = request.method === "POST" && (route === "" || route === "sync");
    if (!read && !write) return json({ error: "Not found" }, 404);
  }
  if (path[0] === "macro") {
    const route = path.slice(1).join("/");
    const read = request.method === "GET" && (route === "status" || route === "harness-config");
    const write = (request.method === "POST" || request.method === "PATCH" || request.method === "PUT")
      && (/^(?:sync|harness-config|trigger-run)$/.test(route) || /^series\/[A-Za-z0-9._:-]{1,128}(?:\/toggle)?$/.test(route));
    if (!read && !write) return json({ error: "Not found" }, 404);
  }
  if (path[0] === "public-research") {
    const route = path.slice(1).join("/");
    const read = checkpointRead || (request.method === "GET" && /^(?:runs|reports|runs\/[A-Za-z0-9._:-]{1,128}|reports\/[A-Za-z0-9._:-]{1,128}|companies\/[A-Z][A-Z0-9.-]{0,11}\/context)$/.test(route));
    const write = request.method === "POST" && /^(?:runs|runs\/[A-Za-z0-9._:-]{1,128}\/stop|exposures(?:\/from-tag)?|reports\/[A-Za-z0-9._:-]{1,128}\/(?:review|publish|withdraw|restore|invalidate|revise|operator-complete))$/.test(route);
    if (!read && !write) return json({ error: "Not found" }, 404);
  }
  if (path[0] === "business-map") {
    const route = path.slice(1).join("/");
    const read = request.method === "GET" && (/^companies(?:\/[A-Z][A-Z0-9.-]{0,11}\/(?:charts|flow|usage|valuation-inputs))?$/.test(route) || route === "messages" || route === "issuers" || route === "directory");
    const write = request.method === "POST" && ((route === "publications" && accessConfig(env) !== null) || route === "messages/read" || route === "scheduled-analysis" || companyWrite.test(route) || featureWrite.test(route) || valuationInputs.test(route));
    if (!read && !write) return json({ error: "Not found" }, 404);
  }
  if (path[0] === "ai") {
    const route = path.slice(1).join("/");
    const read = request.method === "GET" && (route === "models" || /^companies(?:\/[A-Z][A-Z0-9.-]{0,11}\/(?:explainer|tree|valuation)(?:\/versions\/[0-9T:.Z-]{10,40})?)?$/.test(route) || /^companies\/[A-Z][A-Z0-9.-]{0,11}\/translations(?:\/artifact)?$/.test(route));
    const write = request.method === "POST" && (/^companies\/[A-Z][A-Z0-9.-]{0,11}\/(?:explainer|tree|valuation)\/runs$/.test(route) || /^companies\/[A-Z][A-Z0-9.-]{0,11}\/translations(?:\/artifact)?$/.test(route) || /^models\/[a-z-]{2,40}$/.test(route) || route === "endpoints" || route === "providers" || route === "providers/activate" || route === "providers/verify" || route === "providers/delete" || route === "providers/refresh");
    if (!read && !write) return json({ error: "Not found" }, 404);
  }
  if (path[0] === "library") {
    const route = path.slice(1).join("/");
    const read = request.method === "GET" && /^(?:|companies\/[A-Z][A-Z0-9.-]{0,11}|materials\/[A-Z][A-Z0-9.-]{0,11}\/\d{10}-\d{2}-\d{6}(?:\/(?:index|markdown|brief|tables(?:\/[^/]+)?))?|links(?:\/[A-Z][A-Z0-9.-]{0,11})?|tags(?:\/[A-Z][A-Z0-9.-]{0,11}|\/sectors\/[a-z_]{2,40})?)$/.test(route);
    const write = request.method === "POST" && /^(?:companies\/[A-Z][A-Z0-9.-]{0,11}\/sync|materials\/[A-Z][A-Z0-9.-]{0,11}\/\d{10}-\d{2}-\d{6}\/(?:prepare|prepare-pilot|brief|reconcile-source|review)|links\/[A-Z][A-Z0-9.-]{0,11}\/[\p{L}\p{N}-]{1,60}|tags\/[A-Z][A-Z0-9.-]{0,11}\/(?:run|pair|tag\/t[a-f0-9]{24}))$/u.test(route);
    if (!read && !write) return json({ error: "Not found" }, 404);
  }
  if (path[0] === "reports") {
    const route = path.slice(1).join("/");
    const read = request.method === "GET" && (route === "" || /^[A-Z][A-Z0-9.-]{0,11}\/\d{10}-\d{2}-\d{6}\/(?:runs(?:\/[A-Za-z0-9_-]{1,160})?|shadow\/[A-Za-z0-9_-]{1,160}(?:\/checkpoint)?)$/.test(route));
    const write = request.method === "POST" && /^[A-Z][A-Z0-9.-]{0,11}\/\d{10}-\d{2}-\d{6}\/(?:regenerate|revise|recheck|backfill-card|runs\/[A-Za-z0-9_-]{1,160}\/resume|shadow|shadow\/[A-Za-z0-9_-]{1,160}\/(?:promote|stop|resume|operator-complete|apply-reviewer-corrections|recover-preparation))$/.test(route);
    if (!read && !write) return json({ error: "Not found" }, 404);
  }
  if (path[0] === "financials") {
    const route = path.slice(1).join("/");
    const read = request.method === "GET" && /^(companies(?:\/[A-Z][A-Z0-9.-]{0,11}(?:\/documents\/[a-f0-9]{64}(?:\/statements)?)?)?|tasks\/[A-Za-z0-9_-]{1,160})$/.test(route);
    const write = request.method === "POST" && /^(companies\/[A-Z][A-Z0-9.-]{0,11}\/actions|tasks\/[A-Za-z0-9_-]{1,160}\/cancel)$/.test(route);
    if (!read && !write) return json({ error: "Not found" }, 404);
  }
  if (request.method !== "GET") {
    // Browsers must prove same-origin; no cross-site write proxy.
    if (request.headers.get("origin") !== new URL(request.url).origin) return json({ error: "请求来源无效" }, 403);
  }
  const revision = path[0] === "public-research" && /^reports\/[A-Za-z0-9._:-]{1,128}\/revise$/.test(path.slice(1).join("/"));
  // A stopped industry's externally completed draft retains the full, audited original source excerpts.
  const operatorCompletion = path[0] === "public-research" && /^reports\/[A-Za-z0-9._:-]{1,128}\/operator-complete$/.test(path.slice(1).join("/"));
  const reconciliation=path[0] === "library" && /^materials\/[A-Z][A-Z0-9.-]{0,11}\/\d{10}-\d{2}-\d{6}\/reconcile-source$/.test(path.slice(1).join("/"));
  const filingOperator=path[0]==="reports"&&/^[A-Z][A-Z0-9.-]{0,11}\/\d{10}-\d{2}-\d{6}\/(?:runs\/[A-Za-z0-9_-]{1,160}\/resume|regenerate|shadow\/[A-Za-z0-9_-]{1,160}\/operator-complete)$/.test(path.slice(1).join("/"));
  const macroHarness = path[0] === "macro" && path[1] === "harness-config";
  const transcriptImport = path[0] === "transcripts" && path.length === 1 && request.method === "POST";
  const maxBody = path.join("/") === "business-map/publications" ? 1024 * 1024 : transcriptImport ? 512 * 1024 : operatorCompletion || filingOperator ? 262144 : revision || reconciliation ? 131072 : path[0] === "public-research" || macroHarness || (path[0] === "business-map" && valuationInputs.test(path.slice(1).join("/"))) ? MAX_VALUATION_INPUTS_BODY : MAX_BODY;
  if (request.url.length > 2048 || Number(request.headers.get("content-length") ?? 0) > maxBody) return json({ error: "请求过大" }, 413);
  if (!env.REPORT_ADMIN_PASSWORD) return json({ error: "管理后台尚未配置。" }, 503);
  try {
    const headers = new Headers({
      accept: "application/json",
      authorization: `Bearer ${await createAdminSession(env.REPORT_ADMIN_PASSWORD)}`,
    });
    const ip = request.headers.get("cf-connecting-ip");
    if (ip) headers.set("cf-connecting-ip", ip);
    const idempotency = request.headers.get("idempotency-key");
    if (idempotency) headers.set("idempotency-key", idempotency);
    const d1Bookmark = request.headers.get("x-d1-bookmark");
    if (d1Bookmark) headers.set("x-d1-bookmark", d1Bookmark);
    let body: string | undefined;
    if (request.method === "POST") {
      body = await request.text();
      if (new TextEncoder().encode(body).length > maxBody) return json({ error: "请求过大" }, 413);
      headers.set("content-type", "application/json");
    }
    const target = new URL(`/admin/${path.map(encodeURIComponent).join("/")}`, "https://spontra-analysis.internal");
    target.search = new URL(request.url).search;
    const result = await dispatchBackend(new Request(target, { method: request.method, headers, body }), env);
    if (![200, 202, 400, 401, 403, 404, 405, 409, 413, 429, 503].includes(result.status)) return json({ error: "财报服务不可用" }, 503);
    const responseHeaders: Record<string, string> = {
      "content-type": result.headers.get("content-type") === "text/plain; charset=utf-8" ? "text/plain; charset=utf-8" : "application/json",
      "cache-control": result.headers.get("cache-control") ?? "private, no-store",
      "x-content-type-options": "nosniff",
    };
    const responseBookmark = result.headers.get("x-d1-bookmark");
    if (responseBookmark) responseHeaders["x-d1-bookmark"] = responseBookmark;
    return new Response(result.body, { status: result.status, headers: responseHeaders });
  } catch { return json({ error: "财报服务不可用" }, 503); }
}
