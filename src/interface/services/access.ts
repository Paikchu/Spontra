import type { PublicSecFiling } from "../../agents/company/earnings/index.ts";
import { normalizeTicker } from "../../foundation/financials/runtime/policy.ts";
import { featureShown, shownLayers } from "../../foundation/policy/feature-settings.ts";
import type { Feature, Layer } from "../../foundation/policy/features-contract.ts";
import { localize, type TranslatedResource } from "../../foundation/publishing/translation-runtime.ts";
import type { PublishedArtifact } from "../../foundation/publishing/artifact-contract.ts";
import type { Locale } from "../../lib/locale.ts";
import { readTranslationTable } from "../../pipeline/translation/translate.ts";
import { AnalysisRequestError } from "../support/contract-support/errors.ts";
import { readFiscalFocus } from "../support/fiscal-periods.ts";

export function requireTicker(rawTicker: string): string {
  const ticker = normalizeTicker(rawTicker);
  if (!ticker) throw new AnalysisRequestError("INVALID_TICKER", "Invalid company ticker.");
  return ticker;
}

export async function resolveCompanyLayers(database: D1Database, ticker: string): Promise<Record<Layer, boolean>> {
  return shownLayers(database, ticker);
}

export async function isFeatureHidden(
  database: D1Database,
  ticker: string,
  layers: Record<Layer, boolean>,
  feature: Feature,
  company = ticker,
): Promise<boolean> {
  return normalizeTicker(company) === ticker ? !layers[feature] : !(await featureShown(database, normalizeTicker(company), feature));
}

export async function translateResource<T>(
  database: D1Database,
  locale: Locale | null,
  resource: TranslatedResource,
  ticker: string,
  value: T,
  scope = "",
): Promise<T> {
  if (!locale || !value) return value;
  const table = await readTranslationTable(database, locale, resource, ticker.trim().toUpperCase(), scope);
  return localize(resource, value, table);
}

export async function withFilingImpactTranslations(
  database: D1Database,
  artifact: PublishedArtifact,
  locale: Locale | null,
): Promise<PublishedArtifact> {
  if (!artifact.filingImpact || locale !== "zh-CN") return artifact;
  const table = await readTranslationTable(database, locale, "filing-impact", artifact.ticker, artifact.filingImpact.resultId);
  return table ? { ...artifact, filingImpactTranslations: table } : artifact;
}

export async function readIssuerCalendar(database: D1Database, ticker: string, options: { includeNames?: boolean } = {}) {
  return (await readFiscalFocus(database, ticker, options)).issuers.get(ticker.trim().toUpperCase()) ?? {
    fiscalYearEndMonth: null,
    name: null,
    annualForm: null,
  };
}

/** A filing as the reports feature's display switch leaves it for readers: the filing itself, none of the model's writing. */
export function withoutSummary(filing: PublicSecFiling): PublicSecFiling {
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
