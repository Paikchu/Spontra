import { LAYERS, type Layer } from "../../../foundation/policy/features-contract.ts";
import type { RevisionsResponse } from "../../../foundation/publishing/revisions-contract.ts";
import { readRevisions } from "../../../pipeline/revisions.ts";
import { shownLayers } from "../../../foundation/policy/feature-settings.ts";
import { requireTicker } from "../access.ts";

export async function getCompanyRevisions(database: D1Database, rawTicker: string): Promise<RevisionsResponse> {
  const ticker = requireTicker(rawTicker).trim().toUpperCase();
  const [revisions, currentLayers] = await Promise.all([
    readRevisions(database, ticker),
    shownLayers(database, ticker),
  ]);
  // Dropping the legacy suffix makes installed readers refresh their cached
  // display once. This does not create a publication or change any layer.
  const config = LAYERS.map((layer: Layer) => (currentLayers[layer] ? "1" : "0")).join("");
  return { schemaVersion: "revisions.v1", ticker, revisions, config };
}
