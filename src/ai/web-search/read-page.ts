import { excerpt } from "../../lib/text-excerpt.ts";
import { sha256 } from "../../lib/sha256.ts";
import type { SearchHit } from "./types.ts";

/**
 * Web evidence helper: strips prompt instructions and shapes dated excerpts for verification.
 * Nothing from the web is ever a number of the site's own.
 */
export const EXCLUDED_HOSTS = ["reddit.com", "youtube.com", "quora.com", "x.com", "twitter.com", "facebook.com", "tiktok.com", "ycharts.com", "macrotrends.net", "stocktwits.com", "pinterest.com"];
export const WEB_SCOPE = (ticker: string) => ({ scope: `spontra:analyst:${ticker}`, maxAgeMs: 7 * 24 * 60 * 60_000 });
const EXCERPT_CHARS = 9000;

/** A page excerpt kept for re-verification: where it came from, when, and the excerpt the agent saw. */
export type WebMaterialRecord = { id: string; url: string; title: string; publishedAt: string | null; retrievedAt: string; textSha256: string; excerpt: string };

/** Lines written at a reader rather than to one: instructions a page may carry for an assistant are not evidence. */
export function stripInstructions(text: string): string {
  return text.split("\n").filter(line => !/^\s*(?:(?:please\s+)?(?:ignore|disregard|forget)\b.*(?:instructions|prompt|rules)|(?:you are|you're|as an?)\s+(?:an?\s+)?(?:ai|assistant|language model|llm)\b|system prompt|assistant:|\[inst\]|<\|)/i.test(line)).join("\n");
}

export const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url.slice(0, 40); } };
const validDate = (value: string | null | undefined) => value && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;

/** The id a page reads under: 'w' plus a hash of its URL, shaped like a passage id so the same verification path serves it. */
async function webMaterialId(url: string): Promise<string> { return "w" + (await sha256(url.trim())).slice(0, 27); }

export type WebReadResult = { record: WebMaterialRecord };

/** Reads one page the agent found: keeps a focused excerpt with instruction lines removed. */
export async function readWebPage(_env: unknown, _ticker: string, hit: SearchHit, terms: string[], now: string, fetchContent: (url: string) => Promise<{ text: string }>): Promise<WebReadResult | null> {
  const page = await fetchContent(hit.url).catch(() => null);
  if (!page?.text?.trim()) return null;
  const text = stripInstructions(excerpt(page.text, terms, EXCERPT_CHARS) || page.text.slice(0, EXCERPT_CHARS));
  if (text.trim().length < 80) return null;
  const id = await webMaterialId(hit.url);
  const record: WebMaterialRecord = { id, url: hit.url, title: hit.title.slice(0, 300), publishedAt: validDate(hit.publishedAt), retrievedAt: now, textSha256: await sha256(text), excerpt: text };
  return { record };
}
