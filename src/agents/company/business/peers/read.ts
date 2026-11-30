import type { PeersResponse } from "../peers-contract.ts";
import { readPeersPublication } from "../peers-runtime.ts";
import { D1CacheStore } from "../../../../foundation/storage/sec-cache.ts";

/** One global record: a per-company key would go stale, because events route by their own ticker. */
export const PEERS_CACHE_KEY = "peers:v1";

/** The stored projection, re-validated and never repaired; "preparing" until the peers task has published once. */
export async function readPeersResponse(db: D1Database): Promise<PeersResponse> {
  const stored = await new D1CacheStore(db).getCache<unknown>(PEERS_CACHE_KEY);
  const peers = stored ? readPeersPublication(stored.payload) : null;
  return { schemaVersion: "peers-response.v1", status: peers ? "ready" : "preparing", peers };
}
