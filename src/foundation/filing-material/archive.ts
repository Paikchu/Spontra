import { z } from "zod";
import { MATERIAL_ARCHIVE_INVENTORY_VERSION, type MaterialArchiveInventory, type MaterialAttachmentEntry, type MaterialFiling, type MaterialSource } from "./contract.ts";
import { classifyFilingEntry, isSecDerivedNoise } from "./classify.ts";
import { decodeEntities } from "../financials/runtime/disclosure-extraction.ts";
import { SEC_DOCUMENT_MAX_BYTES } from "../financials/runtime/limits.ts";
import { parseSecArchiveDocumentUrl } from "../sec-archive/sec-sources.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { D1CacheStore } from "../storage/sec-cache.ts";
import { materialEdgarReader, type GatewayOptions } from "../sec-archive/index.ts";
import { MATERIAL_PREFIX, materialDigest } from "./store.ts";
import { decodeUuencoded, sourceMimeType } from "./codec.ts";
export { decodeUuencoded, sourceMimeType };

export type ManifestEntry = { filename: string; type: string; description?: string; url: string; start: number | null; end: number | null; container: string | null };
export type MaterialManifest = { filing: MaterialFiling; entries: ManifestEntry[]; attachments?: MaterialAttachmentEntry[]; submission: MaterialSource; headerEnd: number; inventory: MaterialArchiveInventory };

const directorySchema = z.object({ directory: z.object({ item: z.array(z.object({ name: z.string().min(1) })) }) });

export const sourceReceiptPrefix = (filing: MaterialFiling) => `filing-material:source:v1:${filing.ticker}:${filing.accession}:`;
const receiptKey = (filing: MaterialFiling, id: string) => `${sourceReceiptPrefix(filing)}${id}`;
export const manifestKey = (filing: MaterialFiling) => `${MATERIAL_PREFIX}${filing.ticker}/${filing.accession}/manifest.json`;

export async function loadCachedSources(env: Pick<AnalysisEnv, "DB">, filing: MaterialFiling): Promise<MaterialSource[]> {
  const prefix = sourceReceiptPrefix(filing);
  const rows = await env.DB!.prepare("SELECT payload FROM sec_cache WHERE cache_key >= ? AND cache_key < ?")
    .bind(prefix, `${prefix}\uffff`).all<{ payload: string }>();
  const out: MaterialSource[] = [];
  for (const row of rows.results) {
    try {
      out.push(JSON.parse(row.payload) as MaterialSource);
    } catch {
      continue;
    }
  }
  return out;
}

export async function readSubmissionHeaderBytes(env: Pick<AnalysisEnv, "SEC_FILINGS">, source: MaterialSource, headerEnd: number): Promise<Uint8Array> {
  const length = Math.max(0, headerEnd);
  if (length === 0) return new Uint8Array(0);
  const ranged = await env.SEC_FILINGS.get(source.rawKey, { range: { offset: 0, length } });
  if (ranged) return new Uint8Array(await ranged.arrayBuffer());
  const full = await readSourceBytes(env, source);
  return full.subarray(0, length);
}
const filingRoot = (filing: MaterialFiling) => `${parseSecArchiveDocumentUrl(filing.documentUrl).archiveRoot}/`;
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const ascii = (bytes: Uint8Array) => {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 32_768) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 32_768)));
  return chunks.join("");
};

function submissionEntries(bytes: Uint8Array, root: string): { entries: ManifestEntry[]; headerEnd: number } {
  const text = ascii(bytes), entries: ManifestEntry[] = [];
  const documents = /<DOCUMENT>/gi;
  let match: RegExpExecArray | null;
  while ((match = documents.exec(text))) {
    const end = text.indexOf("</DOCUMENT>", match.index);
    if (end < 0) throw new Error("SUBMISSION_DOCUMENT_NOT_CLOSED");
    const opening = /<TEXT>\r?\n?/i.exec(text.slice(match.index, end));
    const headerEnd = opening ? match.index + opening.index : end;
    const header = text.slice(match.index, headerEnd);
    const filename = /<FILENAME>([^\r\n]+)/i.exec(header)?.[1]?.trim();
    const type = /<TYPE>([^\r\n]+)/i.exec(header)?.[1]?.trim() ?? "DOCUMENT";
    const description = /<DESCRIPTION>([^\r\n]+)/i.exec(header)?.[1]?.trim() ?? "";
    if (!filename || !opening) throw new Error("SUBMISSION_DOCUMENT_HEADER_INCOMPLETE");
    const start = match.index + opening.index + opening[0].length;
    const close = text.lastIndexOf("</TEXT>", end);
    if (close < start) throw new Error(`SUBMISSION_DOCUMENT_BODY_MISSING:${filename}`);
    let contentEnd = close;
    if (bytes[contentEnd - 1] === 10) contentEnd--;
    if (bytes[contentEnd - 1] === 13) contentEnd--;
    entries.push({ filename, type, ...(description ? { description } : {}), url: new URL(filename, root).href, start, end: contentEnd, container: null });
    documents.lastIndex = end + "</DOCUMENT>".length;
  }
  if (!entries.length) throw new Error("SUBMISSION_HAS_NO_DOCUMENTS");
  return { entries, headerEnd: text.search(/<DOCUMENT>/i) };
}

function indexEntries(html: string, root: string) {
  const entries: Array<ManifestEntry & { size: number }> = [];
  for (const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...row[1]!.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(cell => cell[1]!);
    if (cells.length < 4) continue;
    const href = /href\s*=\s*["']([^"']+)["']/i.exec(cells[2]!)?.[1];
    if (!href) continue;
    const link = new URL(decodeEntities(href), root);
    const document = link.searchParams.get("doc");
    const url = document ? new URL(document, root) : link;
    if (!url.href.startsWith(root)) continue;
    const filename = decodeURIComponent(url.pathname.slice(new URL(root).pathname.length));
    if (!filename || /-index\.html?$/.test(filename)) continue;
    const description = decodeEntities(cells[1]!.replace(/<[^>]*>/g, " ")).trim();
    const size = Number(cells[4]?.replace(/<[^>]*>|,/g, "").trim()) || 0;
    entries.push({ filename, url: url.href, size, type: decodeEntities(cells[3]!.replace(/<[^>]*>/g, " ")).trim() || "DOCUMENT", ...(description ? { description } : {}), start: null, end: null, container: null });
  }
  return entries;
}

async function rawExists(env: Pick<AnalysisEnv, "SEC_FILINGS">, key: string): Promise<boolean> {
  return !!(env.SEC_FILINGS.head ? await env.SEC_FILINGS.head(key) : await env.SEC_FILINGS.get(key));
}

async function putSource(env: AnalysisEnv, filing: MaterialFiling, entry: ManifestEntry, bytes: Uint8Array, contentType = sourceMimeType(entry.filename)): Promise<MaterialSource> {
  const sha256 = await materialDigest(bytes), id = `d${(await materialDigest(entry.url)).slice(0, 24)}`;
  const existing = (await new D1CacheStore(env.DB!).getCache<MaterialSource>(receiptKey(filing, id)))?.payload;
  if (existing?.sha256 === sha256 && await rawExists(env, existing.rawKey)) return existing;
  const rawKey = `${MATERIAL_PREFIX}sources/${sha256}`;
  await env.SEC_FILINGS.put(rawKey, bytes, { httpMetadata: { contentType } });
  const source: MaterialSource = { id, filename: entry.filename, type: entry.type, url: entry.url, contentType, rawKey, sha256, bytes: bytes.byteLength, container: entry.container };
  await new D1CacheStore(env.DB!).setCache(receiptKey(filing, id), source, new Date().toISOString());
  return source;
}

export async function readSourceBytes(env: Pick<AnalysisEnv, "SEC_FILINGS">, source: MaterialSource): Promise<Uint8Array> {
  const object = await env.SEC_FILINGS.get(source.rawKey);
  if (!object) throw new Error(`MATERIAL_SOURCE_MISSING:${source.filename}`);
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (await materialDigest(bytes) !== source.sha256) throw new Error(`MATERIAL_SOURCE_HASH_MISMATCH:${source.filename}`);
  return bytes;
}

export async function loadMaterialManifest(env: AnalysisEnv, filing: MaterialFiling, options: GatewayOptions = {}): Promise<MaterialManifest> {
  const key = manifestKey(filing), stored = await env.SEC_FILINGS.get(key);
  if (stored) {
    const manifest: MaterialManifest = JSON.parse(await stored.text());
    if (manifest.inventory?.inventoryVersion === MATERIAL_ARCHIVE_INVENTORY_VERSION) return manifest;
  }
  const reader = materialEdgarReader(env.SEC_USER_AGENT, { delayMs: 250, ...options });
  const index = await reader.index(filing.cik, filing.accession), directoryText = await reader.directory(filing.cik, filing.accession);
  const directory = directorySchema.parse(JSON.parse(directoryText));
  const root = filingRoot(filing);
  const submissionName = `${filing.accession}.txt`;
  const indexFiles = indexEntries(index, root);
  // Very large submissions mostly contain embedded attachments. Keep the SEC
  // header and inventory, and fetch each document by its own immutable URL.
  const byFile = (indexFiles.find(f => f.filename === submissionName)?.size ?? 0) > SEC_DOCUMENT_MAX_BYTES;
  const filename = byFile
    ? directory.directory.item.find(f => f.name === filing.accession + "-index-headers.html" || f.name === filing.accession + "-index-headers.htm")?.name
    : submissionName;
  if (!filename) throw new Error("SUBMISSION_HEADER_MISSING");
  const bytes = byFile
    ? new Uint8Array(await (await reader.document(root + filename)).arrayBuffer())
    : await reader.submission(filing.cik, filing.accession);
  if (byFile) {
    const header = decodeEntities(decode(bytes));
    const names = [...header.matchAll(/<FILENAME>([^\r\n<]+)/gi)].map(m => m[1]!.trim());
    const count = Number(/<PUBLIC-DOCUMENT-COUNT>\s*(\d+)/i.exec(header)?.[1]);
    const indexed = new Set(indexFiles.map(f => f.filename));
    const metadata = new Set([submissionName, filename, ...["-index.html", "-index.htm", "-index.json", ".zip"].map(s => filing.accession + s)]);
    const files = new Set(directory.directory.item.map(f => f.name).filter(name => !metadata.has(name)));
    // Older EDGAR counts can include the archive package. Only trust a divergent
    // count if every closed header record reconciles to the full directory.
    const completeDirectory = count === names.length + 1
      && directory.directory.item.some(f => f.name === filing.accession + ".zip")
      && /<\/SEC-DOCUMENT>/i.test(header)
      && header.match(/<DOCUMENT>/gi)?.length === names.length
      && header.match(/<\/DOCUMENT>/gi)?.length === names.length
      && files.size === names.length && names.every(name => files.has(name));
    if (/<ACCESSION-NUMBER>\s*([^\s<]+)/i.exec(header)?.[1] !== filing.accession
      || new Set(names).size !== names.length || (names.length !== count && !completeDirectory)
      || !names.includes(filing.primaryDocument)
      || names.some(name => !indexed.has(name) && !(files.has(name) && isSecDerivedNoise(name, "SEC-DIRECTORY", filing.primaryDocument))))
      throw new Error("SUBMISSION_INDEX_INCOMPLETE");
  }
  const submission = await putSource(env, filing, { filename, type: "SUBMISSION", url: root + filename, start: null, end: null, container: null }, bytes, "text/plain");
  const parsed = byFile ? { entries: [], headerEnd: bytes.byteLength } : submissionEntries(bytes, root);
  const union = new Map(parsed.entries.map(entry => [entry.filename, entry]));
  for (const entry of indexFiles) {
    if (entry.filename === submissionName) continue;
    const existing = union.get(entry.filename);
    if (!existing) union.set(entry.filename, entry);
    else if (!existing.description && entry.description) existing.description = entry.description;
  }
  const excluded: MaterialArchiveInventory["excluded"] = [];
  const excludedNames = new Set<string>();
  const addExcluded = (filename: string, reason: MaterialArchiveInventory["excluded"][number]["reason"]) => {
    if (excludedNames.has(filename)) return;
    excludedNames.add(filename);
    excluded.push({ filename, reason });
  };
  for (const { name: filename } of directory.directory.item) {
    if (filename === submissionName) { addExcluded(filename, byFile ? "indexed-as-individual-files" : "archived-as-complete-submission"); continue; }
    if (filename === `${filing.accession}-index.htm` || filename === `${filing.accession}-index.html` || filename === `${filing.accession}-index.json`) {
      addExcluded(filename, "sec-generated-filing-index"); continue;
    }
    if (filename === `${filing.accession}-index-headers.htm` || filename === `${filing.accession}-index-headers.html`) {
      addExcluded(filename, "sec-generated-filing-header-index"); continue;
    }
    const noise = isSecDerivedNoise(filename, "SEC-DIRECTORY", filing.primaryDocument);
    if (noise) { addExcluded(filename, noise); continue; }
    if (!union.has(filename)) union.set(filename, { filename, type: "SEC-DIRECTORY", url: new URL(filename, root).href, start: null, end: null, container: null });
  }
  if (!union.has(filing.primaryDocument)) union.set(filing.primaryDocument, { filename: filing.primaryDocument, type: filing.form, url: filing.documentUrl, start: null, end: null, container: null });
  const eagerEntries: ManifestEntry[] = [];
  const attachments: MaterialAttachmentEntry[] = [];
  for (const entry of union.values()) {
    const contentType = sourceMimeType(entry.filename);
    const disposition = classifyFilingEntry(filing, { filename: entry.filename, type: entry.type, contentType });
    if (disposition === "exclude") {
      addExcluded(entry.filename, isSecDerivedNoise(entry.filename, entry.type, filing.primaryDocument) ?? "sec-technical-xbrl-package");
      continue;
    }
    if (disposition === "eager") {
      eagerEntries.push(entry);
      continue;
    }
    attachments.push({
      id: `att_${(await materialDigest(entry.url)).slice(0, 20)}`,
      filename: entry.filename,
      type: entry.type,
      description: entry.description ?? "",
      contentType,
      url: entry.url,
      bytes: entry.start !== null && entry.end !== null ? Math.max(0, entry.end - entry.start) : null,
      start: entry.start,
      end: entry.end,
      container: entry.container,
      tier: disposition,
    });
  }
  const sha256 = await materialDigest(directoryText), rawKey = `${MATERIAL_PREFIX}sources/${sha256}`;
  await env.SEC_FILINGS.put(rawKey, directoryText, { httpMetadata: { contentType: "application/json" }, onlyIf: { etagDoesNotMatch: "*" } });
  const inventory: MaterialArchiveInventory = { inventoryVersion: MATERIAL_ARCHIVE_INVENTORY_VERSION,
    directory: { url: `${root}index.json`, rawKey, sha256, files: directory.directory.item.map(item => item.name) }, excluded };
  const manifest: MaterialManifest = { filing, entries: eagerEntries, attachments, submission, headerEnd: parsed.headerEnd, inventory };
  await env.SEC_FILINGS.put(key, JSON.stringify(manifest), { httpMetadata: { contentType: "application/json" } });
  return manifest;
}

export async function archiveMaterialEntry(
  env: AnalysisEnv,
  manifest: MaterialManifest,
  entry: ManifestEntry,
  getSubmissionBytes: Uint8Array | (() => Promise<Uint8Array>),
  options: GatewayOptions & { cachedSource?: MaterialSource } = {},
): Promise<MaterialSource> {
  if (options.cachedSource) return options.cachedSource;
  const id = `d${(await materialDigest(entry.url)).slice(0, 24)}`;
  const cached = (await new D1CacheStore(env.DB!).getCache<MaterialSource>(receiptKey(manifest.filing, id)))?.payload;
  if (cached && await rawExists(env, cached.rawKey)) return cached;
  if (entry.start !== null && entry.end !== null) {
    const submissionBytes = typeof getSubmissionBytes === "function" ? await getSubmissionBytes() : getSubmissionBytes;
    return putSource(env, manifest.filing, entry, decodeUuencoded(submissionBytes.subarray(entry.start, entry.end)));
  }
  const response = await materialEdgarReader(env.SEC_USER_AGENT, options).document(entry.url);
  return putSource(env, manifest.filing, entry, new Uint8Array(await response.arrayBuffer()), response.headers.get("content-type")?.split(";")[0] || sourceMimeType(entry.filename));
}

export function referencedMaterialEntries(manifest: MaterialManifest, source: MaterialSource, bytes: Uint8Array): ManifestEntry[] {
  if (!/html|xml/.test(source.contentType)) return [];
  const root = filingRoot(manifest.filing), existing = new Set(manifest.entries.map(entry => entry.url));
  return [...decode(bytes).matchAll(/\b(?:src|href)\s*=\s*["']([^"'#]+)["']/gi)].flatMap(match => {
    let url: URL;
    try { url = new URL(decodeEntities(match[1]!), source.url); } catch { return []; }
    if (!url.href.startsWith(root) || url.search || url.hash || existing.has(url.href) || !/\.(?:png|jpe?g|gif|svg|bmp|webp|pdf)$/i.test(url.pathname)) return [];
    existing.add(url.href);
    return [{ filename: decodeURIComponent(url.pathname.slice(new URL(root).pathname.length)), type: "REFERENCED-ASSET", url: url.href, start: null, end: null, container: null }];
  });
}

export async function saveMaterialManifest(env: Pick<AnalysisEnv, "SEC_FILINGS">, manifest: MaterialManifest): Promise<void> {
  await env.SEC_FILINGS.put(manifestKey(manifest.filing), JSON.stringify(manifest), { httpMetadata: { contentType: "application/json" } });
}
