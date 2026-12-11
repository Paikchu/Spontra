import type { ArtifactStoreEnv } from "../foundation/publishing/artifact/store.ts";
import type { Locale } from "../lib/locale.ts";
import type { AnalysisReadEnv } from "../operations.ts";

export type { AnalysisReadEnv };

export type InterfaceReadEnv = AnalysisReadEnv & Partial<ArtifactStoreEnv> & {
  ACCESS_TEAM_DOMAIN?: string;
  PROFILE_ACCESS_AUD?: string;
  REPORT_ADMIN_PASSWORD?: string;
  SNAPTRADE_CLIENT_ID?: string;
  SNAPTRADE_CONSUMER_KEY?: string;
  PORTFOLIO_OWNER_EMAIL?: string;
  AI_TOOL_SETTINGS?: string;
  AI_ENDPOINTS?: string;
  AI_PROVIDERS?: string;
  DEEPSEEK_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  OPENAI_API_KEY?: string;
  USER_AGENTS?: import("../agents/user/chat/index.ts").UserAgentNamespace;
};

export type SiteEnv = InterfaceReadEnv & {
  ASSETS?: { fetch(request: Request): Promise<Response> };
  PUBLIC_READ_LIMIT?: { limit(options: { key: string }): Promise<{ success: boolean }> };
  SPONTRA_ANALYSIS?: { fetch(request: Request): Promise<Response> };
};

export type SiteContext = { waitUntil(promise: Promise<unknown>): void };

export type ReadCachePolicy = "cacheable" | "no-store";

export type InterfaceResult<T> = {
  payload: T;
  cachePolicy: ReadCachePolicy;
  validatorPayload?: unknown;
};

export type ReadLocaleOptions = {
  locale: Locale | null;
};
