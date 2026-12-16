import type { MaterialAttachmentTier, MaterialFiling } from "./contract.ts";

export type SecDerivedNoiseReason = "sec-generated-xbrl-viewer" | "sec-technical-xbrl-package";
export type FilingEntryDisposition = "eager" | MaterialAttachmentTier | "exclude";

function basenameLower(filename: string): string {
  const normalized = filename.replace(/\\/g, "/");
  return (normalized.split("/").pop() ?? normalized).trim().toLowerCase();
}

/** Identifies SEC-generated XBRL viewer derivatives and technical package files that add zero primary disclosure semantics. */
export function isSecDerivedNoise(
  filename: string,
  type: string,
  primaryDocument: string,
): SecDerivedNoiseReason | null {
  const base = basenameLower(filename);
  const primary = basenameLower(primaryDocument);
  if (primary && base === primary) return null;

  if (
    /^r\d+\.html?$/i.test(base)
    || base === "financial_report.xlsx"
    || base === "filingsummary.xml"
    || base === "metalinks.json"
    || base === "report.css"
    || base === "show.js"
    || base === "index.json"
    || base === "index.xml"
  ) {
    return "sec-generated-xbrl-viewer";
  }

  const normalizedType = type.trim().toUpperCase();
  if (
    /_htm\.xml$/i.test(base)
    || /\.(?:xsd|xsl|css|js|mjs|map)$/i.test(base)
    || /_(?:cal|def|lab|pre)\.xml$/i.test(base)
    || /-xbrl\.zip$/i.test(base)
    || base === "xml_summary.xml"
    || (normalizedType === "XML" && !/^EX-/i.test(normalizedType))
  ) {
    return "sec-technical-xbrl-package";
  }

  return null;
}

/** Classifies a filing manifest item into primary source extraction, lazy on-demand attachment tier, or noise exclusion. */
export function classifyFilingEntry(
  filing: Pick<MaterialFiling, "form" | "primaryDocument">,
  entry: { filename: string; type: string; contentType?: string },
): FilingEntryDisposition {
  if (isSecDerivedNoise(entry.filename, entry.type, filing.primaryDocument) !== null) {
    return "exclude";
  }

  const base = basenameLower(entry.filename);
  const primary = basenameLower(filing.primaryDocument);
  if (primary && base === primary) return "eager";

  const form = filing.form.trim().toUpperCase();
  const contentType = (entry.contentType ?? "").toLowerCase();
  const isPdf = /\.pdf$/i.test(base) || contentType === "application/pdf";
  const isImage = /\.(?:png|jpe?g|gif|webp|bmp|svg)$/i.test(base) || contentType.startsWith("image/");
  const isZip = /\.zip$/i.test(base) || contentType === "application/zip";
  const isHtmlOrTxt = /\.(?:html?|txt)$/i.test(base) || /^text\/(?:html|plain)/i.test(contentType);

  if (/^(?:8-K|6-K)(?:\/A)?$/i.test(form)) {
    const isEx99 = /^EX-99/i.test(entry.type.trim()) || /(?:^|[-_./])ex-?99/i.test(base);
    if (isEx99 && isHtmlOrTxt && !isPdf && !isImage) {
      return "eager";
    }
  }

  if (isPdf) return "lazy-pdf";
  if (isImage) return "lazy-image";
  if (isZip) return "lazy-archive";
  return "lazy-exhibit";
}
