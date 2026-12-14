import { createHash } from "node:crypto";
import { parseMaterialHtml } from "../../src/foundation/filing-material/runtime.ts";

export const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function parseFiling(entry, bytes) {
  const { ticker, accessionNumber, documentUrl, form, reportDate, filedAt, sha256 } = entry;
  if (digest(bytes) !== sha256) throw new Error(ticker + " filing bytes differ from the locked version");
  const primaryDocument = documentUrl.split("/").pop();
  const filing = {
    ticker,
    accession: accessionNumber,
    documentUrl,
    form,
    reportDate,
    filedAt,
    primaryDocument,
    companyName: ticker,
    cik: documentUrl.split("/data/")[1].split("/")[0].padStart(10, "0"),
    indexUrl: new URL(accessionNumber + "-index.htm", documentUrl).href,
  };
  const source = {
    id: "d" + digest(documentUrl).slice(0, 24),
    filename: primaryDocument,
    type: form,
    url: documentUrl,
    contentType: "text/html",
    rawKey: entry.key,
    sha256,
    bytes: bytes.length,
    container: null,
  };
  return {
    filing,
    source,
    ...parseMaterialHtml(filing, source, new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
  };
}
