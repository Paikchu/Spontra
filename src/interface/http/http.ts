import { sha256 as sha256Hex } from "../../lib/sha256.ts";

export function matchesEtag(header: string | null, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  const normalizedTarget = etag.replace(/^W\//, "");
  return header
    .split(",")
    .map((candidate) => candidate.trim())
    .some((candidate) => candidate === etag || candidate.replace(/^W\//, "") === normalizedTarget);
}

/**
 * Single JSON + ETag + edge-cache helper for public company endpoints.
 */
export async function jsonCachedResponse(
  request: Request,
  payload: unknown,
  options: {
    status?: number;
    cacheable?: boolean;
    immutable?: boolean;
    securityHeaders: Record<string, string>;
    cacheKey?: Request | null;
    cache?: Cache;
    ctx?: { waitUntil(promise: Promise<unknown>): void };
  },
): Promise<Response> {
  const status = options.status ?? 200;
  if (status !== 200 || options.cacheable === false) {
    return Response.json(payload, {
      status,
      headers: { ...options.securityHeaders, "cache-control": "private, no-store" },
    });
  }
  const body = JSON.stringify(payload);
  const etag = `W/"${(await sha256Hex(body)).slice(0, 32)}"`;
  const clientCc = options.immutable ? "private, max-age=3600, immutable" : "private, no-cache";
  const edgeCc = options.immutable ? "public, max-age=86400, immutable" : "public, max-age=14400";
  const headers = {
    ...options.securityHeaders,
    "content-type": "application/json; charset=utf-8",
    etag,
    "cache-control": edgeCc,
  };
  if (options.cache && options.cacheKey && options.ctx) {
    options.ctx.waitUntil(options.cache.put(options.cacheKey, new Response(body, { status, headers })));
  }
  if (matchesEtag(request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers: { ...options.securityHeaders, etag, "cache-control": clientCc } });
  }
  return new Response(body, { status, headers: { ...headers, "cache-control": clientCc } });
}
