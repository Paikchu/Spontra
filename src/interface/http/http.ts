import {
  analysisErrorBody,
  analysisErrorStatus,
  type AnalysisErrorCode,
} from "../../lib/errors.ts";
import { sha256 as sha256Hex } from "../../lib/sha256.ts";

/**
 * Response construction for the read API. One place decides status, cache policy and validators,
 * so a handler cannot accidentally publish a different policy from the one the contract documents.
 */

/** How long a data-bearing response may be reused. Deliberately short. */
export const READ_CACHE_MAX_AGE_SECONDS = 30;

export type ReadCachePolicy = "cacheable" | "immutable" | "no-store";

export function errorResponse(code: AnalysisErrorCode, message: string, extraHeaders: HeadersInit = {}): Response {
  return new Response(JSON.stringify(analysisErrorBody(code, message)), {
    status: analysisErrorStatus(code),
    headers: {
      "content-type": "application/json; charset=utf-8",
      // An error is never a cacheable artefact. Caching a transient 503 as though it were report
      // content is exactly how an outage outlives itself.
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

/**
 * Builds a data response, with a validator derived from the entire serialized body by default.
 *
 * Deriving the ETag from the whole body rather than from a data version matters here: these
 * payloads carry run-state metadata that changes while the underlying report does not, and an
 * ETag that ignored it would let a client hold "a newer run is queued" long after the run
 * finished.
 * A caller may supply validator content to omit response-generation metadata that does not
 * change the resource's meaning; all substantive fields must remain in that content.
 *
 * Every response is `private`: the business map decides what it caches and for how long, so no
 * shared cache between the two Workers may hold a copy.
 */
export async function dataResponse(
  request: Request,
  payload: unknown,
  policy: ReadCachePolicy = "cacheable",
  validatorPayload: unknown = payload,
): Promise<Response> {
  const body = JSON.stringify(payload);
  const etag = `W/"${await sha256Hex(validatorPayload === payload ? body : JSON.stringify(validatorPayload))}"`;
  const headers: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": policy === "immutable"
      ? "private, max-age=3600, immutable"
      : policy === "cacheable"
        ? `private, max-age=${READ_CACHE_MAX_AGE_SECONDS}, must-revalidate`
        : "no-store",
    etag,
    vary: "Authorization",
  };
  // The caller has already been authenticated and authorised by the time this runs — a 304 is a
  // statement about a resource the caller is allowed to read, so it cannot come first.
  if (matchesEtag(request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(body, { status: 200, headers });
}

export function matchesEtag(header: string | null, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  const normalizedTarget = etag.replace(/^W\//, "");
  return header
    .split(",")
    .map((candidate) => candidate.trim())
    .some((candidate) => candidate === etag || candidate.replace(/^W\//, "") === normalizedTarget);
}
