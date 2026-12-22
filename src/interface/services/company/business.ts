import {
  listBusinessMapVersions,
  readBusinessMapDirectory,
  readBusinessMapDirectoryVersion,
  readBusinessMapDocument,
  type BusinessMapDirectory,
  type BusinessMapDocument,
  type BusinessMapVersionsResponse,
} from "../../../agents/company/business/index.ts";
import { readFiscalFocus, stampFlow, stampHistory } from "../../../agents/company/earnings/index.ts";
import type { CompleteFlowPublication } from "../../../foundation/financials/complete-business-flow-contract.ts";
import { readMapDerived } from "../../../foundation/financials/data/derived.ts";
import { readCompletePublicationForTicker } from "../../../foundation/financials/data/publication.ts";
import { checkCompleteFlow, newestPair } from "../../../foundation/financials/runtime/completeness.ts";
import { readHistory } from "../../../foundation/financials/runtime/history.ts";
import { readReportHistory } from "../../../foundation/financials/runtime/report-history.ts";
import { publicFlowSchema } from "../../../foundation/financials/runtime/schema.ts";
import { shownLayers } from "../../../foundation/policy/feature-settings.ts";
import { LAYERS, type Layer } from "../../../foundation/policy/features-contract.ts";
import type { Locale } from "../../../lib/locale.ts";
import { requireTicker, translateResource } from "../access.ts";

function publicLayers(value: unknown): Record<Layer, boolean> | null {
  if (!value || typeof value !== "object") return null;
  const layers = value as Record<string, unknown>;
  return LAYERS.every(layer => typeof layers[layer] === "boolean")
    ? Object.fromEntries(LAYERS.map(layer => [layer, layers[layer]])) as Record<Layer, boolean>
    : null;
}

function publicIssuer(value: unknown): CompleteFlowPublication["issuer"] | null {
  if (!value || typeof value !== "object") return null;
  const { fiscalYearEndMonth: month, name, annualForm: form } = value as { fiscalYearEndMonth?: unknown; name?: unknown; annualForm?: unknown };
  return {
    fiscalYearEndMonth: typeof month === "number" && Number.isInteger(month) && month >= 1 && month <= 12 ? month : null,
    name: typeof name === "string" && name.trim() ? name.trim().slice(0, 120) : null,
    annualForm: typeof form === "string" && /^(?:10-K|20-F|40-F)$/.test(form) ? form : null,
  };
}

export async function getRawBusinessMap(
  database: D1Database,
  rawTicker: string,
  target?: { version?: string; id?: string },
  resolvedLayers?: Record<Layer, boolean>,
): Promise<BusinessMapDirectory | BusinessMapDocument | null> {
  const ticker = requireTicker(rawTicker);
  const layers = resolvedLayers ?? await shownLayers(database, ticker);
  if (!layers.map || !layers.tree) return null;
  if (target?.version && target?.id) {
    return readBusinessMapDocument(database, ticker, target.version, target.id);
  }
  if (target?.version) {
    return readBusinessMapDirectoryVersion(database, ticker, target.version);
  }
  return readBusinessMapDirectory(database, ticker);
}

export async function getRawBusinessMapVersions(
  database: D1Database,
  rawTicker: string,
  resolvedLayers?: Record<Layer, boolean>,
): Promise<BusinessMapVersionsResponse | null> {
  const ticker = requireTicker(rawTicker);
  const layers = resolvedLayers ?? await shownLayers(database, ticker);
  if (!layers.map || !layers.tree) return null;
  return listBusinessMapVersions(database, ticker);
}

export async function getPublicCompanyFlowAndBusiness(
  database: D1Database,
  rawTicker: string,
  locale: Locale | null,
  resolvedLayers?: Record<Layer, boolean>,
): Promise<{
  payload: CompleteFlowPublication;
  cacheable: boolean;
}> {
  const ticker = requireTicker(rawTicker);
  const layersResolved = resolvedLayers ?? await shownLayers(database, ticker);
  let publication: CompleteFlowPublication;
  if (!layersResolved.map) {
    publication = {
      schemaVersion: "complete-business-flow.v1",
      status: "unavailable",
      flow: null,
      reasons: ["DATA_POLICY_DENIED"],
      outdated: false,
      lastAttemptAt: null,
      layers: layersResolved,
    };
  } else {
    publication = await readCompletePublicationForTicker(database, rawTicker);
    publication.layers = layersResolved;
    if (publication.flow) publication.reports = (await readMapDerived(database, publication.flow))?.reports ?? publication.flow;
    if (publication.flow) {
      const flow = await translateResource(database, locale, "flow", rawTicker, { flow: publication.flow, reports: publication.reports ?? null });
      publication.flow = flow.flow;
      publication.reports = flow.reports;
    }
    const focus = await readFiscalFocus(database, rawTicker);
    if (publication.flow) publication.flow = stampFlow(publication.flow, focus);
    if (publication.reports) publication.reports = stampFlow(publication.reports, focus);
    if (publication.history) publication.history = stampHistory(publication.history, focus);
    publication.issuer = focus.issuers.get(rawTicker.trim().toUpperCase()) ?? { fiscalYearEndMonth: null, name: null, annualForm: null };
  }
  const issuer = publicIssuer(publication.issuer);
  const layers = publicLayers(publication.layers);

  let normalizedFlow: CompleteFlowPublication;
  if (publication.status !== "ready") {
    normalizedFlow = {
      schemaVersion: publication.schemaVersion,
      status: publication.status,
      flow: null,
      reasons: publication.reasons,
      outdated: false,
      lastAttemptAt: publication.lastAttemptAt,
      ...(layers ? { layers } : {}),
      ...(issuer ? { issuer } : {}),
    };
  } else {
    const parsedFlow = publicFlowSchema.safeParse(publication.flow);
    const selected = parsedFlow.success && parsedFlow.data.ticker === ticker && parsedFlow.data.quarters.length
      ? parsedFlow.data
      : { schemaVersion: "business-flow.v1" as const, ticker, fetchedAt: null, quarters: [] };
    const flow = newestPair(selected);
    const check = checkCompleteFlow(flow);
    normalizedFlow = {
      schemaVersion: "complete-business-flow.v1",
      status: check.complete ? "ready" : "preparing",
      flow: check.complete ? flow : null,
      reasons: check.complete && publication.outdated ? publication.reasons : check.reasons,
      outdated: check.complete && publication.outdated === true,
      lastAttemptAt: publication.lastAttemptAt ?? null,
      history: check.complete ? readHistory(publication.history, ticker) : null,
      ...(layers ? { layers } : {}),
      ...(check.complete && publication.reports ? { reports: readReportHistory(publication.reports, ticker) } : {}),
      ...(issuer ? { issuer } : {}),
    };
  }

  return {
    payload: normalizedFlow,
    cacheable: normalizedFlow.status === "ready",
  };
}
