import type { PublicResearchType } from "../../agents/market/shared/index.ts";
import { isLocale, type Locale } from "../../lib/locale.ts";
import { AnalysisRequestError, type AnalysisErrorCode } from "../support/contract-support/errors.ts";
import type { InterfaceReadEnv } from "../types.ts";
import { getHomeDigest } from "../services/home.ts";
import { getArtifactPreview } from "../services/preview.ts";
import { CAPITAL_FLOW_SERIES_RANGES, getPublicCapitalFlowSeries, getPublicCapitalFlowStage, type CapitalFlowSeriesRange } from "../services/market/capital-flow.ts";
import { MACRO_SERIES_RANGES, getPublicMacroSeries, getPublicMacroStage, getPublicMacroValuationPack, type MacroSeriesRange } from "../services/market/macro.ts";
import { getMarketResearch, listMarketResearch } from "../services/market/research.ts";
import {
  getRawBusinessExplainer,
  getRawBusinessFlow,
  getRawBusinessMap,
  getRawBusinessMapVersions,
  getRawBusinessTree,
  getRawCapital,
} from "../services/company/business.ts";
import {
  getRawEvents,
  getRawFilingDetail,
  getRawFilingsPage,
} from "../services/company/earnings.ts";
import { getCompanyRevisions } from "../services/company/revisions.ts";
import { getMarketDaily, getRawValuation } from "../services/company/valuation.ts";
import { dataResponse, errorResponse } from "./http.ts";

const MAX_REQUEST_URL_LENGTH = 2_048;
const MAX_QUERY_PARAMETERS = 8;

type RouteMatch =
  | { kind: "filings"; ticker: string }
  | { kind: "filing"; ticker: string; accession: string }
  | { kind: "artifact-preview"; token: string }
  | { kind: "business-flow"; ticker: string }
  | { kind: "capital"; ticker: string }
  | { kind: "business-explainer"; ticker: string }
  | { kind: "business-tree"; ticker: string }
  | { kind: "business-map-versions"; ticker: string }
  | { kind: "business-map"; ticker: string; document?: { version?: string; id?: string } }
  | { kind: "events"; ticker: string }
  | { kind: "revisions"; ticker: string }
  | { kind: "valuation"; ticker: string; versionId?: string; evidenceId?: string; list?: boolean }
  | { kind: "market-daily"; ticker: string }
  | { kind: "home" }
  | { kind: "public-research"; reportId?: string }
  | { kind: "capital-flow-stage" }
  | { kind: "capital-flow-series"; seriesId: string }
  | { kind: "macro-stage" }
  | { kind: "macro-series"; seriesId: string }
  | { kind: "macro-valuation-pack" };

/**
 * Strictly read-only HTTP adapter for the internal `MapReads` WorkerEntrypoint (`/api/v1/*`).
 */
export async function handleMapRead(request: Request, env: InterfaceReadEnv): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return errorResponse("METHOD_NOT_ALLOWED", "This resource is read-only.", { allow: "GET, HEAD" });
  }
  if (request.url.length > MAX_REQUEST_URL_LENGTH) {
    return errorResponse("REQUEST_TOO_LARGE", "The request URL is too long.");
  }

  const url = new URL(request.url);
  if ([...url.searchParams.keys()].length > MAX_QUERY_PARAMETERS) {
    return errorResponse("REQUEST_TOO_LARGE", "Too many query parameters.");
  }

  const route = matchRoute(url.pathname);
  if (!route) return errorResponse("ROUTE_NOT_FOUND", "No such resource.");

  if (!env.DB) {
    return errorResponse("STORAGE_UNAVAILABLE", "The analysis store is not available on this deployment.");
  }

  try {
    if (route.kind === "home") {
      if ([...url.searchParams.keys()].some(key => key !== "locale")) return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      const requested = url.searchParams.get("locale");
      if (requested != null && !isLocale(requested)) return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      const locale = isLocale(requested) && requested !== "en" ? requested : null;
      const result = await getHomeDigest(env.DB, locale);
      return dataResponse(request, result.payload, result.cachePolicy, result.validatorPayload);
    }

    if (route.kind === "public-research") {
      const allowed = new Set(["type", "industryId", "version", "include", "history"]);
      const type = url.searchParams.get("type");
      const include = url.searchParams.get("include");
      const history = url.searchParams.get("history");
      const industryId = url.searchParams.get("industryId");
      const version = url.searchParams.get("version");
      if ([...url.searchParams.keys()].some(key => !allowed.has(key)) ||
        (type !== null && type !== "macro" && type !== "industry" && type !== "capital-flow") ||
        (include !== null && include !== "capital-flow") ||
        (history !== null && history !== "all") ||
        [industryId, version].some(value => value !== null && !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value)) ||
        (route.reportId ? type !== null || industryId !== null || include !== null || history !== null : version !== null)) {
        return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      }
      const result = route.reportId
        ? await getMarketResearch(env, route.reportId, { version: version ?? undefined })
        : await listMarketResearch(env, { type: (type as PublicResearchType | null) ?? undefined, industryId: industryId ?? undefined, includeCapitalFlow: include === "capital-flow", allVersions: history === "all" });
      return dataResponse(request, result, "no-store");
    }

    if (route.kind === "capital-flow-stage") {
      if ([...url.searchParams.keys()].some(key => !["locale", "lang", "reportId", "version"].includes(key))) return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      const requested = url.searchParams.get("locale") ?? url.searchParams.get("lang");
      if (requested != null && !isLocale(requested)) return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      const reportId = url.searchParams.get("reportId");
      const version = url.searchParams.get("version");
      if ((version !== null && !reportId) || [reportId, version].some(v => v !== null && !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(v))) return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      const locale = isLocale(requested) && requested !== "en" ? requested : null;
      const payload = await getPublicCapitalFlowStage(env, locale, reportId ? { reportId, version: version ?? undefined } : undefined);
      return dataResponse(request, payload, "no-store");
    }

    if (route.kind === "capital-flow-series") {
      if ([...url.searchParams.keys()].some(key => key !== "range")) return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      const rangeParam = url.searchParams.get("range") ?? "3m";
      if (!CAPITAL_FLOW_SERIES_RANGES.includes(rangeParam as CapitalFlowSeriesRange)) return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      const payload = await getPublicCapitalFlowSeries(env, route.seriesId, rangeParam as CapitalFlowSeriesRange);
      return payload ? dataResponse(request, payload, "cacheable") : errorResponse("ROUTE_NOT_FOUND", "No such resource.");
    }

    if (route.kind === "macro-stage") {
      if ([...url.searchParams.keys()].some(key => !["locale", "lang", "reportId", "version"].includes(key))) return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      const requested = url.searchParams.get("locale") ?? url.searchParams.get("lang");
      if (requested != null && !isLocale(requested)) return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      const reportId = url.searchParams.get("reportId");
      const version = url.searchParams.get("version");
      if ((version !== null && !reportId) || [reportId, version].some(v => v !== null && !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(v))) return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      const locale = isLocale(requested) && requested !== "en" ? requested : null;
      const payload = await getPublicMacroStage(env, locale, reportId ? { reportId, version: version ?? undefined } : undefined);
      return dataResponse(request, payload, "no-store");
    }

    if (route.kind === "macro-series") {
      if ([...url.searchParams.keys()].some(key => key !== "range")) return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      const rangeParam = url.searchParams.get("range") ?? "3m";
      if (!MACRO_SERIES_RANGES.includes(rangeParam as MacroSeriesRange)) return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      const payload = await getPublicMacroSeries(env, route.seriesId, rangeParam as MacroSeriesRange);
      return payload ? dataResponse(request, payload, "cacheable") : errorResponse("ROUTE_NOT_FOUND", "No such resource.");
    }

    if (route.kind === "macro-valuation-pack") {
      if ([...url.searchParams.keys()].length > 0) return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      const payload = await getPublicMacroValuationPack(env);
      return dataResponse(request, payload, "no-store");
    }

    if (route.kind === "artifact-preview") {
      const draft = await getArtifactPreview(env, route.token);
      return draft ? dataResponse(request, draft, "no-store") : errorResponse("ROUTE_NOT_FOUND", "No such resource.");
    }

    const requested = url.searchParams.get("locale");
    const locale: Locale | null = isLocale(requested) && requested !== "en" ? requested : null;

    switch (route.kind) {
      case "business-map-versions": {
        const payload = await getRawBusinessMapVersions(env.DB, route.ticker);
        return payload ? dataResponse(request, payload, "no-store") : errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      }
      case "business-map": {
        const versionParam = route.document ? null : url.searchParams.get("version");
        if (versionParam !== null && !/^[A-Za-z0-9_-]{1,128}$/.test(versionParam)) {
          return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
        }
        const target = route.document ?? (versionParam ? { version: versionParam } : undefined);
        const payload = await getRawBusinessMap(env.DB, route.ticker, target);
        return payload ? dataResponse(request, payload, "no-store") : errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      }
      case "revisions": {
        const payload = await getCompanyRevisions(env.DB, route.ticker);
        return dataResponse(request, payload, "no-store");
      }
      case "filings": {
        const result = await getRawFilingsPage(env.DB, route.ticker, locale, {
          cursor: url.searchParams.get("cursor"),
          limit: url.searchParams.get("limit"),
        });
        return result ? dataResponse(request, result.payload, result.cachePolicy) : errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      }
      case "filing": {
        const result = await getRawFilingDetail(env, route.ticker, route.accession, locale, {
          reportVersion: url.searchParams.get("reportVersion"),
          reportDate: url.searchParams.get("reportDate"),
          artifactVersion: url.searchParams.get("artifactVersion"),
          artifactHash: url.searchParams.get("artifactHash"),
        });
        if (!result || result === "invalid_edition") {
          return errorResponse("FILING_NOT_FOUND", result === "invalid_edition" ? "Filing report edition not found." : "SEC filing not found.");
        }
        return dataResponse(request, result.payload, result.cachePolicy);
      }
      case "business-flow": {
        const result = await getRawBusinessFlow(env.DB, route.ticker, locale);
        return dataResponse(request, result.payload, result.cachePolicy);
      }
      case "capital": {
        const result = await getRawCapital(env.DB, route.ticker);
        return dataResponse(request, result.payload, result.cachePolicy);
      }
      case "business-explainer": {
        const result = await getRawBusinessExplainer(env.DB, route.ticker, locale);
        return dataResponse(request, result.payload, result.cachePolicy);
      }
      case "business-tree": {
        const result = await getRawBusinessTree(env.DB, route.ticker, locale);
        return dataResponse(request, result.payload, result.cachePolicy);
      }
      case "events": {
        const result = await getRawEvents(env.DB, route.ticker, locale);
        return result ? dataResponse(request, result.payload, result.cachePolicy) : errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      }
      case "valuation": {
        const result = await getRawValuation(env, route.ticker, locale, {
          list: route.list,
          versionId: route.versionId,
          evidenceId: route.evidenceId,
          before: url.searchParams.get("before") ?? undefined,
          limit: url.searchParams.has("limit") ? Number(url.searchParams.get("limit")) : undefined,
        });
        return result ? dataResponse(request, result.payload, result.cachePolicy) : errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      }
      case "market-daily": {
        const payload = await getMarketDaily(route.ticker);
        return payload ? dataResponse(request, payload, "no-store") : errorResponse("STORAGE_UNAVAILABLE", "Daily market prices are temporarily unavailable.");
      }
    }
  } catch (error) {
    return errorResponse(...describeFailure(error));
  }
}

function matchRoute(pathname: string): RouteMatch | null {
  const research = /^\/api\/v1\/research(?:\/([^/]+))?\/?$/.exec(pathname);
  if (research) {
    const reportId = research[1] ? safeDecode(research[1]) : undefined;
    return reportId === null || (reportId !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(reportId)) ? null : { kind: "public-research", reportId };
  }
  if (/^\/api\/v1\/capital-flow\/stage\/?$/.test(pathname)) return { kind: "capital-flow-stage" };
  const cfSeries = /^\/api\/v1\/capital-flow\/series\/([^/]+)\/?$/.exec(pathname);
  if (cfSeries) {
    const seriesId = safeDecode(cfSeries[1]!);
    return seriesId === null || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(seriesId) ? null : { kind: "capital-flow-series", seriesId };
  }
  if (/^\/api\/v1\/macro\/stage\/?$/.test(pathname)) return { kind: "macro-stage" };
  if (/^\/api\/v1\/macro\/valuation-pack\/?$/.test(pathname)) return { kind: "macro-valuation-pack" };
  const macroSeriesMatch = /^\/api\/v1\/macro\/series\/([^/]+)\/?$/.exec(pathname);
  if (macroSeriesMatch) {
    const seriesId = safeDecode(macroSeriesMatch[1]!);
    return seriesId === null || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(seriesId) ? null : { kind: "macro-series", seriesId };
  }
  if (/^\/api\/v1\/home\/?$/.test(pathname)) return { kind: "home" };
  const preview = /^\/api\/v1\/artifact-preview\/([A-Za-z0-9_.-]{20,1000})\/?$/.exec(pathname);
  if (preview) return { kind: "artifact-preview", token: preview[1]! };
  const mapVersions = /^\/api\/v1\/companies\/([A-Z][A-Z0-9.-]{0,11})\/business-map\/versions\/?$/.exec(pathname);
  if (mapVersions) return { kind: "business-map-versions", ticker: mapVersions[1]! };
  const map = /^\/api\/v1\/companies\/([A-Z][A-Z0-9.-]{0,11})\/business-map(?:\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,128}))?$/.exec(pathname);
  if (map) return { kind: "business-map", ticker: map[1]!, document: map[2] ? { version: map[2], id: map[3]! } : undefined };
  const valuation = /^\/api\/v1\/companies\/([^/]+)\/valuation(?:\/(versions)(?:\/([0-9a-f]{8,64})(?:\/evidence\/(e[0-9a-f]{6,20}))?)?)?\/?$/.exec(pathname);
  if (valuation) {
    const ticker = safeDecode(valuation[1]!);
    return ticker === null ? null : { kind: "valuation", ticker, list: valuation[2] === "versions" && !valuation[3], versionId: valuation[3], evidenceId: valuation[4] };
  }
  const company = /^\/api\/v1\/companies\/([^/]+)\/(filings|business-flow|capital|business-explainer|business-tree|events|revisions|market-daily)(?:\/([^/]+))?\/?$/.exec(pathname);
  if (!company) return null;
  const ticker = safeDecode(company[1]!);
  const resource = company[2]!;
  const tail = company[3];
  if (ticker === null) return null;
  if (resource === "filings") {
    if (tail === undefined) return { kind: "filings", ticker };
    const accession = safeDecode(tail);
    return accession === null ? null : { kind: "filing", ticker, accession };
  }
  if (tail !== undefined) return null;
  if (resource === "business-flow") return { kind: "business-flow", ticker };
  if (resource === "capital") return { kind: "capital", ticker };
  if (resource === "business-explainer") return { kind: "business-explainer", ticker };
  if (resource === "business-tree") return { kind: "business-tree", ticker };
  if (resource === "events") return { kind: "events", ticker };
  if (resource === "revisions") return { kind: "revisions", ticker };
  return { kind: "market-daily", ticker };
}

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function describeFailure(error: unknown): [AnalysisErrorCode, string] {
  if (error instanceof AnalysisRequestError) return [error.code, error.message];
  if (error instanceof Error && (error as { code?: string }).code === "ROUTE_NOT_FOUND") return ["ROUTE_NOT_FOUND", "No such resource."];
  return ["STORAGE_UNAVAILABLE", "The analysis store is temporarily unavailable."];
}
