import { LAYERS, type Layer } from "../../../foundation/policy/features-contract.ts";
import type { RevisionsResponse } from "../../../foundation/publishing/revisions-contract.ts";
import { readRevisions } from "../../../pipeline/revisions.ts";
import { requireTicker, resolveCompanyLayers } from "../access.ts";

export async function getCompanyRevisions(database: D1Database, rawTicker: string): Promise<RevisionsResponse> {
  const ticker = requireTicker(rawTicker).trim().toUpperCase();
  const [revisions, currentLayers] = await Promise.all([
    readRevisions(database, ticker),
    resolveCompanyLayers(database, ticker),
  ]);
  const config = `${LAYERS.map((layer: Layer) => (currentLayers[layer] ? "1" : "0")).join("")}-0`;
  return { schemaVersion: "revisions.v1", ticker, revisions, config };
}
