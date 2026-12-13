import { effectiveProviderFor, modelFor, reasoningFor } from "../../../../ai/config.ts";
import { treeLibrary } from "../tree/source.ts";
import type { BusinessExplainerResponse } from "../explainer-contract.ts";
import type { PublicBusinessFlow } from "../../../../foundation/financials/business-flow-contract.ts";
import { isGeographicSegmentPartition } from "../tree/workflow.ts";
import { readBusinessExplainer } from "../explainer-runtime.ts";
import { issuerNames } from "../tree-runtime.ts";
import { sha256 } from "../../../../lib/sha256.ts";
import { companyName } from "../../../../lib/catalog/issuer-directory.ts";
import { assertFeatureTicker, requireDb } from "../../../../core.ts";
import { readCompletePublicationForTicker } from "../../../../foundation/financials/data/publication.ts";
import { callWorkerSecModel, type AnalysisEnv } from "../../../../operations.ts";
import { AnalysisRequestError } from "../../../../lib/errors.ts";
import { researchSearch } from "../../../../ai/web-search/research-search.ts";
import { D1CacheStore } from "../../../../foundation/storage/sec-cache.ts";
import type { WorkflowStepLike } from "../../../../lib/workflow-core.ts";
import { AiRunStore } from "../../../../ai/runs/store.ts";
import { nodeHint, runBusinessExplainer, type ExplainerNode } from "./agent.ts";
import { publicationOutboxStatements } from "../../../../foundation/publishing/publication/publish.ts";
import { TICKER_PATTERN } from "../../../../foundation/financials/runtime/policy.ts";

/** Changing the prompt or output contract regenerates every company once. */
export const BUSINESS_EXPLAINER_VERSION = "business-explainer.sections.v5";
export const businessExplainerCacheKey = (ticker: string) => `business-explainer:v1:${ticker}`;
export type BusinessExplainerParams = { ticker: string; fingerprint: string };

/** Every business the newest operating quarter discloses, in any non-geographic, non-customer partition. */
export function explainerNodes(flow: PublicBusinessFlow | null): ExplainerNode[] {
  const sortedQuarters = [...flow?.quarters ?? []].sort((a, b) => b.periodEnd.localeCompare(a.periodEnd));
  const quarter =
    sortedQuarters.find(
      q => q.segments.length > 0 && !isGeographicSegmentPartition(q.segments),
    ) ?? sortedQuarters[0];
  if (!quarter) return [];
  const nodes = new Map<string, ExplainerNode>();
  const add = (nodeId: string, name: string, parentId: string | null) => {
    if (!nodes.has(nodeId)) nodes.set(nodeId, { nodeId, name, parentId, hint: nodeHint(nodeId, name) });
  };
  for (const segment of quarter.segments) {
    add(segment.id, segment.name, null);
    for (const child of segment.children ?? []) add(child.id, child.name, segment.id);
  }
  for (const breakdown of quarter.revenueBreakdowns ?? []) {
    if (breakdown.kind === "geography" || breakdown.kind === "customer") continue;
    for (const node of breakdown.nodes) add(node.id, node.name, node.parentId);
  }
  return [...nodes.values()].slice(0, 24);
}

export async function explainerFingerprint(ticker: string, nodes: ExplainerNode[]): Promise<string> {
  return sha256(JSON.stringify({ version: BUSINESS_EXPLAINER_VERSION, ticker, nodes: nodes.map(n => [n.nodeId, n.name, n.parentId]).sort() }));
}

async function readInput(env: AnalysisEnv, ticker: string) {
  const publication = await readCompletePublicationForTicker(requireDb(env), ticker);
  const flow = publication.status === "ready" ? publication.flow : null;
  const nodes = explainerNodes(flow);
  const newest = [...flow?.quarters ?? []].sort((a, b) => b.periodEnd.localeCompare(a.periodEnd))[0];
  const filings = (newest?.sources ?? []).map(s => ({ url: s.url, title: s.title, publishedAt: s.publishedAt ?? null }));
  return { nodes, filings, fingerprint: nodes.length ? await explainerFingerprint(ticker, nodes) : null };
}

/** The business list a run would explain now; null when the company has no complete report yet. */
export async function businessExplainerFingerprint(env: AnalysisEnv, ticker: string): Promise<string | null> {
  return (await readInput(env, ticker)).fingerprint;
}

export async function executeBusinessExplainerWorkflow(params: BusinessExplainerParams, step: WorkflowStepLike, env: AnalysisEnv, fetcher: typeof fetch = fetch, runId?: string) {
  assertFeatureTicker(env, "tree", params.ticker);
  const modelVersion = modelFor(env, "explainer");
  const now = await step.do("explainer-time", async () => new Date().toISOString());
  const input = await step.do("explainer-input", () => readInput(env, params.ticker));
  // The business list changed after scheduling; the next sweep starts a run for the new list.
  if (input.fingerprint !== params.fingerprint) return { status: "superseded" };
  const explainer = await runBusinessExplainer({
    ticker: params.ticker, companyName: issuerNames(await companyName(requireDb(env), params.ticker) ?? params.ticker)[0]!, nodes: input.nodes,
    filings: input.filings, search: researchSearch(env), modelVersion, fingerprint: params.fingerprint, now,
    filingLibrary: treeLibrary(env, params.ticker, input.filings, { pinKey: runId ?? params.fingerprint }),
    model: (stage, system, payload) => callWorkerSecModel(env, fetcher, stage, system, payload, modelVersion, 5 * 60_000, { providerId: effectiveProviderFor(env, "explainer"), reasoning: reasoningFor(env, "explainer"), ticker: params.ticker, runId }),
    stage: (name, callback) => step.do(`explainer-${name}`, callback),
  });
  if (!readBusinessExplainer(explainer, params.ticker)) throw new Error("Business explainer failed its public contract.");
  await step.do("explainer-publish", async () => {
    const db = requireDb(env);
    // The publication and its event commit together.
    await db.batch([
      db.prepare("INSERT INTO sec_cache (cache_key, payload, fetched_at) VALUES (?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at")
        .bind(businessExplainerCacheKey(params.ticker), JSON.stringify(explainer), now),
      ...publicationOutboxStatements(db, { type: "explainer.published", ticker: params.ticker }, now),
    ]);
    await new AiRunStore(requireDb(env)).saveVersion("explainer", params.ticker, explainer, now);
  });
  return { status: "ready", businesses: explainer.businesses.length, sources: explainer.sources.length };
}

/** Read-only: never starts research. A stored document that fails validation reads as preparing. */
export async function readBusinessExplainerResponse(db: D1Database, rawTicker: string, options: { hidden?: boolean } = {}): Promise<BusinessExplainerResponse> {
  const ticker = rawTicker.trim().toUpperCase();
  if (!TICKER_PATTERN.test(ticker)) throw new AnalysisRequestError("INVALID_TICKER", "Invalid company ticker.");
  // The admin's display switch: hidden explanations read as hidden for readers and stay stored.
  if (options.hidden) return { schemaVersion: "business-explainer-response.v1", status: "hidden", explainer: null };
  const stored = await new D1CacheStore(db).getCache<unknown>(businessExplainerCacheKey(ticker));
  const explainer = stored ? readBusinessExplainer(stored.payload, ticker) : null;
  return { schemaVersion: "business-explainer-response.v1", status: explainer ? "ready" : "preparing", explainer };
}
