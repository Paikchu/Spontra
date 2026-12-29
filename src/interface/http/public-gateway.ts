import { canonicalTicker } from "../../foundation/financials/runtime/policy.ts";
import { LAYERS, type Layer } from "../../foundation/policy/features-contract.ts";
import { DISPLAY_CONFIG_TOKEN, REVISION, type MapResource, type MapRevisions } from "../../foundation/publishing/revisions-contract.ts";
import { isLocale, type Locale } from "../../lib/locale.ts";
import { sha256 as sha256Hex } from "../../lib/sha256.ts";
import { isResearchReportSkillId, type ResearchSkillId } from "../../agents/research/index.ts";
import { getPublicCompanyFlowAndBusiness } from "../services/company/business.ts";
import { getPublicEvents, getPublicFilingDetail, getPublicFilingDigests } from "../services/company/earnings.ts";
import { normalizeLogoSymbol, resolveCompanyLogo } from "../services/company/logo.ts";
import { getMarketDaily } from "../services/company/market.ts";
import { getCompanyRevisions } from "../services/company/revisions.ts";
import { homeLocale, unavailableHome } from "../services/home.ts";
import { readHomeDigest } from "../support/home-digest.ts";
import { MACRO_SERIES_RANGES, getPublicMacroSeries, getPublicMacroStage, type MacroSeriesRange } from "../services/market/macro.ts";
import { getResearchPublication, listResearchPublications } from "../services/research.ts";
import type { SiteContext, SiteEnv } from "../types.ts";
import { jsonCachedResponse, matchesEtag } from "./http.ts";

const RESEARCH_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const HOME_EDGE_SECONDS = 30;

const security = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://images.financialmodelingprep.com https://assets.parqet.com; connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

const isReadLimited = async (request: Request, env: SiteEnv) =>
  !env.PUBLIC_READ_LIMIT || !(await env.PUBLIC_READ_LIMIT.limit({ key: request.headers.get("cf-connecting-ip") ?? "anonymous" })).success;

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
    || pathname.startsWith("/api/business/v2/")
    || pathname === "/spontra-ios" || pathname.startsWith("/spontra-ios/");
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
  if (!subpath) return "company";
  if (subpath?.startsWith("/filings/")) return "filings";
  if (subpath === "/events" || subpath === "/filings") {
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
  if (/\/filings(?:\/|$)/.test(url.pathname)) key.searchParams.set("filing-view", "earnings-cards-v1");
  if (/\/events$/.test(url.pathname)) key.searchParams.set("filing-view", "accession-v1");
  key.searchParams.set("cfg", liveConfig);
  if (liveRev && !key.searchParams.has("rev")) key.searchParams.set("rev", liveRev);
  key.searchParams.sort();
  return new Request(key.href, { method: "GET" });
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
    const v2Research = url.pathname.match(/^\/api\/business\/v2\/research(?:\/([^/]+))?\/?$/);
    const valuation = url.pathname.match(/^\/api\/business\/v2\/companies\/([A-Z][A-Z0-9.-]{0,11})\/valuation$/);
    if (valuation || v2Research) {
      const detailId = valuation ? "valuation:"+canonicalTicker(valuation[1]!) : v2Research?.[1];
      if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
      if (url.href.length > 2048) return json({ error: "Not found" }, 404);
      const allowedParams = detailId
        ? new Set(["version"])
        : new Set(["skill", "ticker", "accessionNumber", "includeVersions", "limit"]);
      if ([...url.searchParams.keys()].some((k) => !allowedParams.has(k))) {
        return json({ error: "Not found" }, 404);
      }
      try {
        if (await isReadLimited(request, env)) {
          return json({ error: "Too many requests" }, 429);
        }
        if (!env.DB) {
          const out = json({ error: "Research unavailable" }, 503);
          out.headers.set("cache-control", "private, no-store");
          return out;
        }
        if (detailId) {
          let id: string;
          try {
            id = decodeURIComponent(detailId);
          } catch {
            return json({ error: "Not found" }, 404);
          }
          if (!RESEARCH_ID_RE.test(id)) return json({ error: "Not found" }, 404);
          const versionRaw = url.searchParams.get("version");
          let versionNumber: number | undefined;
          if (versionRaw !== null) {
            if (!/^[1-9]\d{0,5}$/.test(versionRaw)) return json({ error: "Not found" }, 404);
            versionNumber = Number(versionRaw);
          }
          if (!env.SEC_FILINGS) {
            const out = json({ error: "Research unavailable" }, 503);
            out.headers.set("cache-control", "private, no-store");
            return out;
          }
          const detail = await getResearchPublication({ DB: env.DB, SEC_FILINGS: env.SEC_FILINGS }, id, versionNumber);
          if (!detail) {
            const out = json({ error: "Not found" }, 404);
            out.headers.set("cache-control", "private, no-store");
            return out;
          }
          const out = json(detail);
          out.headers.set("cache-control", "private, no-store");
          return out;
        }

        const skillRaw = url.searchParams.get("skill");
        let skillId: ResearchSkillId | undefined;
        if (skillRaw !== null) {
          if (!isResearchReportSkillId(skillRaw)) return json({ error: "Invalid skill" }, 400);
          skillId = skillRaw;
        }
        const tickerRaw = url.searchParams.get("ticker");
        const ticker = tickerRaw ? canonicalTicker(tickerRaw) : undefined;
        const accessionNumber = url.searchParams.get("accessionNumber") || undefined;
        const includeVersions = url.searchParams.get("includeVersions") === "1" || url.searchParams.get("includeVersions") === "true";
        const limitRaw = url.searchParams.get("limit");
        const limit = limitRaw ? Math.min(100, Math.max(1, Number(limitRaw) || 50)) : undefined;

        const publications = await listResearchPublications(env.DB, {
          skillId,
          ticker,
          accessionNumber,
          includeVersions,
          limit,
        });
        const out = json({ schemaVersion: "research-publications.v2", publications });
        out.headers.set("cache-control", "private, no-store");
        return out;
      } catch {
        const out = json({ error: "Research unavailable" }, 503);
        out.headers.set("cache-control", "private, no-store");
        return out;
      }
    }

    if (/^\/api\/business\/v1\/research(?:\/.*)?$/.test(url.pathname)) {
      if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
      const out = json({ status: "unavailable", reason: "paused" }, 200);
      out.headers.set("cache-control", "private, no-store");
      return out;
    }

    if (url.pathname === "/api/business/v1/macro/stage" || url.pathname === "/api/business/v1/macro/stage/") {
      if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
      if (url.href.length > 2048 || [...url.searchParams.keys()].some((k) => k !== "lang")) return json({ error: "Not found" }, 404);
      const lang = url.searchParams.get("lang");
      if (lang != null && !isLocale(lang)) return json({ error: "Not found" }, 404);
      try {
        if (await isReadLimited(request, env)) {
          return json({ error: "Too many requests" }, 429);
        }
        if (!env.DB) {
          const out = json({ error: "Macro stage unavailable" }, 503);
          out.headers.set("cache-control", "private, no-store");
          return out;
        }
        const body = await getPublicMacroStage(env);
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
      if (url.href.length > 2048 || [...url.searchParams.keys()].some((k) => k !== "range")) return json({ error: "Not found" }, 404);
      const rangeParam = url.searchParams.get("range") ?? "3m";
      if (!MACRO_SERIES_RANGES.includes(rangeParam as MacroSeriesRange)) return json({ error: "Not found" }, 404);
      const range = rangeParam as MacroSeriesRange;
      try {
        if (await isReadLimited(request, env)) {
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

    if (url.pathname === "/api/business/v1/catalog/search") {
      if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
      const q = (url.searchParams.get("q") ?? "").trim();
      const limitRaw = Number(url.searchParams.get("limit") ?? "12");
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(30, Math.floor(limitRaw)) : 12;
      if (!q || !env.DB) return json({ items: [] });
      try {
        if (await isReadLimited(request, env)) {
          return json({ error: "Too many requests" }, 429);
        }
      } catch {
        return json({ error: "Read service unavailable" }, 503);
      }
      const { searchSecurities } = await import("../../lib/catalog/issuer-directory.ts");
      const hits = (await searchSecurities(env.DB, q, limit).catch(() => [])).filter((hit) => !hit.isEtf);
      let covered = new Set<string>();
      if (hits.length > 0) {
        const res = await env.DB
          .prepare(
            `SELECT DISTINCT ticker FROM research_current_publications
             WHERE ticker IN (SELECT value FROM json_each(?)) AND skill_id IN ('earnings', 'business')`,
          )
          .bind(JSON.stringify(hits.map((h) => h.ticker)))
          .all<{ ticker: string }>()
          .catch(() => ({ results: [] }));
        covered = new Set(res.results.map((r) => r.ticker));
      }
      return json({
        items: hits.map((hit) => ({
          ticker: hit.ticker,
          name: hit.name,
          exchange: hit.exchange,
          isEtf: hit.isEtf,
          coverageTier: covered.has(hit.ticker) ? "full_research" : "market_only",
        })),
      });
    }

    if (url.pathname === "/api/business/v1/home") {
      if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
      const locale = homeLocale(url.searchParams);
      if (locale === "reject") return json({ error: "Not found" }, 404);
      try {
        if (await isReadLimited(request, env)) {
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
        if (env.DB) digest = await readHomeDigest(env.DB);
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

    const logoMatch = url.pathname.match(/^\/api\/business\/v1\/companies\/([A-Za-z0-9][A-Za-z0-9.-]{0,15})\/logo$/);
    if (logoMatch) {
      if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "Method not allowed" }, 405);
      if (url.searchParams.size > 0) return json({ error: "Not found" }, 404);
      const symbol = normalizeLogoSymbol(logoMatch[1]!);
      if (!symbol) return json({ error: "Not found" }, 404);
      try {
        if (await isReadLimited(request, env)) {
          return json({ error: "Too many requests" }, 429);
        }
      } catch {
        return json({ error: "Read service unavailable" }, 503);
      }

      const cacheKey = new Request(`${url.origin}/api/business/v1/companies/${encodeURIComponent(symbol)}/logo`, { method: "GET" });
      const cached = await cache?.match(cacheKey);
      if (cached) {
        const etag = cached.headers.get("etag");
        if (etag && matchesEtag(request.headers.get("if-none-match"), etag)) {
          return new Response(null, {
            status: 304,
            headers: {
              "x-content-type-options": "nosniff",
              etag,
              "cache-control": cached.headers.get("cache-control") ?? "public, max-age=604800, stale-while-revalidate=86400",
            },
          });
        }
        return request.method === "HEAD" ? new Response(null, { status: cached.status, headers: cached.headers }) : cached;
      }

      const resolved = await resolveCompanyLogo(symbol, { db: env.DB });
      if (!resolved) {
        const miss = new Response(null, {
          status: 404,
          headers: {
            "x-content-type-options": "nosniff",
            "cache-control": "public, max-age=300",
          },
        });
        if (cache && ctx) ctx.waitUntil(cache.put(cacheKey, miss.clone()));
        return miss;
      }

      const logoHeaders: Record<string, string> = {
        "content-type": resolved.contentType,
        "cache-control": "public, max-age=604800, stale-while-revalidate=86400",
        etag: resolved.etag,
        "x-content-type-options": "nosniff",
        "x-logo-source": resolved.source,
      };
      const bodyBytes = resolved.bytes.buffer instanceof ArrayBuffer
        ? resolved.bytes.buffer.slice(resolved.bytes.byteOffset, resolved.bytes.byteOffset + resolved.bytes.byteLength)
        : new Uint8Array(resolved.bytes).buffer;
      const response = new Response(bodyBytes, { status: 200, headers: logoHeaders });
      if (cache && ctx) ctx.waitUntil(cache.put(cacheKey, response.clone()));
      if (matchesEtag(request.headers.get("if-none-match"), resolved.etag)) {
        return new Response(null, { status: 304, headers: logoHeaders });
      }
      return request.method === "HEAD" ? new Response(null, { status: 200, headers: logoHeaders }) : response;
    }

    const match = url.pathname.match(/^\/api\/business\/v1\/companies\/([A-Z][A-Z0-9.-]{0,11})(\/revision|\/events|\/filings|\/filings\/(?:\d{10}-\d{2}-\d{6}|(?:earnings|event):[A-Za-z0-9][A-Za-z0-9._-]{0,119})|\/market-daily|\/valuation(?:\/.*)?)?$/);
    const detail = match?.[2]?.startsWith("/filings/") ? match[2].slice("/filings/".length) : null;
    const isValuation = Boolean(match?.[2]?.startsWith("/valuation"));
    const isMarketDaily = match?.[2] === "/market-daily";
    const allowed = match?.[2] === "/revision" || isMarketDaily
      ? new Set<string>(isMarketDaily ? ["range"] : [])
      : detail
        ? new Set(["lang", "rev", "cfg"])
        : isValuation
          ? new Set<string>(["before", "limit", "lang", "rev", "cfg"])
          : new Set<string>(["lang", "rev", "cfg"]);
    if (!match || [...url.searchParams.keys()].some((k) => !allowed.has(k))) return json({ error: "Not found" }, 404);
    const rev = url.searchParams.get("rev");
    if (rev != null && !REVISION.test(rev)) return json({ error: "Not found" }, 404);
    const cfg = url.searchParams.get("cfg");
    if (cfg != null && !DISPLAY_CONFIG_TOKEN.test(cfg)) return json({ error: "Not found" }, 404);
    const lang = url.searchParams.get("lang");
    if (lang != null && !isLocale(lang)) return json({ error: "Not found" }, 404);
    const locale: Locale | null = isLocale(lang) && lang !== "en" ? lang : null;
    const ticker = canonicalTicker(match[1]!);
    if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);

    if (isValuation) {
      const out = json({ status: "unavailable", reason: "paused" }, 200);
      out.headers.set("cache-control", "private, no-store");
      return out;
    }

    try {
      if (await isReadLimited(request, env)) {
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

    if (isMarketDaily) {
      const range = url.searchParams.get("range") ?? "6mo";
      if ((range !== "6mo" && range !== "2y") || url.searchParams.getAll("range").length > 1) {
        return json({ error: "Unsupported market range" }, 400);
      }
      const suffix = range === "2y" ? "?range=2y" : "";
      const cacheKey = new Request(`${url.origin}/api/business/v1/companies/${ticker}/market-daily${suffix}`, { method: "GET" });
      const hit = await cache?.match(cacheKey);
      if (hit) return hit;
      try {
        const body = await getMarketDaily(ticker, fetch, new Date(), range);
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
    const finishJson = (body: unknown, opts: { status?: number; cacheable?: boolean } = {}) =>
      jsonCachedResponse(request, body, { ...opts, securityHeaders: security, cacheKey: key, cache, ctx });

    if (!env.DB) {
      return finishJson({ error: "Public company data temporarily unavailable" }, { status: 503 });
    }

    if (match[2]) {
      if (match[2] === "/events") {
        const body = await getPublicEvents(env.DB, ticker);
        return finishJson({ schemaVersion: "events-response.v1", status: body.events ? "ready" : "unavailable", events: body.events }, { cacheable: Boolean(body.events) });
      }
      if (match[2] === "/filings") {
        const body = await getPublicFilingDigests(env.DB, ticker, locale, decodedLayers);
        return finishJson({ schemaVersion: "filing-digests-response.v2", status: body ? "ready" : "unavailable", filings: body }, { cacheable: Boolean(body) });
      }
      if (detail) {
        try {
          const result = await getPublicFilingDetail(env.DB, ticker, detail, decodedLayers);
          if (!result) return finishJson({ error: "Not found" }, { status: 404 });
          return finishJson(result, { cacheable: true });
        } catch {
          return finishJson({ error: "Filing detail temporarily unavailable" }, { status: 503 });
        }
      }
      return finishJson({ error: "Not found" }, { status: 404 });
    }

    try {
      const { payload, cacheable } = await getPublicCompanyFlowAndBusiness(env.DB, ticker, locale, decodedLayers);
      return finishJson(payload, { cacheable });
    } catch {
      return finishJson({ error: "Public company data temporarily unavailable" }, { status: 503 });
    }
  }

  if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "Method not allowed" }, 405);
  if (url.pathname === "/spontra-ios" || url.pathname === "/spontra-ios/" || url.pathname === "/spontra-ios/index.html") {
    return serveAsset(new Request(new URL("/spontra-ios/", url), request), env, security);
  }
  return new Response("Not found", { status: 404, headers: { ...security, "cache-control": "no-store" } });
}
