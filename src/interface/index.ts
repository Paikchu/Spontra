import type { PublicResearchType } from "../agents/market/shared/index.ts";
import type { Locale } from "../lib/locale.ts";
import { getPublicCapitalStructure, getPublicCompanyFlowAndBusiness, getRawBusinessMap, getRawBusinessMapVersions } from "./services/company/business.ts";
import { getPublicEvents, getPublicFilingDetail, getPublicFilingDigests } from "./services/company/earnings.ts";
import { getCompanyRevisions } from "./services/company/revisions.ts";
import { getMarketDaily, getPublicValuation } from "./services/company/valuation.ts";
import { getHomeDigest, getPublicHomeDigest } from "./services/home.ts";
import { getPublicCapitalFlowSeries, getPublicCapitalFlowStage, type CapitalFlowSeriesRange } from "./services/market/capital-flow.ts";
import { getPublicMacroSeries, getPublicMacroStage, getPublicMacroValuationPack, type MacroSeriesRange } from "./services/market/macro.ts";
import { getMarketResearch, listMarketResearch } from "./services/market/research.ts";
import { getArtifactPreview } from "./services/preview.ts";
import { readUserProfile, updateUserDisplayName, updateUserWatchlist } from "./services/user/profile.ts";
import type { InterfaceReadEnv } from "./types.ts";

export { handlePublicGatewayRequest as handlePublicInterfaceRequest, handlePublicGatewayRequest, isPublicSitePath as isPublicInterfacePath, isPublicSitePath } from "./http/public-gateway.ts";
export { handleMapRead } from "./http/map-reads-adapter.ts";
export { handleProfileRequest as handleProfileInterfaceRequest, handleProfileRequest } from "./http/profile-router.ts";
export { readHomeDigest } from "./support/home-digest.ts";
export type { AnalysisReadEnv, InterfaceReadEnv, InterfaceResult, ReadCachePolicy, SiteContext, SiteEnv } from "./types.ts";

export function createSpontraInterface(env: InterfaceReadEnv) {
  const requireDb = () => {
    if (!env.DB) throw new Error("The analysis store is not available on this deployment.");
    return env.DB;
  };
  return {
    home: {
      getRaw: (locale: Locale | null = null) => getHomeDigest(requireDb(), locale),
      getPublic: (locale: Locale | null = null) => getPublicHomeDigest(requireDb(), locale),
    },
    company: {
      business: {
        getPublication: (ticker: string, locale: Locale | null = null) => getPublicCompanyFlowAndBusiness(requireDb(), ticker, locale),
        getMap: (ticker: string, target?: { version?: string; id?: string }) => getRawBusinessMap(requireDb(), ticker, target),
        listMapVersions: (ticker: string) => getRawBusinessMapVersions(requireDb(), ticker),
        getCapital: (ticker: string) => getPublicCapitalStructure(requireDb(), ticker),
      },
      valuation: {
        get: (ticker: string, subpath: string, params: URLSearchParams, locale: Locale | null = null) => getPublicValuation(env, ticker, subpath, params, locale),
        getMarketDaily: (ticker: string) => getMarketDaily(ticker),
      },
      earnings: {
        listFilings: (ticker: string, locale: Locale | null = null) => getPublicFilingDigests(requireDb(), ticker, locale),
        getFilingDetail: (ticker: string, accession: string, locale: Locale | null = null, options?: Parameters<typeof getPublicFilingDetail>[4]) =>
          getPublicFilingDetail(env, ticker, accession, locale, options),
        getEvents: (ticker: string, locale: Locale | null = null) => getPublicEvents(requireDb(), ticker, locale),
      },
      revisions: {
        get: (ticker: string) => getCompanyRevisions(requireDb(), ticker),
      },
    },
    market: {
      list: (filter?: { type?: PublicResearchType; industryId?: string; includeCapitalFlow?: boolean; allVersions?: boolean }) => listMarketResearch(env, filter),
      get: (reportId: string, options?: { type?: PublicResearchType; version?: string }) => getMarketResearch(env, reportId, options),
      capitalFlow: {
        getStage: (locale: Locale | null = null, target?: { reportId?: string; version?: string }) => getPublicCapitalFlowStage(env, locale, target),
        getSeries: (seriesId: string, range?: CapitalFlowSeriesRange) => getPublicCapitalFlowSeries(env, seriesId, range),
      },
      macro: {
        getStage: (locale: Locale | null = null, target?: { reportId?: string; version?: string }) => getPublicMacroStage(env, locale, target),
        getSeries: (seriesId: string, range?: MacroSeriesRange) => getPublicMacroSeries(env, seriesId, range),
        getValuationPack: () => getPublicMacroValuationPack(env),
      },
    },
    user: {
      profile: {
        read: (identity: Parameters<typeof readUserProfile>[1]) => readUserProfile(requireDb(), identity),
        updateDisplayName: (identity: Parameters<typeof updateUserDisplayName>[1], displayName: string) => updateUserDisplayName(requireDb(), identity, displayName),
        updateWatchlist: (identity: Parameters<typeof updateUserWatchlist>[1], ticker: string, action: "add" | "remove") => updateUserWatchlist(requireDb(), identity, ticker, action),
      },
    },
    preview: {
      get: (token: string) => getArtifactPreview(env, token),
    },
  };
}
