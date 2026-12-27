import { SEC_DOCUMENT_MAX_BYTES } from "../financials/runtime/limits.ts";
import type { SecReader } from "../financials/data/provider.ts";
import { parseSecArchiveDocumentUrl, SEC_DOMAIN, SEC_EXCHANGE_DIRECTORY_URL, secArchiveDocumentUrl, secArchiveRoot, secCompanyFactsUrl, secSubmissionsPageUrl, secSubmissionsUrl } from "./sec-sources.ts";

const HOSTS = new Set([`www.${SEC_DOMAIN}`, `data.${SEC_DOMAIN}`]);
const COMPANY_FACTS_MAX_BYTES = 20_000_000;

export type GatewayOptions = { fetcher?: typeof fetch; delayMs?: number };

// Bound the decoded stream as well as Content-Length. Only one large filing is read at a time per batch.
export function boundedEdgarFetch(fetcher: typeof fetch, options: { maxBytes?: number; signal?: AbortSignal } = {}): typeof fetch {
  let paused = false;
  let deadline = 0;
  let next = 0;
  return async (url, init) => {
    options.signal?.throwIfAborted();
    if (paused) throw new Error("SEC batch paused");
    deadline ||= Date.now() + 35_000;
    const wait = next - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("SEC batch timed out");
    next = Date.now() + 250;
    const timeout = AbortSignal.timeout(Math.min(7_000, remaining));
    const response = await fetcher(url, {
      ...init, redirect: "manual", signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
    if (response.status === 429 || response.status === 403) paused = true;
    const path = new URL(String(url)).pathname;
    const limit = options.maxBytes ?? (path.includes("/companyfacts/") ? 12 * 1024 * 1024 : 2 * 1024 * 1024);
    if (!response.ok || !response.body || Number(response.headers.get("content-length")) > limit) {
      await response.body?.cancel();
      throw new Error("SEC response unavailable");
    }
    let size = 0;
    const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > limit) throw new Error("SEC payload too large");
        controller.enqueue(chunk);
      },
    }));
    return new Response(body);
  };
}

export type MaterialEdgarReader = {
  index(cik: string, accession: string): Promise<string>;
  directory(cik: string, accession: string): Promise<string>;
  submission(cik: string, accession: string): Promise<Uint8Array>;
  document(url: string): Promise<Response>;
};

export function materialEdgarReader(userAgent: string, options: GatewayOptions = {}): MaterialEdgarReader {
  const request = pacedEdgarRequest(userAgent, options);
  const root = (cik: string, accession: string) => secArchiveRoot(Number(cik), accession);
  return {
    index: (cik, accession) => request(secArchiveDocumentUrl(root(cik, accession), `${accession}-index.htm`), "text/html").then(r => r.text()),
    directory: (cik, accession) => request(secArchiveDocumentUrl(root(cik, accession), "index.json"), "application/json").then(r => r.text()),
    submission: (cik, accession) => request(secArchiveDocumentUrl(root(cik, accession), `${accession}.txt`), "text/plain", 60_000).then(async r => new Uint8Array(await r.arrayBuffer())),
    document: url => request(url, "*/*", 60_000),
  };
}

export class SecHttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(status === 403 || status === 429 ? "SEC_ACCESS_PAUSED" : "SEC_SOURCE_UNAVAILABLE");
    this.status = status;
  }
}

export function pacedEdgarRequest(userAgent: string, options: GatewayOptions = {}): (url: string, accept?: string, timeoutMs?: number) => Promise<Response> {
  if (!userAgent.trim()) throw new Error("SEC contact user-agent is required");
  const fetcher = options.fetcher ?? fetch, delayMs = options.delayMs ?? 500;
  let next = 0;
  return async (url, accept = "application/json,text/html", timeoutMs = 25_000) => {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || !HOSTS.has(parsed.hostname)) throw new Error("Non-SEC source denied");
    const wait = Math.max(0, next - Date.now());
    next = Math.max(next, Date.now()) + delayMs;
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    const response = await fetcher(url, { headers: { "user-agent": userAgent, accept }, signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new SecHttpError(response.status);
    return response;
  };
}

export type EdgarListings = {
  issuerDirectory(): Promise<unknown>;
  submissions(cik: string, page?: string): Promise<unknown>;
  companyFacts(cik: string): Promise<unknown>;
  filingIndex(cikNumber: number, accession: string): Promise<string>;
  ownershipXml(url: string): Promise<string>;
};

export function edgarListingsFor(userAgent: string, options: GatewayOptions = {}): EdgarListings {
  return listingsFrom(pacedEdgarRequest(userAgent, options));
}

function listingsFrom(request: ReturnType<typeof pacedEdgarRequest>): EdgarListings {
  const submissions = (cik: string, page?: string) => {
    const padded = String(cik).replace(/\D/g, "").padStart(10, "0");
    if (page !== undefined && !new RegExp(`^CIK${padded}-submissions-\\d{3}\\.json$`).test(page)) throw new Error("Invalid submissions page");
    return request(page === undefined ? secSubmissionsUrl(padded) : secSubmissionsPageUrl(page)).then(r => r.json());
  };
  return {
    issuerDirectory: () => request(SEC_EXCHANGE_DIRECTORY_URL).then(r => r.json()),
    submissions,
    companyFacts: async (cik) => {
      const response = await request(secCompanyFactsUrl(cik), "application/json", 30_000);
      if (Number(response.headers.get("content-length") ?? 0) > COMPANY_FACTS_MAX_BYTES) throw new Error("SEC Company Facts payload exceeds 20 MB");
      return response.json();
    },
    filingIndex: (cikNumber, accession) => request(secArchiveDocumentUrl(secArchiveRoot(cikNumber, accession), `${accession}-index.htm`), "text/html").then(r => r.text()),
    ownershipXml: async (url) => {
      const parts = (() => { try { return parseSecArchiveDocumentUrl(url); } catch { return null; } })();
      if (!parts || !/\/\d{18}$/.test(parts.archiveRoot) || !/^[A-Za-z0-9_.-]+\.xml$/.test(parts.primaryDocument)) throw new Error("Non-SEC source denied");
      return (await request(url, "application/xml,text/xml")).text();
    },
  };
}


export function edgarDocumentReader(userAgent: string, options: GatewayOptions = {}): SecReader {
  const request = pacedEdgarRequest(userAgent, options);
  const listings = listingsFrom(request);
  return {
    read: async (url) => {
      const response = await request(url, "text/html,application/xhtml+xml,text/plain,*/*");
      if (Number(response.headers.get("content-length")) > SEC_DOCUMENT_MAX_BYTES) throw new Error("SEC_DOCUMENT_TOO_LARGE");
      return response;
    },
    submissions: listings.submissions,
    issuerDirectory: listings.issuerDirectory,
  };
}
