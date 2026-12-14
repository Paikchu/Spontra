import {
  listBusinessMapVersions,
  readBusinessMapDirectory,
  readBusinessMapDirectoryVersion,
  readBusinessMapDocument,
  readBusinessTree,
  readBusinessTreeResponse,
  type BusinessMapDirectory,
  type BusinessMapDocument,
  type BusinessMapVersionsResponse,
  type BusinessTree,
  type BusinessTreeResponse,
} from "../../../agents/company/business/index.ts";
import { readFiscalFocus, stampFlow, stampHistory } from "../../../agents/company/earnings/index.ts";
import type { PublicCapitalStructure } from "../../../foundation/financials/capital-structure-contract.ts";
import type { CompleteFlowPublication } from "../../../foundation/financials/complete-business-flow-contract.ts";
import { readMapDerived } from "../../../foundation/financials/data/derived.ts";
import { readCompletePublicationForTicker } from "../../../foundation/financials/data/publication.ts";
import { readCapitalStructure } from "../../../foundation/financials/runtime/capital-structure.ts";
import { checkCompleteFlow, newestPair } from "../../../foundation/financials/runtime/completeness.ts";
import { readHistory } from "../../../foundation/financials/runtime/history.ts";
import { readReportHistory } from "../../../foundation/financials/runtime/report-history.ts";
import { publicFlowSchema } from "../../../foundation/financials/runtime/schema.ts";
import { LAYERS, type Layer } from "../../../foundation/policy/features-contract.ts";
import type { Locale } from "../../../lib/locale.ts";
import type { InterfaceResult } from "../../types.ts";
import { isFeatureHidden, requireTicker, resolveCompanyLayers, translateResource } from "../access.ts";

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
  const layers = resolvedLayers ?? await resolveCompanyLayers(database, ticker);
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
  const layers = resolvedLayers ?? await resolveCompanyLayers(database, ticker);
  if (!layers.map || !layers.tree) return null;
  return listBusinessMapVersions(database, ticker);
}

async function getRawBusinessFlow(
  database: D1Database,
  rawTicker: string,
  locale: Locale | null,
  resolvedLayers?: Record<Layer, boolean>,
): Promise<InterfaceResult<CompleteFlowPublication>> {
  const ticker = requireTicker(rawTicker);
  const layers = resolvedLayers ?? await resolveCompanyLayers(database, ticker);
  if (!layers.map) {
    return {
      payload: {
        schemaVersion: "complete-business-flow.v1",
        status: "unavailable",
        flow: null,
        reasons: ["DATA_POLICY_DENIED"],
        outdated: false,
        lastAttemptAt: null,
        layers,
      },
      cachePolicy: "no-store",
    };
  }
  const payload = await readCompletePublicationForTicker(database, rawTicker);
  payload.layers = layers;
  if (payload.flow) payload.reports = (await readMapDerived(database, payload.flow))?.reports ?? payload.flow;
  if (payload.flow) {
    const flow = await translateResource(database, locale, "flow", rawTicker, { flow: payload.flow, reports: payload.reports ?? null });
    payload.flow = flow.flow;
    payload.reports = flow.reports;
  }
  const focus = await readFiscalFocus(database, rawTicker);
  if (payload.flow) payload.flow = stampFlow(payload.flow, focus);
  if (payload.reports) payload.reports = stampFlow(payload.reports, focus);
  if (payload.history) payload.history = stampHistory(payload.history, focus);
  payload.issuer = focus.issuers.get(rawTicker.trim().toUpperCase()) ?? { fiscalYearEndMonth: null, name: null, annualForm: null };
  return {
    payload,
    cachePolicy: payload.status === "ready" ? "cacheable" : "no-store",
  };
}

async function getRawBusinessTree(
  database: D1Database,
  rawTicker: string,
  locale: Locale | null,
  resolvedLayers?: Record<Layer, boolean>,
): Promise<InterfaceResult<BusinessTreeResponse>> {
  const ticker = requireTicker(rawTicker);
  const layers = resolvedLayers ?? await resolveCompanyLayers(database, ticker);
  const hidden = await isFeatureHidden(database, ticker, layers, "tree", rawTicker);
  const payload = await readBusinessTreeResponse(database, rawTicker, { hidden });
  payload.tree = await translateResource(database, locale, "tree", rawTicker, payload.tree);
  return {
    payload,
    cachePolicy: payload.status === "ready" ? "cacheable" : "no-store",
  };
}

export async function getPublicCapitalStructure(
  database: D1Database,
  ticker: string,
  resolvedLayers?: Record<Layer, boolean>,
): Promise<PublicCapitalStructure | null> {
  try {
    const layers = resolvedLayers ?? await resolveCompanyLayers(database, ticker);
    if (!layers.map) return null;
    const publication = await readCompletePublicationForTicker(database, ticker);
    const rawCapital = publication.flow ? (await readMapDerived(database, publication.flow))?.capital ?? null : null;
    return rawCapital ? readCapitalStructure(rawCapital, ticker) : null;
  } catch {
    return null;
  }
}

export async function getPublicCompanyFlowAndBusiness(
  database: D1Database,
  ticker: string,
  locale: Locale | null,
  resolvedLayers?: Record<Layer, boolean>,
): Promise<{
  payload: CompleteFlowPublication & { tree: BusinessTree | null };
  cacheable: boolean;
}> {
  const layersResolved = resolvedLayers ?? await resolveCompanyLayers(database, requireTicker(ticker));
  const { payload: publication } = await getRawBusinessFlow(database, ticker, locale, layersResolved);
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

  let tree: BusinessTree | null = null;
  let supplementalFailed = false;

  if (normalizedFlow.layers?.tree !== false && normalizedFlow.layers?.map !== false) {
    try {
      const treeResult = await getRawBusinessTree(database, ticker, locale, layersResolved);
      tree = treeResult.payload.status === "ready"
        ? readBusinessTree(treeResult.payload.tree, ticker)
        : null;
    } catch {
      supplementalFailed = true;
    }
  }

  return {
    payload: { ...normalizedFlow, tree },
    cacheable: normalizedFlow.status === "ready" && !supplementalFailed,
  };
}
