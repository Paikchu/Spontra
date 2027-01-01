import type { AnalysisReadEnv, MacroPushEnv } from "../operations.ts";

export type { AnalysisReadEnv };

export type InterfaceReadEnv = AnalysisReadEnv & MacroPushEnv & {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REDIRECT_URI?: string;
  AUTH_SESSION_SECRET?: string;
  AUTH_ALLOWED_EMAILS?: string;
  ADMIN_ALLOWED_EMAILS?: string;
  AUTH_ALLOW_OPEN_SIGNUP?: string;
  REPORT_ADMIN_PASSWORD?: string;
  SNAPTRADE_CLIENT_ID?: string;
  SNAPTRADE_CONSUMER_KEY?: string;
  PORTFOLIO_OWNER_EMAIL?: string;
  AI_TOOL_SETTINGS?: string;
  AI_PROVIDERS?: string;
  DEEPSEEK_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  OPENAI_API_KEY?: string;
  USER_AGENTS?: import("../agents/user/chat/index.ts").UserAgentNamespace;
  RESEARCH_AGENTS?: import("../agents/research/index.ts").ResearchAgentNamespace;
  SEC_FILINGS?: import("../operations.ts").AnalysisEnv["SEC_FILINGS"];
  PUBLIC_READ_LIMIT?: { limit(options: { key: string }): Promise<{ success: boolean }> };
};

export type SiteEnv = InterfaceReadEnv & {
  ASSETS?: { fetch(request: Request): Promise<Response> };
};

export type SiteContext = { waitUntil(promise: Promise<unknown>): void };
