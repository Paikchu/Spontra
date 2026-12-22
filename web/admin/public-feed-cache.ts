import { useEffect, useState } from "react";
import { getD1Bookmark } from "./admin-api";

const MAX_ENTRIES = 80;
const STALE_MS = 60_000;

type CacheEntry = {
  data: unknown;
  fetchedAt: number;
  bookmark: string | null;
};

const feedCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<unknown>>();

function isFresh(entry: CacheEntry | undefined, bookmark: string | null): entry is CacheEntry {
  return Boolean(entry && Date.now() - entry.fetchedAt < STALE_MS && entry.bookmark === bookmark);
}

function touchEntry(url: string, data: unknown, bookmark: string | null) {
  if (feedCache.has(url)) feedCache.delete(url);
  else if (feedCache.size >= MAX_ENTRIES) {
    const oldest = feedCache.keys().next().value;
    if (oldest !== undefined) feedCache.delete(oldest);
  }
  feedCache.set(url, { data, fetchedAt: Date.now(), bookmark });
}

async function fetchPublicFeed<T>(
  url: string,
  options: { force?: boolean; signal?: AbortSignal } = {},
): Promise<T> {
  const bookmark = getD1Bookmark();
  const force = Boolean(options.force);
  const existing = !force ? feedCache.get(url) : undefined;
  if (isFresh(existing, bookmark)) {
    return existing.data as T;
  }

  const flightKey = `${bookmark ?? ""}|${url}`;
  let promise = !force ? inFlight.get(flightKey) : undefined;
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
        const currentBookmark = getD1Bookmark();
        if (!currentBookmark || bookmark === currentBookmark) {
          touchEntry(url, data, bookmark);
        }
        return data;
      })
      .finally(() => {
        if (inFlight.get(flightKey) === promise) inFlight.delete(flightKey);
      });
    inFlight.set(flightKey, promise);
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
  const bookmark = getD1Bookmark();
  const flightKey = `${bookmark ?? ""}|${url}`;
  if (isFresh(feedCache.get(url), bookmark) || inFlight.has(flightKey)) return;
  void fetchPublicFeed(url).catch(() => {});
}

export function usePublicFeedCache<T>(
  url: string,
  refreshKey = 0,
): { url: string; data?: T; failure?: boolean } | undefined {
  const [state, setState] = useState<{ url: string; data?: T; failure?: boolean } | undefined>(() => {
    if (!url) return undefined;
    const hit = feedCache.get(url);
    return isFresh(hit, getD1Bookmark()) ? { url, data: hit!.data as T } : undefined;
  });

  useEffect(() => {
    if (!url) return;
    const force = refreshKey > 0;
    const bookmark = getD1Bookmark();
    const cached = feedCache.get(url);
    if (!force && isFresh(cached, bookmark)) {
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
  const syncHit = feedCache.get(url);
  if (isFresh(syncHit, getD1Bookmark())) {
    return { url, data: syncHit!.data as T };
  }
  if (state?.url === url) return state;
  return undefined;
}
