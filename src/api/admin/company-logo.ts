// Public ticker images only. Never forward browser credentials or accept a caller-supplied upstream.
const TICKER = /^[A-Z][A-Z0-9.-]{0,11}$/;
const MAX_BYTES = 128 * 1024;
const PNG = [137, 80, 78, 71, 13, 10, 26, 10];

export async function serveCompanyLogo(ticker: string, requestUrl: URL, fetcher: typeof fetch = fetch,
  cache?: Pick<Cache, "match" | "put">): Promise<Response> {
  if (!TICKER.test(ticker) || requestUrl.search) return new Response(null, { status: 404 });
  const cacheKey = new Request(requestUrl.origin + requestUrl.pathname);
  const cached = await cache?.match(cacheKey).catch(() => undefined);
  if (cached) return cached;
  const fallback = (status: number) => new Response(null, { status, headers: {
    "cache-control": status === 404 ? "private, max-age=300" : "no-store",
    "x-content-type-options": "nosniff",
  } });
  try {
    const remote = await fetcher(`https://images.financialmodelingprep.com/symbol/${encodeURIComponent(ticker)}.png`, {
      redirect: "error", signal: AbortSignal.timeout(3500), headers: { accept: "image/png" },
    });
    if (!remote.ok || remote.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "image/png"
      || Number(remote.headers.get("content-length") ?? 0) > MAX_BYTES || !remote.body) {
      await remote.body?.cancel().catch(() => undefined);
      return fallback(remote.status === 404 ? 404 : 502);
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = remote.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_BYTES) {
          await reader.cancel().catch(() => undefined);
          return fallback(502);
        }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; }
    if (!PNG.every((byte, i) => body[i] === byte)) return fallback(502);
    const response = new Response(body, { headers: {
      "content-type": "image/png", "cache-control": "public, max-age=86400",
      "x-content-type-options": "nosniff",
    } });
    await cache?.put(cacheKey, response.clone()).catch(() => undefined);
    return response;
  } catch {
    return fallback(502);
  }
}
