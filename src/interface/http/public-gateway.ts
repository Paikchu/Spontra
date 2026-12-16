import type { PublicResearchType } from "../../agents/market/shared/index.ts";
import { canonicalTicker } from "../../foundation/financials/runtime/policy.ts";
import { LAYERS, type Layer } from "../../foundation/policy/features-contract.ts";
import { DISPLAY_CONFIG_TOKEN, REVISION, type MapResource, type MapRevisions } from "../../foundation/publishing/revisions-contract.ts";
import { isLocale, type Locale } from "../../lib/locale.ts";
import { sha256 as sha256Hex } from "../../lib/sha256.ts";
import { getRawBusinessMap, getRawBusinessMapVersions, getPublicCapitalStructure, getPublicCompanyFlowAndBusiness } from "../services/company/business.ts";
import { getPublicEvents, getPublicFilingDetail, getPublicFilingDigests } from "../services/company/earnings.ts";
import { getCompanyRevisions } from "../services/company/revisions.ts";
import { getMarketDaily, getPublicValuation } from "../services/company/valuation.ts";
import { getPublicHomeDigest, homeLocale, unavailableHome } from "../services/home.ts";
import { MACRO_SERIES_RANGES, getPublicMacroSeries, getPublicMacroStage, type MacroSeriesRange } from "../services/market/macro.ts";
import { getMarketResearch, listMarketResearch, verifyPublicResearchList, verifyPublicResearchRead } from "../services/market/research.ts";
import { getArtifactPreview } from "../services/preview.ts";
import type { SiteContext, SiteEnv } from "../types.ts";
import { dataResponse, errorResponse, matchesEtag } from "./http.ts";

const RESEARCH_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const HOME_EDGE_SECONDS = 30;

const security = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://images.financialmodelingprep.com; connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: {
      ...security,
      ...(status === 429 ? { "retry-after": "60" } : {}),
      "cache-control": status === 200 ? "public, max-age=14400" : "no-store",
    },
  });
}

export function isPublicSitePath(pathname: string): boolean {
  return pathname.startsWith("/api/business/v1/")
    || pathname === "/spontra-ios" || pathname.startsWith("/spontra-ios/")
    || pathname === "/article-preview" || pathname === "/article-preview/";
}

function revalidated(request: Request, response: Response): Response {
  const etag = response.headers.get("etag");
  if (etag && matchesEtag(request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers: { ...security, etag, "cache-control": "no-cache" } });
  }
  const out = new Response(response.body, response);
  out.headers.set("cache-control", "no-cache");
  return out;
}

function companyRevalidated(request: Request, response: Response): Response {
  const etag = response.headers.get("etag");
  const isImmutable = (response.headers.get("cache-control") ?? "").includes("immutable");
  const clientCacheControl = isImmutable ? "private, max-age=3600, immutable" : "private, no-cache";
  if (etag && matchesEtag(request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers: { ...security, etag, "cache-control": clientCacheControl } });
  }
  const out = new Response(response.body, response);
  out.headers.set("cache-control", clientCacheControl);
  return out;
}

function companyResourceOf(subpath?: string): MapResource | null {
  if (!subpath || subpath === "/business-map" || subpath.startsWith("/business-map/")) return "company";
  if (subpath === "/valuation" || subpath === "/valuation/versions" || subpath.startsWith("/valuation/versions/")) return "valuation";
  if (subpath === "/capital" || subpath === "/events" || subpath === "/filings") {
    return subpath.slice(1) as MapResource;
  }
  return null;
}

function decodeLayersConfig(config: string | null | undefined): Record<Layer, boolean> | undefined {
  if (!config) return undefined;
  const bits = config.split("-")[0] ?? "";
  if (bits.length !== LAYERS.length) return undefined;
  return Object.fromEntries(LAYERS.map((layer, index) => [layer, bits[index] === "1"])) as Record<Layer, boolean>;
}

const REVISION_CACHE_TTL_MS = 5_000;
const REVISION_CACHE_MAX = 200;
const revisionStateCache = new Map<string, { value: { revisions: MapRevisions; config: string | null }; expiresAt: number }>();

function requestBypassesCache(request: Request): boolean {
  if (request.headers.has("x-d1-bookmark")) return true;
  const cc = request.headers.get("cache-control") ?? "";
  return cc.includes("no-cache") || cc.includes("no-store");
}

async function readCachedRevisionState(
  request: Request,
  db: D1Database,
  ticker: string,
): Promise<{ revisions: MapRevisions; config: string | null } | null> {
  const bypass = requestBypassesCache(request);
  const now = Date.now();
  if (!bypass) {
    const cached = revisionStateCache.get(ticker);
    if (cached && cached.expiresAt > now) return cached.value;
  }
  try {
    const revResult = await getCompanyRevisions(db, ticker);
    const value = { revisions: revResult.revisions, config: revResult.config ?? null };
    if (revisionStateCache.size >= REVISION_CACHE_MAX) {
      const oldestKey = revisionStateCache.keys().next().value;
      if (oldestKey) revisionStateCache.delete(oldestKey);
    }
    revisionStateCache.set(ticker, { value, expiresAt: now + REVISION_CACHE_TTL_MS });
    return value;
  } catch {
    return null;
  }
}

function companyCacheKey(url: URL, liveConfig: string, liveRev?: string): Request {
  const key = new URL(url.href);
  if (/\/filings(?:\/|$)|\/events$/.test(url.pathname)) key.searchParams.set("filing-view", "accession-v1");
  key.searchParams.set("cfg", liveConfig);
  if (liveRev && !key.searchParams.has("rev")) key.searchParams.set("rev", liveRev);
  key.searchParams.sort();
  return new Request(key.href, { method: "GET" });
}

async function finalizeCompanyResponse(
  request: Request,
  response: Response,
  cacheKey: Request | null,
  cache: Cache | undefined,
  ctx: SiteContext | undefined,
  privateRead: boolean,
): Promise<Response> {
  const cc = response.headers.get("cache-control") ?? "";
  if (!response.ok || cc.includes("no-store")) {
    const out = new Response(response.body, response);
    out.headers.set("cache-control", "private, no-store");
    return out;
  }
  if (privateRead) {
    const out = new Response(response.body, response);
    out.headers.set("cache-control", "private, max-age=30");
    return out;
  }
  const text = await response.text();
  const headers = new Headers(response.headers);
  if (!headers.get("etag")) headers.set("etag", `W/"${(await sha256Hex(text)).slice(0, 32)}"`);
  headers.set("cache-control", cc.includes("immutable") ? "public, max-age=86400, immutable" : "public, max-age=14400");
  const edge = new Response(text, { status: response.status, headers });
  if (cache && cacheKey && ctx) ctx.waitUntil(cache.put(cacheKey, edge.clone()));
  return companyRevalidated(request, edge);
}

async function serveAsset(assetRequest: Request, env: SiteEnv, extraHeaders: Record<string, string>): Promise<Response> {
  if (!env.ASSETS) return new Response("Assets unavailable", { status: 503, headers: { ...security, "cache-control": "no-store" } });
  const response = await env.ASSETS.fetch(assetRequest);
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(extraHeaders)) headers.set(name, value);
  return new Response(response.body, { status: response.status, headers });
}

export async function handlePublicGatewayRequest(
  request: Request,
  env: SiteEnv,
  ctx?: SiteContext,
  cache?: Cache,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname.startsWith("/api/")) {
    // 1. Signed artifact preview (for visual review & admin preview).
    const preview = url.pathname.match(/^\/api\/business\/v1\/artifact-preview\/([A-Za-z0-9_.-]{20,1000})$/);
    if (preview) {
      if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
      try {
        if (!env.DB) return json({ error: "Preview unavailable" }, 503);
        const draft = await getArtifactPreview(env, preview[1]!);
        const out = draft ? json(draft) : json({ error: "Not found" }, 404);
        out.headers.set("cache-control", "no-store");
        return out;
      } catch {
        return json({ error: "Preview unavailable" }, 503);
      }
    }

    // 2. Public research (macro & industry) — read-only.
    const research = url.pathname.match(/^\/api\/business\/v1\/research(?:\/([^/]+))?\/?$/);
    if (research) {
      try {
        if (research[1]) {
          research[1] = decodeURIComponent(research[1]);
          if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(research[1])) return json({ error: "Not found" }, 404);
        }
      } catch {
        return json({ error: "Not found" }, 404);
      }
      if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
      if (url.href.length > 2048 || [...url.searchParams.keys()].some(k => !["type", "version", "history"].includes(k))) return json({ error: "Not found" }, 404);
      try {
        if (!env.PUBLIC_READ_LIMIT || !(await env.PUBLIC_READ_LIMIT.limit({ key: request.headers.get("cf-connecting-ip") ?? "anonymous" })).success) {
          return json({ error: "Too many requests" }, 429);
        }
        if (!env.DB) {
          const out = json({ error: "Research unavailable" }, 503);
          out.headers.set("cache-control", "private, no-store");
          return out;
        }
        const typeParam = url.searchParams.get("type");
        const historyParam = url.searchParams.get("history");
        const version = url.searchParams.get("version") ?? undefined;
        if ((typeParam !== null && typeParam !== "macro" && typeParam !== "industry") ||
          (historyParam !== null && historyParam !== "all") ||
          (version !== undefined && !RESEARCH_ID_RE.test(version)) ||
          (research[1] ? typeParam !== null || historyParam !== null : version !== undefined)) {
          const out = json({ error: "Research unavailable" }, 404);
          out.headers.set("cache-control", "private, no-store");
          return out;
        }
        const body = research[1]
          ? await getMarketResearch(env, research[1], { version })
          : await listMarketResearch(env, { type: (typeParam as PublicResearchType | null) ?? undefined, allVersions: historyParam === "all" });
        const parsed = research[1] ? verifyPublicResearchRead(body) : verifyPublicResearchList(body);
        const out = parsed.success ? json(parsed.data) : json({ error: "Research response could not be verified" }, 503);
        out.headers.set("cache-control", "private, no-store");
        return out;
      } catch {
        return json({ error: "Research unavailable" }, 503);
      }
    }

    // 2b. Macro stage & series detail — read-only.
    if (url.pathname === "/api/business/v1/macro/stage" || url.pathname === "/api/business/v1/macro/stage/") {
      if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
      if (url.href.length > 2048 || [...url.searchParams.keys()].some(k => !["lang", "reportId", "version"].includes(k))) return json({ error: "Not found" }, 404);
      const lang = url.searchParams.get("lang");
      if (lang != null && !isLocale(lang)) return json({ error: "Not found" }, 404);
      const reportId = url.searchParams.get("reportId");
      const version = url.searchParams.get("version");
      if ((version !== null && !reportId) || [reportId, version].some(v => v !== null && !RESEARCH_ID_RE.test(v))) return json({ error: "Not found" }, 404);
      const locale: Locale | null = isLocale(lang) && lang !== "en" ? lang : null;
      try {
        if (!env.PUBLIC_READ_LIMIT || !(await env.PUBLIC_READ_LIMIT.limit({ key: request.headers.get("cf-connecting-ip") ?? "anonymous" })).success) {
          return json({ error: "Too many requests" }, 429);
        }
        if (!env.DB) {
          const out = json({ error: "Macro stage unavailable" }, 503);
          out.headers.set("cache-control", "private, no-store");
          return out;
        }
        const body = await getPublicMacroStage(env, locale, reportId ? { reportId, version: version ?? undefined } : undefined);
        const out = json(body);
        out.headers.set("cache-control", "private, no-store");
        return out;
      } catch {
        const out = json({ error: "Macro stage unavailable" }, 503);
        out.headers.set("cache-control", "private, no-store");
        return out;
      }
    }

    const macroSeries = url.pathname.match(/^\/api\/business\/v1\/macro\/series\/([^/]+)\/?$/);
    if (macroSeries) {
      let seriesId: string;
      try {
        seriesId = decodeURIComponent(macroSeries[1]!);
      } catch {
        return json({ error: "Not found" }, 404);
      }
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(seriesId)) return json({ error: "Not found" }, 404);
      if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
      if (url.href.length > 2048 || [...url.searchParams.keys()].some(k => k !== "range")) return json({ error: "Not found" }, 404);
      const rangeParam = url.searchParams.get("range") ?? "3m";
      if (!MACRO_SERIES_RANGES.includes(rangeParam as MacroSeriesRange)) return json({ error: "Not found" }, 404);
      const range = rangeParam as MacroSeriesRange;
      try {
        if (!env.PUBLIC_READ_LIMIT || !(await env.PUBLIC_READ_LIMIT.limit({ key: request.headers.get("cf-connecting-ip") ?? "anonymous" })).success) {
          return json({ error: "Too many requests" }, 429);
        }
        if (!env.DB) {
          const out = json({ error: "Macro series unavailable" }, 503);
          out.headers.set("cache-control", "private, no-store");
          return out;
        }
        const body = await getPublicMacroSeries(env, seriesId, range);
        if (!body) {
          const out = json({ error: "Series not found" }, 404);
          out.headers.set("cache-control", "private, no-store");
          return out;
        }
        const out = json(body);
        out.headers.set("cache-control", "public, max-age=1800");
        return out;
      } catch {
        const out = json({ error: "Macro series unavailable" }, 503);
        out.headers.set("cache-control", "private, no-store");
        return out;
      }
    }

    // 3. Public home digest.
    if (url.pathname === "/api/business/v1/home") {
      if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
      const locale = homeLocale(url.searchParams);
      if (locale === "reject") return json({ error: "Not found" }, 404);
      try {
        if (!env.PUBLIC_READ_LIMIT || !(await env.PUBLIC_READ_LIMIT.limit({ key: request.headers.get("cf-connecting-ip") ?? "anonymous" })).success) {
          return json({ error: "Too many requests" }, 429);
        }
      } catch {
        return json({ error: "Read service unavailable" }, 503);
      }
      const key = new Request(url.href, { method: "GET" });
      const cached = await cache?.match(key);
      if (cached) return revalidated(request, cached);
      let digest = null;
      try {
        if (env.DB) digest = await getPublicHomeDigest(env.DB);
      } catch {
        digest = null;
      }
      if (!digest) {
        const failed = json(unavailableHome(), 503);
        failed.headers.set("cache-control", "no-store");
        return failed;
      }
      const response = json(digest);
      response.headers.set("cache-control", `public, max-age=${HOME_EDGE_SECONDS}`);
      response.headers.set("etag", `W/"${(await sha256Hex(JSON.stringify(digest))).slice(0, 32)}"`);
      if (cache && ctx) ctx.waitUntil(cache.put(key, response.clone()));
      return revalidated(request, response);
    }

    // 4. Business map versions, directory & documents (company.business agent).
    const businessMapVersions = /^\/api\/business\/v1\/companies\/([A-Z][A-Z0-9.-]{0,11})\/business-map\/versions\/?$/.exec(url.pathname);
    if (businessMapVersions) {
      if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
      if ([...url.searchParams.keys()].some(k => !["lang", "schema", "rev", "cfg"].includes(k))) return json({ error: "Not found" }, 404);
      try {
        if (!env.PUBLIC_READ_LIMIT || !(await env.PUBLIC_READ_LIMIT.limit({ key: request.headers.get("cf-connecting-ip") ?? "anonymous" })).success) {
          return json({ error: "Too many requests" }, 429);
        }
        const ticker = canonicalTicker(businessMapVersions[1]!);
        if (!env.DB) return errorResponse("STORAGE_UNAVAILABLE", "The analysis store is not available on this deployment.");
        const bypass = requestBypassesCache(request);
        const liveState = cache ? await readCachedRevisionState(request, env.DB, ticker) : null;
        const liveConfig = liveState?.config ?? null;
        const liveRev = url.searchParams.get("rev") ?? liveState?.revisions.company;
        const key = cache && !bypass && liveConfig && !liveConfig.startsWith("0") && liveRev
          ? companyCacheKey(url, liveConfig, liveRev)
          : null;
        const cached = key ? await cache?.match(key) : undefined;
        if (cached) return companyRevalidated(request, cached);
        const payload = await getRawBusinessMapVersions(env.DB, ticker, decodeLayersConfig(liveConfig));
        if (!payload) return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
        const rawResponse = await dataResponse(request, payload, "cacheable");
        if (rawResponse.status === 304) return rawResponse;
        return finalizeCompanyResponse(request, rawResponse, key, cache, ctx, false);
      } catch {
        return json({ error: "Read service unavailable" }, 503);
      }
    }

    const businessMap = /^\/api\/business\/v1\/companies\/([A-Z][A-Z0-9.-]{0,11})(\/business-map(?:\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,128}))?)$/.exec(url.pathname);
    if (businessMap) {
      if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
      const isDirectory = !businessMap[3] && !businessMap[4];
      const allowedParams = isDirectory ? ["lang", "schema", "rev", "cfg", "version"] : ["lang", "schema", "rev", "cfg"];
      if ([...url.searchParams.keys()].some(k => !allowedParams.includes(k))) return json({ error: "Not found" }, 404);
      const versionParam = isDirectory ? url.searchParams.get("version") : null;
      if (versionParam !== null && !/^[A-Za-z0-9_-]{1,128}$/.test(versionParam)) return json({ error: "Not found" }, 404);
      try {
        if (!env.PUBLIC_READ_LIMIT || !(await env.PUBLIC_READ_LIMIT.limit({ key: request.headers.get("cf-connecting-ip") ?? "anonymous" })).success) {
          return json({ error: "Too many requests" }, 429);
        }
        const ticker = canonicalTicker(businessMap[1]!);
        if (!env.DB) return errorResponse("STORAGE_UNAVAILABLE", "The analysis store is not available on this deployment.");
        const isPinned = Boolean((businessMap[3] && businessMap[4]) || versionParam);
        const bypass = requestBypassesCache(request);
        const liveState = cache ? await readCachedRevisionState(request, env.DB, ticker) : null;
        const liveConfig = liveState?.config ?? null;
        const liveRev = isPinned ? "pinned" : (url.searchParams.get("rev") ?? liveState?.revisions.company);
        const key = cache && !bypass && liveConfig && !liveConfig.startsWith("0") && liveRev
          ? companyCacheKey(url, liveConfig, liveRev)
          : null;
        const cached = key ? await cache?.match(key) : undefined;
        if (cached) return companyRevalidated(request, cached);
        const target = businessMap[3] && businessMap[4]
          ? { version: businessMap[3], id: businessMap[4] }
          : versionParam
            ? { version: versionParam }
            : undefined;
        const payload = await getRawBusinessMap(env.DB, ticker, target, decodeLayersConfig(liveConfig));
        if (!payload) return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
        const rawResponse = await dataResponse(request, payload, isPinned ? "immutable" : "cacheable");
        if (rawResponse.status === 304) return rawResponse;
        return finalizeCompanyResponse(request, rawResponse, key, cache, ctx, false);
      } catch {
        return json({ error: "Read service unavailable" }, 503);
      }
    }

    // 5. Company agent endpoints (`/companies/:ticker/...`).
    const match = url.pathname.match(/^\/api\/business\/v1\/companies\/([A-Z][A-Z0-9.-]{0,11})(\/revision|\/capital|\/events|\/filings|\/filings\/(?:\d{10}-\d{2}-\d{6}|(?:earnings|event):[A-Za-z0-9][A-Za-z0-9._-]{0,119})|\/market-daily|\/valuation|\/valuation\/versions|\/valuation\/versions\/[0-9a-f]{8,64})?$/);
    const detail = match?.[2]?.startsWith("/filings/") ? match[2].slice("/filings/".length) : null;
    const allowed = match?.[2] === "/revision" || match?.[2] === "/market-daily"
      ? new Set<string>()
      : detail
        ? new Set(["artifactVersion", "artifactHash", "lang", "rev", "cfg", "schema", "includeImpact"])
        : match?.[2] === "/valuation/versions"
          ? new Set<string>(["before", "limit"])
          : new Set<string>(["lang", "rev", "cfg"]);
    allowed.add("schema");
    if (!match || [...url.searchParams.keys()].some(k => !allowed.has(k))) return json({ error: "Not found" }, 404);
    const rev = url.searchParams.get("rev");
    if (rev != null && !REVISION.test(rev)) return json({ error: "Not found" }, 404);
    const cfg = url.searchParams.get("cfg");
    if (cfg != null && !DISPLAY_CONFIG_TOKEN.test(cfg)) return json({ error: "Not found" }, 404);
    const lang = url.searchParams.get("lang");
    if (lang != null && !isLocale(lang)) return json({ error: "Not found" }, 404);
    const schema = url.searchParams.get("schema");
    if (schema != null && schema !== "artifact-i18n-v3-merged" && schema !== "artifact-i18n-v4-filing") {
      return json({ error: "Not found" }, 404);
    }
    const locale: Locale | null = isLocale(lang) && lang !== "en" ? lang : null;
    const ticker = canonicalTicker(match[1]!);
    if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
    try {
      if (!env.PUBLIC_READ_LIMIT || !(await env.PUBLIC_READ_LIMIT.limit({ key: request.headers.get("cf-connecting-ip") ?? "anonymous" })).success) {
        return json({ error: "Too many requests" }, 429);
      }
    } catch {
      return json({ error: "Read service unavailable" }, 503);
    }

    if (match[2] === "/revision") {
      let state: { revisions: MapRevisions; config: string | null } | null = null;
      if (env.DB) {
        try {
          const revResult = await getCompanyRevisions(env.DB, ticker);
          state = { revisions: revResult.revisions, config: revResult.config ?? null };
        } catch {
          state = null;
        }
      }
      const response = json({
        schemaVersion: "revisions.v1",
        ticker,
        revisions: state?.revisions ?? {},
        ...(state?.config ? { config: state.config } : {}),
      }, state ? 200 : 503);
      response.headers.set("cache-control", "private, no-store");
      return response;
    }

    if (match[2] === "/market-daily") {
      const cacheKey = new Request(`${url.origin}/api/business/v1/companies/${ticker}/market-daily`, { method: "GET" });
      const hit = await cache?.match(cacheKey);
      if (hit) return hit;
      try {
        const body = await getMarketDaily(ticker);
        if (!body || body.schemaVersion !== "market-daily.v1" || !Array.isArray(body.bars)) {
          return json({ error: "Market data temporarily unavailable" }, 503);
        }
        const response = json(body);
        response.headers.set("cache-control", "public, max-age=60, stale-while-revalidate=60");
        if (cache && ctx) ctx.waitUntil(cache.put(cacheKey, response.clone()));
        return response;
      } catch {
        return json({ error: "Market data temporarily unavailable" }, 503);
      }
    }

    const resourceKind = companyResourceOf(match[2]);
    const bypass = requestBypassesCache(request);
    const liveState = cache && env.DB ? await readCachedRevisionState(request, env.DB, ticker) : null;
    const liveConfig = liveState?.config ?? null;
    const liveRev = rev ?? (resourceKind ? liveState?.revisions[resourceKind] : undefined);
    const canUseEdgeCache = Boolean(cache && !bypass && liveConfig && !liveConfig.startsWith("0") && (liveRev || !resourceKind));
    const key = canUseEdgeCache ? companyCacheKey(url, liveConfig!, liveRev) : null;
    const cached = key ? await cache?.match(key) : undefined;
    if (cached) return companyRevalidated(request, cached);

    const decodedLayers = decodeLayersConfig(liveConfig);
    const finish = (response: Response) => finalizeCompanyResponse(request, response, key, cache, ctx, false);

    if (!env.DB) {
      return finish(json({ error: "Public company data temporarily unavailable" }, 503));
    }

    if (match[2]) {
      const supplementary = async <T>(name: string, version: string, load: () => Promise<T | null>) => {
        const body = await load();
        const response = json({ schemaVersion: version, status: body ? "ready" : "unavailable", [name]: body }, body ? 200 : 200);
        if (!body) response.headers.set("cache-control", "no-store");
        return finish(response);
      };

      if (match[2] === "/capital") {
        const body = await getPublicCapitalStructure(env.DB, ticker, decodedLayers);
        const response = json({ schemaVersion: "capital-response.v1", status: body ? "ready" : "unavailable", capital: body }, 200);
        if (!body) response.headers.set("cache-control", "no-store");
        return finish(response);
      }
      if (match[2] === "/events") {
        return supplementary("events", "events-response.v1", () => getPublicEvents(env.DB!, ticker, locale, decodedLayers));
      }
      if (match[2] === "/filings") {
        return supplementary("filings", "filing-digests-response.v1", () => getPublicFilingDigests(env.DB!, ticker, locale, decodedLayers));
      }
      if (match[2].startsWith("/valuation")) {
        const result = await getPublicValuation(env, ticker, match[2], url.searchParams, locale, decodedLayers);
        if (!result) return finish(json({ error: "Valuation temporarily unavailable" }, 503));
        const response = json(result.payload);
        const cacheable = match[2] === "/valuation"
          ? (result.payload as { availability?: string }).availability === "ready"
          : true;
        if (!cacheable) response.headers.set("cache-control", "no-store");
        return finish(response);
      }
      if (detail) {
        try {
          const artifactVersion = url.searchParams.get("artifactVersion");
          const artifactHash = url.searchParams.get("artifactHash");
          if ((artifactVersion !== null || artifactHash !== null) && (!artifactVersion || !/^[1-9]\d{0,8}$/.test(artifactVersion) || !artifactHash || !/^[0-9a-f]{64}$/.test(artifactHash))) {
            return finish(json({ error: "Not found" }, 404));
          }
          const result = await getPublicFilingDetail(env, ticker, detail, locale, {
            ...(artifactVersion && artifactHash ? { artifactVersion, artifactHash } : {}),
            layers: decodedLayers,
          });
          if (!result) return finish(json({ error: "Not found" }, 404));
          const response = json(result.detail);
          if (!result.cacheable) response.headers.set("cache-control", "no-store");
          return finish(response);
        } catch {
          return finish(json({ error: "Filing detail temporarily unavailable" }, 503));
        }
      }
      return finish(json({ error: "Not found" }, 404));
    }

    try {
      const { payload, cacheable } = await getPublicCompanyFlowAndBusiness(env.DB, ticker, locale, decodedLayers);
      const response = json(payload, 200);
      if (!cacheable) response.headers.set("cache-control", "no-store");
      return finish(response);
    } catch {
      return finish(json({ error: "Public company data temporarily unavailable" }, 503));
    }
  }

  if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "Method not allowed" }, 405);
  if (url.pathname === "/spontra-ios" || url.pathname === "/spontra-ios/" || url.pathname === "/spontra-ios/index.html") {
    return serveAsset(new Request(new URL("/spontra-ios/", url), request), env, security);
  }
  if (url.pathname === "/article-preview" || url.pathname === "/article-preview/") {
    return serveAsset(new Request(new URL("/preview", url), request), env, { ...security, "cache-control": "no-store" });
  }
  return new Response("Not found", { status: 404, headers: { ...security, "cache-control": "no-store" } });
}
