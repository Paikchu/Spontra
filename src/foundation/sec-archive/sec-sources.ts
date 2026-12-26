export const SEC_DOMAIN = "sec.gov";
export const SEC_INLINE_TRANSFORM_NAMESPACE = `http://www.${SEC_DOMAIN}/inlineXBRL/transformation/2015-08-31`;
const SEC_WWW = `https://www.${SEC_DOMAIN}`;
const SEC_DATA = `https://data.${SEC_DOMAIN}`;

export const SEC_EXCHANGE_DIRECTORY_URL = `${SEC_WWW}/files/company_tickers_exchange.json`;

const paddedCik = (cik: string | number) => String(cik).replace(/\D/g, "").padStart(10, "0");
export const secSubmissionsUrl = (cik: string | number) => `${SEC_DATA}/submissions/CIK${paddedCik(cik)}.json`;
export const secSubmissionsPageUrl = (name: string) => `${SEC_DATA}/submissions/${name}`;
export const secCompanyFactsUrl = (cik: string | number) => `${SEC_DATA}/api/xbrl/companyfacts/CIK${paddedCik(cik)}.json`;

export function secArchiveRoot(cikNumber: number, accessionNumber: string): string {
  return `${SEC_WWW}/Archives/edgar/data/${cikNumber}/${accessionNumber.replaceAll("-", "")}`;
}

export function secArchiveDocumentUrl(archiveRoot: string, primaryDocument: string): string {
  const accession = /\/(\d+)$/.exec(archiveRoot)?.[1];
  const relative = accession && primaryDocument.startsWith(`${accession}/`)
    ? primaryDocument.slice(accession.length + 1) : primaryDocument;
  return `${archiveRoot}/${relative}`;
}

export function parseSecArchiveDocumentUrl(documentUrl: string): { archiveRoot: string; primaryDocument: string } {
  const match = /^(https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/\d+\/\d+)\/(.+)$/.exec(documentUrl);
  if (!match) throw new Error("Invalid SEC archive document URL");
  return { archiveRoot: match[1]!, primaryDocument: match[2]! };
}

function secHttps(value: string): URL | null {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return url.protocol === "https:" && !url.username && !url.password && !url.port && (host === SEC_DOMAIN || host.endsWith(`.${SEC_DOMAIN}`)) ? url : null;
  } catch { return null; }
}

export function isSecUrl(value: string): boolean {
  return secHttps(value) !== null;
}

export function edgarArchiveCik(value: string): number | null {
  const url = secHttps(value);
  if (!url || ![SEC_DOMAIN, `www.${SEC_DOMAIN}`].includes(url.hostname.toLowerCase())) return null;
  const cik = /^\/Archives\/edgar\/data\/(\d{1,10})\//.exec(url.pathname)?.[1];
  return cik ? Number(cik) : null;
}
