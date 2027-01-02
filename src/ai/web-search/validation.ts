import { SEC_DOMAIN } from "../../foundation/sec-archive/sec-sources.ts";
import { WebSearchError, type ContentRequest, type SearchRequest } from "./types.ts";
const invalid = () => { throw new WebSearchError("invalid_request"); };
export function normalizeHost(hostname: string): string {
  return hostname.toLowerCase().replace(/\.+$/, "");
}

export function isEdgarUrl(url: string): boolean {
  try { const host = normalizeHost(new URL(url).hostname); return host === SEC_DOMAIN || host.endsWith(`.${SEC_DOMAIN}`); } catch { return false; }
}

export function publicUrl(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { return invalid(); }
  const host = normalizeHost(url.hostname);
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      !host || !host.includes(".") || /[:[\]]/.test(host) ||
      /^\d+\.\d+\.\d+\.\d+$/.test(host) ||
      /(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(host)) return invalid();
  url.hash = "";
  return url.href;
}
function domains(values: string[] = []): string[] {
  if (!Array.isArray(values) || values.length > 100) return invalid();
  return [...new Set(values.map(value => {
    if (typeof value !== "string") return invalid();
    const domain = value.trim().toLowerCase();
    if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(domain)) return invalid();
    publicUrl(`https://${domain}`);
    return domain;
  }))].sort();
}
export function normalizeSearch(input: SearchRequest): SearchRequest {
  if (!input || typeof input.query !== "string") return invalid();
  const query = input.query.trim();
  const maxResults = input.maxResults ?? 5;
  if (!query || query.length > 400 || !Number.isInteger(maxResults) || maxResults < 1 || maxResults > 20) return invalid();
  for (const date of [input.startDate, input.endDate]) {
    if (date !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)) return invalid();
  }
  if (input.startDate && input.endDate && input.startDate > input.endDate) return invalid();
  return { query, maxResults, includeDomains: domains(input.includeDomains),
    excludeDomains: domains(input.excludeDomains), startDate: input.startDate, endDate: input.endDate };
}
export function normalizeContent(input: ContentRequest): ContentRequest {
  if (!input || typeof input.url !== "string" || input.url.length > 4096 ||
    !["basic", "advanced"].includes(input.depth ?? "basic")) return invalid();
  return { url: publicUrl(input.url), depth: input.depth ?? "basic" };
}
