import { readBusinessMapDirectory, readBusinessMapDocument } from "../../domains/business-map/publication/store.ts";
import { companyResearchDependencyStatus } from "../../domains/public-research/context.ts";
import { featureShown, shownLayers, type FeatureDefaultsEnv } from "../admin/feature-settings.ts";
import { readMapDerived } from '../../domains/financials/data/derived.ts';
import type { CapitalResponse } from '../../domains/financials/capital-structure-contract.ts';
import {readCompletePublicationForTicker} from '../../domains/financials/data/publication.ts';
import { readBusinessExplainerResponse } from "../../domains/business-map/explainer/workflow.ts";
import { readBusinessTreeResponse } from "../../domains/business-map/tree/workflow.ts";
import { readEventsResponse } from "../../domains/financials/events/read.ts";
import { getMergedEarningsContext, getPublicFiling, getPublicFilingPage } from "../../domains/filing-analysis/sec/public-api.ts";
import { D1SecRepository } from "../../domains/filing-analysis/sec/d1.ts";
import { AnalysisRequestError, type AnalysisErrorCode } from "./contract-support/errors.ts";
import { dataResponse, errorResponse } from "./http.ts";
import { localize, type TranslatedResource } from "../../domains/publishing/translation-runtime.ts";
import { isLocale, type Locale } from "../../lib/locale.ts";
import { readTranslationTable } from "../../domains/publishing/translation/translate.ts";
import { readRevisions } from "../../pipeline/revisions.ts";
import { readValuationResponse, ValuationStore } from "../../domains/valuation/store.ts";
import { readYahooDailyBars } from "../../domains/financials/market/yahoo.ts";
import type { RevisionsResponse } from "../../domains/publishing/revisions-contract.ts";
import type { PublicSecFiling } from "../../domains/filing-analysis/filings-contract.ts";
import { LAYERS, type Feature, type Layer } from "../../domains/business-map/features-contract.ts";
import { readHomeDigest, type HomeDigestEnv } from "./home-digest.ts";
import { readFiscalFocus, stampFlow, stampHistory } from "./fiscal-periods.ts";
import { normalizeTicker } from "../../domains/financials/runtime/policy.ts";
import { omit } from "../../lib/omit.ts";
import { readPreview, readPublishedArtifact, readArtifactEdition, artifactId, type ArtifactStoreEnv } from "../../domains/publishing/artifact/store.ts";
import type { PublishedArtifact } from "../../domains/publishing/artifact-contract.ts";
import { listPublicResearch, readPublicResearch } from "../../domains/public-research/store.ts";

/**
 * The analysis backend's read surface, served only to the business map over the `MapReads`
 * named entrypoint. A named entrypoint is unreachable from the public internet, so the binding is
 * the credential and nothing here parses one.
 *
 * Strictly read-only. Nothing reachable from here calls a model, fetches from SEC or Yahoo,
 * creates a Workflow, enqueues a refresh, or writes business data — including transitively, which
 * is why the fundamentals refresh that used to be triggered by a read now happens inside the company
 * analysis Workflow, when an analysis needs it.
 */
export type AnalysisReadEnv = HomeDigestEnv & {
  /** The analysis database. Absent in a partially configured environment, which answers 503. */
  DB?: D1Database;
};

/** A read request carries a ticker, a cursor and two small numbers. Anything longer is not one. */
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
  | { kind: "business-map"; ticker: string; document?: { version: string; id: string } }
  | { kind: "events"; ticker: string }
  | { kind: "revisions"; ticker: string }
  | { kind: "valuation"; ticker: string; versionId?: string; evidenceId?: string; list?: boolean }
  | { kind: "market-daily"; ticker: string }
  | { kind: "home" }
  | { kind: "public-research"; reportId?: string };


/** A filing as the reports feature's display switch leaves it for readers: the filing itself, none of the model's writing. */
function withoutSummary(filing: PublicSecFiling): PublicSecFiling {
  return {
    accessionNumber: filing.accessionNumber,
    ticker: filing.ticker,
    companyName: filing.companyName,
    form: filing.form,
    filingDate: filing.filingDate,
    reportDate: filing.reportDate,
    description: filing.description,
    edgarUrl: filing.edgarUrl,
    documentUrl: filing.documentUrl,
    provenance: filing.provenance,
    summary: null,
    analysis: null,
    analysisStatus: "not_collected",
    reportVersion: null,
    periodId: null,
    analysisSchemaVersion: null,
    contentRevision: null,
    analysisRun: { state: "none", updatedAt: null, errorCode: null },
  };
}

/** Serves one map read. */
export async function handleMapRead(request: Request, env: AnalysisReadEnv): Promise<Response> {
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
    if (route.kind === "home") return await home(request, env.DB);
    if (route.kind === "public-research") {
      const allowed = new Set(["type", "industryId", "version"]);
      const type = url.searchParams.get("type");
      const industryId = url.searchParams.get("industryId");
      const version = url.searchParams.get("version");
      if ([...url.searchParams.keys()].some(key => !allowed.has(key)) ||
        (type !== null && type !== "macro" && type !== "industry") ||
        [industryId, version].some(value => value !== null && !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value)) ||
        (route.reportId ? type !== null || industryId !== null : version !== null)) {
        return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      }
      // No edge cache: a withdrawn claim must stop looking valid immediately, including historical URLs.
      const researchEnv = env as unknown as Parameters<typeof listPublicResearch>[0];
      const result = route.reportId
        ? await readPublicResearch(researchEnv, route.reportId, { version: version ?? undefined })
        : await listPublicResearch(researchEnv, { type: type as "macro" | "industry" | undefined ?? undefined, industryId: industryId ?? undefined });
      return dataResponse(request, result, "no-store");
    }
    // An artifact draft opened by the visual review through its signed, short-lived link; never cached.
    if (route.kind === "artifact-preview") {
      const draft = await readPreview(env as unknown as ArtifactStoreEnv, route.token);
      return draft ? dataResponse(request, { schemaVersion: "artifact-preview.v1", artifact: await withFilingImpactTranslations(env.DB, draft, draft.lang) }, "no-store") : errorResponse("ROUTE_NOT_FOUND", "No such resource.");
    }
    return await handleRoute(request, env.DB, env, route);
  } catch (error) {
    return errorResponse(...describeFailure(error));
  }
}

/** One aggregated read for the public homepage. `?locale=` matches the other read routes. */
async function home(request: Request, database: D1Database): Promise<Response> {
  const url = new URL(request.url);
  if ([...url.searchParams.keys()].some(key => key !== "locale")) return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
  const requested = url.searchParams.get("locale");
  if (requested != null && !isLocale(requested)) return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
  const locale = isLocale(requested) && requested !== "en" ? requested : null;
  const digest = await readHomeDigest(database, locale);
  // Generation time changes on every read, even when the homepage content is unchanged.
  const validatorPayload = omit(digest, "generatedAt");
  return dataResponse(request, digest, "cacheable", validatorPayload);
}

async function withFilingImpactTranslations(database: D1Database, artifact: PublishedArtifact, locale: Locale | null): Promise<PublishedArtifact> {
  if (!artifact.filingImpact || locale !== "zh-CN") return artifact;
  const table = await readTranslationTable(database, locale, "filing-impact", artifact.ticker, artifact.filingImpact.resultId);
  return table ? { ...artifact, filingImpactTranslations: table } : artifact;
}

async function handleRoute(request: Request, database: D1Database, env: FeatureDefaultsEnv, route: Exclude<RouteMatch, { kind: "home" } | { kind: "artifact-preview" } | { kind: "public-research" }>): Promise<Response> {
  const ticker = normalizeTicker(route.ticker);
  if (!ticker) throw new AnalysisRequestError("INVALID_TICKER", "Invalid company ticker.");
  const layers = route.kind === "revisions" ? null : await shownLayers(database, ticker);
  if (layers && !layers.map) {
    if (route.kind === "business-flow") return dataResponse(request, {
      schemaVersion: "complete-business-flow.v1", status: "unavailable", flow: null, reasons: ["DATA_POLICY_DENIED"],
      outdated: false, lastAttemptAt: null, layers, stageEnabled: false,
    }, "no-store");
    return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
  }
  // The admin's switch for one feature of this company: off hides what the feature wrote.
  const hidden = async (feature: Feature, company = route.ticker) => normalizeTicker(company) === ticker ? !layers![feature] : !await featureShown(database, normalizeTicker(company), feature);
  const issuerCalendar = async (ticker: string) => (await readFiscalFocus(database, ticker)).issuers.get(ticker.trim().toUpperCase()) ?? { fiscalYearEndMonth: null, name: null, annualForm: null };
  const url = new URL(request.url);
  // `?locale=zh-CN` serves a resource with its translated prose applied; the structure, figures and ids are the English
  // publication's, and a string not yet translated stays English. Two lookups and a pure copy, never a model call.
  const requested = url.searchParams.get("locale");
  const locale: Locale | null = isLocale(requested) && requested !== "en" ? requested : null;
  const translated = async <T>(resource: TranslatedResource, value: T, scope = ""): Promise<T> =>
    locale && value ? localize(resource, value, await readTranslationTable(database, locale, resource, route.ticker.trim().toUpperCase(), scope)) : value;
  switch (route.kind) {
    // What changed since a reader loaded: one indexed read, never cached, carrying the live display-switch fingerprint so caches obey switch changes immediately.
    case "business-map": {
      if (!layers?.tree) return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      const payload = route.document
        ? await readBusinessMapDocument(database, ticker, route.document.version, route.document.id)
        : await readBusinessMapDirectory(database, ticker);
      return payload ? dataResponse(request, payload, "no-store") : errorResponse("ROUTE_NOT_FOUND", "No such resource.");
    }
    case "revisions": {
      const ticker = route.ticker.trim().toUpperCase();
      const [revisions, currentLayers] = await Promise.all([
        readRevisions(database, ticker),
        shownLayers(database, ticker),
      ]);
      const config = `${LAYERS.map((layer: Layer) => (currentLayers[layer] ? "1" : "0")).join("")}-0`;
      return dataResponse(request, { schemaVersion: "revisions.v1", ticker, revisions, config } satisfies RevisionsResponse, "no-store");
    }
    case "filings": {
      const showReports = !await hidden("filings");
      const page = await getPublicFilingPage(
        new D1SecRepository(database),
        route.ticker,
        url.searchParams.get("cursor"),
        url.searchParams.get("limit"),
        { showReports },
      );
      // Report summaries hidden by the admin: the filings are still listed, as filings, without what the model wrote.
      const filings = showReports ? await translated("filings", page.filings) : page.filings.map(withoutSummary);
      const calendar = await issuerCalendar(page.ticker);
      return dataResponse(request, { ...page, filings: filings.map(f => ({ ...f, fiscalYearEndMonth: calendar.fiscalYearEndMonth })) }, showReports ? "cacheable" : "no-store");
    }
    case "filing": {
      const showReports = !await hidden("filings");
      const detail = await getPublicFiling(new D1SecRepository(database), route.ticker, route.accession,
        url.searchParams.has("reportVersion") || url.searchParams.has("reportDate")
          ? { reportVersion: url.searchParams.get("reportVersion") ?? "", reportDate: url.searchParams.get("reportDate") ?? "" } : undefined, { showReports });
      if (!detail) return errorResponse("FILING_NOT_FOUND", "SEC filing not found.");
      const { fiscalYearEndMonth } = await issuerCalendar(detail.ticker);
      if (!showReports) return dataResponse(request, { ...detail, artifact: null, filing: { ...withoutSummary(detail.filing), fiscalYearEndMonth } }, "no-store");
      const report = await translated("filing", { summary: detail.filing.summary, analysis: detail.filing.analysis, reportBundle: detail.filing.reportBundle }, detail.filing.accessionNumber);
      // The filing's report as an artifact, when the filing path composed one (docs/analysis-html-artifact.md); the summary stays for older readers.
      const edition = url.searchParams.get("artifactVersion"), editionHash = url.searchParams.get("artifactHash");
      const exactEdition = edition !== null || editionHash !== null;
      if (exactEdition && (!edition || !/^[1-9]\d{0,8}$/.test(edition) || !editionHash || !/^[0-9a-f]{64}$/.test(editionHash))) return errorResponse("FILING_NOT_FOUND", "Filing report edition not found.");
      // Legacy reportVersion selects the saved SEC summary, not an artifact edition. Never combine it with today's artifact.
      const primarySubject = detail.filing.reportBundle?.artifactSubject ?? detail.filing.accessionNumber;
      const storeEnv = env as unknown as ArtifactStoreEnv;
      const artifact = exactEdition
        ? (await readArtifactEdition(storeEnv, artifactId("filing-report", detail.ticker, primarySubject), Number(edition), locale, { requirePublicationProof: true }))
            ?? (primarySubject !== detail.filing.accessionNumber ? await readArtifactEdition(storeEnv, artifactId("filing-report", detail.ticker, detail.filing.accessionNumber), Number(edition), locale, { requirePublicationProof: true }) : null)
        : url.searchParams.has("reportVersion") || url.searchParams.has("reportDate") ? null
        : (await readPublishedArtifact(storeEnv, "filing-report", detail.ticker, primarySubject, locale))
            ?? (primarySubject !== detail.filing.accessionNumber ? await readPublishedArtifact(storeEnv, "filing-report", detail.ticker, detail.filing.accessionNumber, locale) : null);
      if (exactEdition && (!artifact || (artifact.sourceHash ?? artifact.hash) !== editionHash)) return errorResponse("FILING_NOT_FOUND", "Filing report edition not found.");
      return dataResponse(request, { ...detail, artifact: artifact && await withFilingImpactTranslations(database, artifact, locale), filing: { ...detail.filing, summary: report.summary, analysis: report.analysis, ...(report.reportBundle ? { reportBundle: report.reportBundle } : {}), fiscalYearEndMonth } }, artifact?.filingImpact ? "no-store" : "cacheable");
    }
    case "business-flow": {
      const payload=await readCompletePublicationForTicker(database,route.ticker);
      payload.layers = layers!;
      payload.stageEnabled = false;
      // Older quarters are assembled on the schedule; until then the published pair stands alone.
      if(payload.flow)payload.reports=(await readMapDerived(database,payload.flow))?.reports??payload.flow;
      if(payload.flow){const flow=await translated("flow",{flow:payload.flow,reports:payload.reports??null});payload.flow=flow.flow;payload.reports=flow.reports;}
      const focus = await readFiscalFocus(database, route.ticker);
      if (payload.flow) payload.flow = stampFlow(payload.flow, focus);
      if (payload.reports) payload.reports = stampFlow(payload.reports, focus);
      if (payload.history) payload.history = stampHistory(payload.history, focus);
      payload.issuer = focus.issuers.get(route.ticker.trim().toUpperCase()) ?? { fiscalYearEndMonth: null, name: null, annualForm: null };
      return dataResponse(request,payload,payload.status==="ready"?"cacheable":"no-store");
    }
    case "capital": {
      // Assembled on the schedule from the projections each filing received at ingestion; a read never parses.
      const publication = await readCompletePublicationForTicker(database, route.ticker);
      const capital = publication.flow ? (await readMapDerived(database, publication.flow))?.capital ?? null : null;
      const payload: CapitalResponse = { schemaVersion: "capital-response.v1", status: capital ? "ready" : "unavailable", capital };
      return dataResponse(request, payload, capital ? "cacheable" : "no-store");
    }
    case "business-explainer": {
      const payload = await readBusinessExplainerResponse(database, route.ticker, { hidden: await hidden("tree") });
      payload.explainer = await translated("explainer", payload.explainer);
      return dataResponse(request, payload, payload.status === "ready" ? "cacheable" : "no-store");
    }
    case "business-tree": {
      const payload = await readBusinessTreeResponse(database, route.ticker, { hidden: await hidden("tree") });
      payload.tree = await translated("tree", payload.tree);
      return dataResponse(request, payload, payload.status === "ready" ? "cacheable" : "no-store");
    }
    case "events": {
      const payload = await readEventsResponse(database, route.ticker, { hidden: await hidden("filings") });
      if (payload.events?.events.length) {
        const merged = await getMergedEarningsContext(new D1SecRepository(database), route.ticker).catch(() => null);
        if (merged?.absorbedAccessions.size) {
          payload.events = {
            ...payload.events,
            events: payload.events.events.filter(e => !merged.absorbedAccessions.has(e.id)),
          };
        }
      }
      payload.events = await translated("events", payload.events);
      return dataResponse(request, payload, payload.status === "ready" ? "cacheable" : "no-store");
    }
    // The valuation: hidden answers 200 with nothing; history and evidence
    // behind the switch answer 404 so an old link cannot read around it. The report's prose is applied in the reader's
    // language per version; its figures, ids and quoted excerpts stay as written.
    case "valuation": {
      const ticker = route.ticker.trim().toUpperCase();
      const off = await hidden("valuation");
      if (route.list || route.versionId) {
        if (off) return errorResponse("ROUTE_NOT_FOUND", "No such resource.");
        const store = new ValuationStore(database);
        if (route.list) {
          const before = url.searchParams.get("before") ?? undefined, limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 20) || 20, 1), 50);
          const items = await store.versions(ticker, limit, before);
          return dataResponse(request, { schemaVersion: "valuation-versions.v1", ticker, items, nextCursor: items.length === limit ? items[items.length - 1]!.versionId : null }, "no-store");
        }
        if (route.evidenceId) {
          const evidence = await store.evidence(ticker, route.versionId!, route.evidenceId);
          return evidence ? dataResponse(request, { schemaVersion: "valuation-evidence.v1", ticker, evidence }, "cacheable") : errorResponse("ROUTE_NOT_FOUND", "No such resource.");
        }
        const report = await store.version(ticker, route.versionId!);
        return report ? dataResponse(request, { schemaVersion: "valuation-version.v1", ticker, report: await translated("valuation", report, report.versionId), researchStatus: (await companyResearchDependencyStatus(env as unknown as ArtifactStoreEnv, `valuation:${ticker}:${report.versionId}`)).status }, "no-store") : errorResponse("ROUTE_NOT_FOUND", "No such resource.");
      }
      const payload = await readValuationResponse(database, ticker, { hidden: off, researchEnv: env as unknown as ArtifactStoreEnv });
      if (payload.report) payload.report = await translated("valuation", payload.report, payload.report.versionId);
      return dataResponse(request, payload, payload.availability === "ready" ? "cacheable" : "no-store");
    }
    case "market-daily": {
      const ticker = route.ticker.trim().toUpperCase();
      const payload = await readYahooDailyBars(ticker);
      return payload ? dataResponse(request, payload, "no-store") : errorResponse("STORAGE_UNAVAILABLE", "Daily market prices are temporarily unavailable.");
    }
  }
}

function matchRoute(pathname: string): RouteMatch | null {
  const research = /^\/api\/v1\/research(?:\/([^/]+))?\/?$/.exec(pathname);
  if (research) {
    const reportId = research[1] ? safeDecode(research[1]) : undefined;
    return reportId === null || (reportId !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(reportId)) ? null : { kind: "public-research", reportId };
  }
  if (/^\/api\/v1\/home\/?$/.test(pathname)) return { kind: "home" };
  const preview = /^\/api\/v1\/artifact-preview\/([A-Za-z0-9_.-]{20,1000})\/?$/.exec(pathname);
  if (preview) return { kind: "artifact-preview", token: preview[1]! };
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
  if(resource === "business-flow") return {kind:"business-flow",ticker};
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

/**
 * Query failures are translated, never forwarded. A validation error carries the code it declared;
 * anything else is a storage or runtime failure and becomes a 503 with no detail attached — a D1
 * message can name internal identifiers and has no place in a response body.
 */
function describeFailure(error: unknown): [AnalysisErrorCode, string] {
  if (error instanceof AnalysisRequestError) return [error.code, error.message];
  return ["STORAGE_UNAVAILABLE", "The analysis store is temporarily unavailable."];
}
