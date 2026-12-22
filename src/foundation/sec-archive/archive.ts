import { archiveFilingDisclosures, readArchivedDocument } from "../financials/data/disclosure-audit.ts";
import { withFilingStructure } from "../financials/data/presentation.ts";
import type { SecReader } from "../financials/data/provider.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { D1CacheStore } from "../storage/sec-cache.ts";
import { discoveryStateKey, type DiscoveryState } from "./discovery-state.ts";
import { edgarDocumentReader, type GatewayOptions } from "./gateway.ts";

/** What the archive needs: the pointers in D1 and the documents in R2. */
export type ArchiveEnv = { DB: D1Database; SEC_FILINGS: AnalysisEnv["SEC_FILINGS"]; SEC_USER_AGENT: string };

const fileOf = (url: string) => decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));

export { readArchivedDocument };

/**
 * The only reader that downloads filing documents: paced EDGAR requests whose documents are archived for the company
 * under their content hash, and read back from the archive when already there. Every collector step, maintenance step
 * and archive task reads through one of these, so nothing a task reads is left out of the archive.
 */
export function archivingReader(env: ArchiveEnv, ticker: string, causeId: string | null = null, options: GatewayOptions & { announce?: boolean } = {}): SecReader {
  const { announce, ...gateway } = options;
  const reader = edgarDocumentReader(env.SEC_USER_AGENT, { delayMs: 1000, ...gateway });
  const archive = { DB: env.DB, SEC_FILINGS: env.SEC_FILINGS };
  reader.archive = (source, html, metadata) => archiveFilingDisclosures(archive, ticker, source, html, metadata, causeId, { announce: announce ?? true }).then(() => undefined);
  reader.archived = async url => {
    const digits = /\/data\/\d+\/(\d{18})\//.exec(url)?.[1];
    if (digits) {
      const { getFilingMaterial, readMaterialSnapshot } = await import("../filing-material");
      const accession = `${digits.slice(0, 10)}-${digits.slice(10, 12)}-${digits.slice(12)}`;
      const state = await getFilingMaterial(env, ticker, accession);
      if (state?.status === "ready") {
        const snapshot = await readMaterialSnapshot(env, state.ref);
        const source = snapshot.documents.find(source => source.url === url);
        if (source) {
          const object = await env.SEC_FILINGS.get(source.rawKey);
          if (!object) throw new Error(`MATERIAL_SOURCE_MISSING:${source.filename}`);
          return object.text();
        }
      }
    }
    return readArchivedDocument(archive, ticker, url);
  };
  reader.material = async filing => {
    const { getFilingMaterial, requestFilingMaterial, readMaterialSnapshot } = await import("../filing-material");
    const materialEnv = { ...env, DB: env.DB };
    const state = await getFilingMaterial(materialEnv, ticker, filing.accession);
    if (state?.status === "ready") return readMaterialSnapshot(materialEnv, state.ref);
    const discovered = (await new D1CacheStore(env.DB).getCache<DiscoveryState>(discoveryStateKey(ticker)))?.payload;
    const known = discovered?.current?.find(item => item.accession === filing.accession);
    await requestFilingMaterial(materialEnv, {
      ticker, accession: filing.accession, cik: filing.cik ?? filing.url.match(/\/data\/(\d+)\//)?.[1]?.padStart(10, "0") ?? "",
      form: known?.form ?? filing.form, filedAt: known?.filingDate ?? filing.filedAt, reportDate: known?.reportDate ?? filing.reportDate ?? "", companyName: discovered?.name ?? ticker,
      primaryDocument: fileOf(filing.url), documentUrl: filing.url,
      indexUrl: `${filing.url.slice(0, filing.url.lastIndexOf("/") + 1)}${filing.accession}-index.htm`,
    });
    throw new Error("FILING_MATERIAL_PENDING");
  };
  return withFilingStructure(reader, env.DB);
}
