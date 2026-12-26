import { nodeText, parseMarkup, type Element } from "../runtime/disclosure-extraction.ts";
import { YAHOO_HEADERS, YAHOO_NEWS_ENDPOINT, yahooSymbol } from "./yahoo.ts";

export type YahooNewsItem = { title: string; summary: string; url: string; publishedAt: string };

const MAX_FEED_BYTES = 256 * 1024;
const MAX_ITEMS = 30;

async function readFeed(response: Response): Promise<string> {
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > MAX_FEED_BYTES) {
    await response.body?.cancel();
    throw new Error(`Yahoo news unavailable (HTTP ${response.status})`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let xml = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return xml + decoder.decode();
      bytes += value.byteLength;
      if (bytes > MAX_FEED_BYTES) throw new Error("Yahoo news exceeded size limit");
      xml += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    await reader.cancel();
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function articleUrl(raw: string): string | null {
  if (raw.length > 2048 || !/^https:\/\//i.test(raw) || /[\s\\<>]/.test(raw)) return null;
  const url = URL.parse(raw);
  if (!url || url.username || url.password || url.port ||
    !/^(?:[a-z\d-]+\.)+[a-z]{2,}$/.test(url.hostname) ||
    /\.(?:localhost|local|internal|test|invalid|onion)$/.test(url.hostname)) return null;
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:utm_.*|\.tsrc|guccounter|guce_referrer.*|fbclid|gclid|mc_cid|mc_eid)$/i.test(key)) url.searchParams.delete(key);
  }
  return url.href;
}

function field(item: Element, name: string): string {
  const node = item.children.find((child): child is Element => typeof child !== "string" && child.name === name);
  return node ? nodeText(node, { blocks: true }).trim() : "";
}

function plainText(text: string, limit: number): string {
  // RSS descriptions may contain encoded HTML or a CDATA fragment.
  const plain = nodeText(parseMarkup(text).root, { blocks: true, documentTextMode: true });
  return plain.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, limit);
}

function parseFeed(xml: string, symbol: string): YahooNewsItem[] {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml) || (xml.match(/</g)?.length ?? 0) > 2500) throw new Error("Invalid Yahoo news markup");
  // The shared markup reader treats HTML <link> as void. RSS links contain text.
  const { root, nodes, issues } = parseMarkup(xml.replace(/<(\/?)link(?=[\s/>])/g, "<$1rss:link"));
  const channels = nodes.filter(node => node.name === "channel" && node.parent?.name === "rss" && node.parent.parent === root);
  if (channels.length !== 1 || issues.length || nodes.some(node => !node.closed) ||
    root.children.some(child => typeof child === "string" ? child.trim() : child !== channels[0].parent)) throw new Error("Invalid Yahoo news feed");
  const channel = channels[0];
  const reported = /^Latest Financial News for (\S+)$/i.exec(field(channel, "description"))?.[1];
  if (reported && reported.toUpperCase() !== symbol) throw new Error("Unexpected Yahoo news symbol");
  const items = nodes.filter(node => node.name === "item" && node.parent === channel);
  const articles = new Map<string, YahooNewsItem>();
  for (const item of items) {
    const url = articleUrl(field(item, "rss:link"));
    const timestamp = Date.parse(field(item, "pubDate"));
    if (!url || !Number.isFinite(timestamp)) continue;
    const title = plainText(field(item, "title"), 320);
    if (!title) continue;
    const publishedAt = new Date(timestamp).toISOString();
    if ((articles.get(url)?.publishedAt ?? "") >= publishedAt) continue;
    articles.set(url, { url, publishedAt, title, summary: plainText(field(item, "description"), 900) });
  }
  if (items.length && !articles.size) throw new Error("No usable Yahoo news items");
  return [...articles.values()].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).slice(0, MAX_ITEMS);
}

export async function getYahooNews(ticker: string, fetcher: typeof fetch = fetch): Promise<YahooNewsItem[]> {
  const normalized = ticker.trim();
  if (!/^[a-zA-Z0-9]{1,10}(?:[.-][a-zA-Z0-9]{1,5})?$/.test(normalized)) throw new Error("Invalid Yahoo news ticker");
  // Keep exchange suffixes (e.g. .HK) distinct from US share classes (e.g. .B).
  const upper = normalized.toUpperCase();
  const symbol = /\.[A-Z]{2,5}$/.test(upper) ? upper : yahooSymbol(upper);
  const url = new URL(YAHOO_NEWS_ENDPOINT);
  url.search = new URLSearchParams({ s: symbol, region: "US", lang: "en-US" }).toString();
  const response = await fetcher(url.href, {
    headers: { ...YAHOO_HEADERS, accept: "application/rss+xml, application/xml, text/xml" },
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  return parseFeed(await readFeed(response), symbol);
}
