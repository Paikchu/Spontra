import {
  priceImpactOf,
  readPriceGuide,
  readValuationPublication,
  readValuationResponse,
  ValuationStore,
  type ValuationEvidence,
  type ValuationPublication,
  type ValuationResponse,
} from "../../../agents/company/valuation/index.ts";
import { companyResearchDependencyStatus, type PublicResearchEnv } from "../../../agents/market/shared/index.ts";
import { readYahooDailyBars } from "../../../foundation/financials/market/yahoo.ts";
import type { LiveMarketDaily } from "../../../foundation/financials/market-daily-contract.ts";
import type { Layer } from "../../../foundation/policy/features-contract.ts";
import type { Locale } from "../../../lib/locale.ts";
import type { InterfaceReadEnv, InterfaceResult } from "../../types.ts";
import { isFeatureHidden, requireTicker, resolveCompanyLayers, translateResource } from "../access.ts";

export async function getRawValuation(
  env: InterfaceReadEnv,
  rawTicker: string,
  locale: Locale | null,
  opts: { list?: boolean; versionId?: string; evidenceId?: string; before?: string; limit?: number; layers?: Record<Layer, boolean> } = {},
): Promise<InterfaceResult<Record<string, unknown>> | null> {
  const database = env.DB!;
  const ticker = requireTicker(rawTicker);
  const layers = opts.layers ?? await resolveCompanyLayers(database, ticker);
  if (!layers.map) return null;
  const off = await isFeatureHidden(database, ticker, layers, "valuation", rawTicker);

  if (opts.list || opts.versionId) {
    if (off) return null;
    const store = new ValuationStore(database);
    if (opts.list) {
      const limit = Math.min(Math.max(opts.limit ?? 20, 1), 50);
      const items = await store.versions(ticker, limit, opts.before);
      return {
        payload: {
          schemaVersion: "valuation-versions.v1",
          ticker,
          items,
          nextCursor: items.length === limit ? items[items.length - 1]!.versionId : null,
        },
        cachePolicy: "cacheable",
      };
    }
    if (opts.evidenceId) {
      const evidence: ValuationEvidence | null = await store.evidence(ticker, opts.versionId!, opts.evidenceId);
      if (!evidence) return null;
      return {
        payload: { schemaVersion: "valuation-evidence.v1", ticker, evidence },
        cachePolicy: "cacheable",
      };
    }
    const report = await store.version(ticker, opts.versionId!);
    if (!report) return null;
    const translated = await translateResource(database, locale, "valuation", rawTicker, report, report.versionId);
    const researchStatus = (await companyResearchDependencyStatus(env as unknown as PublicResearchEnv, `valuation:${ticker}:${report.versionId}`)).status;
    return {
      payload: { schemaVersion: "valuation-version.v1", ticker, report: translated, researchStatus },
      cachePolicy: "no-store",
    };
  }

  const payload: ValuationResponse = await readValuationResponse(database, ticker, {
    hidden: off,
    researchEnv: env as unknown as PublicResearchEnv,
  });
  if (payload.report) {
    payload.report = await translateResource(database, locale, "valuation", rawTicker, payload.report, payload.report.versionId);
  }
  return {
    payload: payload as unknown as Record<string, unknown>,
    cachePolicy: payload.availability === "ready" ? "cacheable" : "no-store",
  };
}

export async function getPublicValuation(
  env: InterfaceReadEnv,
  ticker: string,
  subpath: string,
  params: URLSearchParams,
  locale: Locale | null,
  layers?: Record<Layer, boolean>,
): Promise<InterfaceResult<Record<string, unknown>> | null> {
  const isList = subpath === "/valuation/versions";
  const versionMatch = /^\/valuation\/versions\/([0-9a-f]{8,64})(?:\/evidence\/(e[0-9a-f]{6,20}))?$/.exec(subpath);
  const raw = await getRawValuation(env, ticker, locale, {
    list: isList,
    versionId: versionMatch?.[1],
    evidenceId: versionMatch?.[2],
    before: params.get("before") ?? undefined,
    limit: params.has("limit") ? Number(params.get("limit")) : undefined,
    layers,
  });
  if (!raw) return null;
  const body = raw.payload;

  if (subpath === "/valuation") {
    if (body.schemaVersion !== "valuation-response.v1" || typeof body.availability !== "string") return null;
    const report = readValuationPublication(body.report, ticker);
    const priceGuide = readPriceGuide(body.priceGuide);
    const researchStatus = body.researchStatus === "valid"
      ? "valid"
      : body.researchStatus === "review_required"
        ? "review_required"
        : "unavailable";
    return {
      payload: {
        schemaVersion: "valuation-response.v1",
        ticker,
        availability: report
          ? body.availability
          : body.availability === "ready" || body.availability === "insufficient"
            ? "preparing"
            : body.availability,
        report,
        priceGuide,
        priceImpact: report
          ? priceImpactOf(report, {
              latestQuote: priceGuide?.quote,
              outdated: body.outdated === true,
              dependencyStatus: researchStatus,
            })
          : undefined,
        researchStatus,
        latestAttempt: body.latestAttempt ?? null,
        outdated: body.outdated === true,
        versions: Array.isArray(body.versions) ? body.versions.slice(0, 50) : [],
      },
      cachePolicy: body.availability === "ready" ? "cacheable" : "no-store",
    };
  }

  if (isList) {
    return body.schemaVersion === "valuation-versions.v1"
      ? {
          payload: {
            schemaVersion: "valuation-versions.v1",
            ticker,
            items: Array.isArray(body.items) ? body.items.slice(0, 50) : [],
            nextCursor: typeof body.nextCursor === "string" ? body.nextCursor : null,
          },
          cachePolicy: "cacheable",
        }
      : null;
  }

  if (subpath.includes("/evidence/")) {
    return body.schemaVersion === "valuation-evidence.v1" && body.evidence && typeof body.evidence === "object"
      ? { payload: { schemaVersion: "valuation-evidence.v1", ticker, evidence: body.evidence }, cachePolicy: "cacheable" }
      : null;
  }

  const report: ValuationPublication | null = readValuationPublication(body.report, ticker);
  return report
    ? {
        payload: {
          schemaVersion: "valuation-version.v1",
          ticker,
          report,
          researchStatus: body.researchStatus === "valid"
            ? "valid"
            : body.researchStatus === "review_required"
              ? "review_required"
              : "unavailable",
        },
        cachePolicy: "cacheable",
      }
    : null;
}

export async function getMarketDaily(rawTicker: string): Promise<LiveMarketDaily | null> {
  const ticker = requireTicker(rawTicker);
  return readYahooDailyBars(ticker);
}
