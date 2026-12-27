import type { AnalysisEnv } from "../../operations.ts";
import { edgarListingsFor, type EdgarListings, type GatewayOptions } from "./gateway.ts";

export type { EdgarListings, GatewayOptions } from "./gateway.ts";
export { archivingReader, readArchivedDocument, type ArchiveEnv } from "./archive.ts";
export { boundedEdgarFetch, SecHttpError, materialEdgarReader, type MaterialEdgarReader } from "./gateway.ts";

export function edgarListings(env: Pick<AnalysisEnv, "SEC_USER_AGENT">, options: GatewayOptions = {}): EdgarListings {
  return edgarListingsFor(env.SEC_USER_AGENT, { delayMs: 200, ...options });
}
