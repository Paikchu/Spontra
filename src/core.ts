import { aiIsEnabled, dataTickers, tickerList } from "./foundation/financials/runtime/policy.ts";

export type SecCronEnv = {
  SEC_DATA_TICKERS?: string;
  SEC_DATA_COLLECTION_ENABLED?: string;
  SEC_AI_TICKERS?: string;
  SEC_AI_ENABLED?: string;
  REPORT_ADMIN_PASSWORD?: string;
  DB?: D1Database;
};

export function trackedTickersFor(env: Pick<SecCronEnv, "SEC_AI_TICKERS" | "SEC_AI_ENABLED">): string[] {
  return aiIsEnabled(env) ? tickerList(env.SEC_AI_TICKERS) : [];
}

export function dataTickersFor(env: Pick<SecCronEnv, "SEC_DATA_TICKERS">): string[] {
  return [...dataTickers(env)].sort();
}

export function requireDb(env: Pick<SecCronEnv, "DB">): D1Database {
  if (!env.DB) throw new Error("SEC pipeline D1 binding is not configured");
  return env.DB;
}
