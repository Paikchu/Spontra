import { isLocale, type Locale } from "../../lib/locale.ts";
import type { HomeCompany, HomeDigest } from "../support/home-contract.ts";
import { readHomeDigest } from "../support/home-digest.ts";

export async function getPublicHomeDigest(database: D1Database): Promise<HomeDigest> {
  return readHomeDigest(database);
}

/** `?lang=` only. English needs no parameter. A stray or unknown parameter is refused. */
export function homeLocale(params: URLSearchParams): Locale | null | "reject" {
  for (const key of params.keys()) if (key !== "lang") return "reject";
  const lang = params.get("lang");
  if (lang == null) return null;
  if (!isLocale(lang)) return "reject";
  return lang === "en" ? null : lang;
}

export function unavailableHome(now = new Date().toISOString()): HomeDigest {
  return {
    schemaVersion: "home-digest.v1",
    status: "unavailable",
    generatedAt: now,
    coverage: { count: 0, lastUpdatedAt: null },
    companies: [] as HomeCompany[],
  };
}
