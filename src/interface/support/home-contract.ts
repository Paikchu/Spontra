import type { FiscalPeriodFields } from "../../lib/period.ts";

/**
 * The public homepage digest: one read for every covered company.
 * Amounts are decimal strings in the filing currency (value × scale). Missing figures stay null.
 */

export type HomeDigestStatus = "ready" | "partial" | "unavailable";
export type HomeCompanyStatus = "ready" | "preparing" | "partial";

export type HomeRevenue = {
  value: string;
  currency: string;
};

export type HomeCompany = {
  ticker: string;
  name: string;
  nameZh: string | null;
  aliases: string[];
  status: HomeCompanyStatus;
  latestPeriod: ({
    periodEnd: string;
    periodStart: string | null;
    fiscalLabel: string;
    calendarLabel: string;
    filedAt: string | null;
  } & FiscalPeriodFields) | null;
  revenue: HomeRevenue | null;
};

export type HomeDigest = {
  schemaVersion: "home-digest.v1";
  status: HomeDigestStatus;
  generatedAt: string;
  coverage: { count: number; lastUpdatedAt: string | null };
  companies: HomeCompany[];
};
