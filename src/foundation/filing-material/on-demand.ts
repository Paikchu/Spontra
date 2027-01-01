import type { AnalysisEnv } from "../../operations.ts";
import { sha256 } from "../../lib/sha256.ts";
import { discoverDataIssuer } from "../financials/data/provider.ts";
import { normalizeTicker } from "../financials/runtime/policy.ts";
import { boundedEdgarFetch, edgarListings, materialEdgarReader, readArchivedDocument } from "../sec-archive/index.ts";
import { secArchiveRoot } from "../sec-archive/sec-sources.ts";
import { parseSecSubmissions } from "../sec-filings/sec/sec.ts";
import type { MaterialFiling, MaterialSource } from "./contract.ts";
import { parseMaterialHtml } from "./runtime.ts";
import { decodeSourceText } from "./codec.ts";

const maxBytes = 4 * 1024 * 1024;
type Primary = Pick<MaterialFiling, "ticker" | "cik" | "form" | "reportDate" | "documentUrl"> & {
  accessionNumber: string; filingDate: string;
};

// The model can supply identifiers, never a network address. Lookups are
// read-only and cannot enqueue a new public filing, publication or billing job.
export function createFilingReader(env: AnalysisEnv, signal?: AbortSignal, fetcher: typeof fetch = fetch) {
  const online = env.SEC_USER_AGENT?.trim() && env.SEC_DATA_COLLECTION_ENABLED !== "false";
  const options = { fetcher: boundedEdgarFetch(fetcher, { signal, maxBytes }), delayMs: 0 };
  const listings = online ? edgarListings(env, options) : null;
  const reader = online ? materialEdgarReader(env.SEC_USER_AGENT, options) : null;
  let directory: Promise<unknown> | undefined;
  return {
    async discover(ticker: string, allForms = false) {
      if (!listings) return [];
      const issuer = await discoverDataIssuer(ticker, { issuerDirectory: () => directory ??= listings.issuerDirectory() });
      const submissions = await listings.submissions(issuer.cik) as { cik?: unknown; tickers?: unknown };
      const cikNumber = Number(issuer.cik);
      if (!cikNumber || Number(submissions.cik) !== cikNumber ||
        (Array.isArray(submissions.tickers) && submissions.tickers.length && !submissions.tickers.some(t => normalizeTicker(t) === ticker))) {
        throw new Error("SEC issuer mismatch");
      }
      return parseSecSubmissions(submissions, { ...issuer, ticker, cikNumber }, 1000, allForms);
    },
    async primary(f: Primary) {
      const root = secArchiveRoot(Number(f.cik), f.accessionNumber);
      const filename = f.documentUrl.slice(root.length + 1);
      if (!f.documentUrl.startsWith(root + "/") || !/^[\w.-]+\.html?$/i.test(filename)) return null;
      const archive = env.DB && env.SEC_FILINGS
        ? await readArchivedDocument({ DB: env.DB, SEC_FILINGS: env.SEC_FILINGS }, f.ticker, f.documentUrl).catch(() => null)
        : null;
      if (!archive && !reader) return null;
      const html = archive ?? decodeSourceText(new Uint8Array(await (await reader!.document(f.documentUrl)).arrayBuffer()));
      const bytes = new TextEncoder().encode(html).byteLength;
      if (bytes > maxBytes || !/<(?:html|body)\b/i.test(html) || (html.match(/</g)?.length ?? 0) > 70_000
        || /undeclared automated tool|request rate threshold exceeded|your request originates from/i.test(html.slice(0, 5000))) return null;
      const filing: MaterialFiling = {
        ...f, primaryDocument: filename, companyName: f.ticker, accession: f.accessionNumber, filedAt: f.filingDate,
        indexUrl: root + "/" + f.accessionNumber + "-index.htm",
      };
      const digest = await sha256(html);
      const source: MaterialSource = { id: digest.slice(0, 24), filename, url: f.documentUrl, type: f.form,
        contentType: "text/html", bytes, rawKey: "", sha256: digest, container: null };
      const parsed = parseMaterialHtml(filing, source, html);
      return { filing, documents: [source], blocks: parsed.blocks, coverage: parsed.coverage };
    },
  };
}
