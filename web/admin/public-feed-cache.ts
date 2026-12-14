import { useEffect, useState } from "react";
import { getD1Bookmark } from "./admin-api";

const MAX_ENTRIES = 80;
const STALE_MS = 60_000;

type CacheEntry = {
  data: unknown;
  fetchedAt: number;
};

const feedCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<unknown>>();

function touchEntry(url: string, data: unknown) {
  if (feedCache.has(url)) feedCache.delete(url);
  else if (feedCache.size >= MAX_ENTRIES) {
    const oldest = feedCache.keys().next().value;
    if (oldest !== undefined) feedCache.delete(oldest);
  }
  feedCache.set(url, { data, fetchedAt: Date.now() });
}

async function fetchPublicFeed<T>(
  url: string,
  options: { force?: boolean; signal?: AbortSignal } = {},
): Promise<T> {
  const bookmark = getD1Bookmark();
  const force = Boolean(options.force);
  const existing = !force && !bookmark ? feedCache.get(url) : undefined;
  if (existing && Date.now() - existing.fetchedAt < STALE_MS) {
    return existing.data as T;
  }

  let promise = !force ? inFlight.get(url) : undefined;
  if (!promise) {
    const headers: Record<string, string> = {};
    if (bookmark) headers["x-d1-bookmark"] = bookmark;
    // The cached translation can hide a new source edition and its version
    // picker entry. Keep local prefetch reuse, but ask the origin for the head.
    const liveFiling = /\/filings(?:\/[^/?]+)?(?:\?|$)/.test(url) && !url.includes("artifactVersion=");
    if (liveFiling) headers["Cache-Control"] = "no-cache";
    promise = fetch(url, {
      credentials: "same-origin",
      cache: force || bookmark || liveFiling ? "no-store" : "default",
      headers,
    })
      .then(async response => {
        if (!response.ok) throw new Error(String(response.status));
        const data = await response.json() as T;
        touchEntry(url, data);
        return data;
      })
      .finally(() => {
        if (inFlight.get(url) === promise) inFlight.delete(url);
      });
    inFlight.set(url, promise);
  }

  if (!options.signal) return promise as Promise<T>;
  return new Promise<T>((resolve, reject) => {
    if (options.signal!.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
    options.signal!.addEventListener("abort", onAbort, { once: true });
    void promise!.then(
      value => {
        options.signal!.removeEventListener("abort", onAbort);
        resolve(value as T);
      },
      error => {
        options.signal!.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export function prefetchPublicFeed(url: string | null | undefined): void {
  if (!url) return;
  const cached = feedCache.get(url);
  if ((cached && Date.now() - cached.fetchedAt < STALE_MS) || inFlight.has(url)) return;
  void fetchPublicFeed(url).catch(() => {});
}

export function usePublicFeedCache<T>(
  url: string,
  refreshKey = 0,
): { url: string; data?: T; failure?: boolean } | undefined {
  const [state, setState] = useState<{ url: string; data?: T; failure?: boolean } | undefined>(() => {
    if (!url) return undefined;
    const hit = feedCache.get(url);
    return hit ? { url, data: hit.data as T } : undefined;
  });

  useEffect(() => {
    if (!url) return;
    const force = refreshKey > 0;
    const cached = !force ? feedCache.get(url) : undefined;
    if (cached && Date.now() - cached.fetchedAt < STALE_MS && !getD1Bookmark()) {
      return;
    }
    const controller = new AbortController();
    void fetchPublicFeed<T>(url, { force, signal: controller.signal })
      .then(data => {
        if (!controller.signal.aborted) setState({ url, data });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        // Keep stale cache visible on background revalidation error when data is already loaded.
        setState(prev => (prev?.url === url && prev.data !== undefined ? prev : { url, failure: true }));
      });
    return () => controller.abort();
  }, [url, refreshKey]);

  if (!url) return undefined;
  if (state?.url === url) return state;
  const syncHit = feedCache.get(url);
  return syncHit ? { url, data: syncHit.data as T } : undefined;
}
