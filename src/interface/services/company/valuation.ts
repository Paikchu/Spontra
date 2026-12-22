import {
  priceImpactOf,
  readPriceGuide,
  readValuationPublication,
  readValuationResponse,
  ValuationStore,
  type ValuationPublication,
  type ValuationResponse,
} from "../../../agents/company/valuation/index.ts";
import { companyResearchDependencyStatus, type PublicResearchEnv } from "../../../agents/market/shared/index.ts";
import { readYahooDailyBars } from "../../../foundation/financials/market/yahoo.ts";
import type { LiveMarketDaily } from "../../../foundation/financials/market-daily-contract.ts";
import { shownLayers } from "../../../foundation/policy/feature-settings.ts";
import type { Layer } from "../../../foundation/policy/features-contract.ts";
import type { Locale } from "../../../lib/locale.ts";
import type { InterfaceReadEnv } from "../../types.ts";
import { requireTicker, translateResource } from "../access.ts";

export async function getPublicValuation(
  env: InterfaceReadEnv,
  rawTicker: string,
  subpath: string,
  params: URLSearchParams,
  locale: Locale | null,
  resolvedLayers?: Record<Layer, boolean>,
): Promise<{ payload: Record<string, unknown>; cacheable: boolean } | null> {
  const database = env.DB!;
  const ticker = requireTicker(rawTicker);
  const layers = resolvedLayers ?? await shownLayers(database, ticker);
  if (!layers.map) return null;
  const off = !layers.valuation;
  const isList = subpath === "/valuation/versions";
  const versionMatch = /^\/valuation\/versions\/([0-9a-f]{8,64})$/.exec(subpath);

  if (isList || versionMatch) {
    if (off) return null;
    const store = new ValuationStore(database);
    if (isList) {
      const rawLimit = params.has("limit") ? Number(params.get("limit")) : 20;
      const limit = Math.min(Math.max(rawLimit, 1), 50);
      const items = await store.versions(ticker, limit, params.get("before") ?? undefined);
      return {
        payload: {
          schemaVersion: "valuation-versions.v1",
          ticker,
          items: items.slice(0, 50),
          nextCursor: items.length === limit ? items[items.length - 1]!.versionId : null,
        },
        cacheable: true,
      };
    }
    const stored = await store.version(ticker, versionMatch![1]!);
    if (!stored) return null;
    const translated = await translateResource(database, locale, "valuation", rawTicker, stored, stored.versionId);
    const report: ValuationPublication | null = readValuationPublication(translated, ticker);
    if (!report) return null;
    const researchStatus = (await companyResearchDependencyStatus(env as unknown as PublicResearchEnv, `valuation:${ticker}:${report.versionId}`)).status;
    return {
      payload: { schemaVersion: "valuation-version.v1", ticker, report, researchStatus },
      cacheable: true,
    };
  }

  const body: ValuationResponse = await readValuationResponse(database, ticker, {
    hidden: off,
    researchEnv: env as unknown as PublicResearchEnv,
  });
  const localizedReport = body.report
    ? await translateResource(database, locale, "valuation", rawTicker, body.report, body.report.versionId)
    : null;
  const report = readValuationPublication(localizedReport, ticker);
  const priceGuide = readPriceGuide(body.priceGuide);
  const researchStatus = body.researchStatus === "valid"
    ? "valid"
    : body.researchStatus === "review_required"
      ? "review_required"
      : "unavailable";
  const availability = report
    ? body.availability
    : body.availability === "ready" || body.availability === "insufficient"
      ? "preparing"
      : body.availability;
  return {
    payload: {
      schemaVersion: "valuation-response.v1",
      ticker,
      availability,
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
    cacheable: availability === "ready",
  };
}

export async function getMarketDaily(rawTicker: string): Promise<LiveMarketDaily | null> {
  const ticker = requireTicker(rawTicker);
  return readYahooDailyBars(ticker);
}
