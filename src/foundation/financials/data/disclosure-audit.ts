import { SEC_DOCUMENT_MAX_BYTES } from "../runtime/limits.ts";
import { edgarArchiveCik } from "../../sec-archive/sec-sources.ts";
import {extractFinancialStatements, STATEMENTS_VERSION, type FinancialStatements} from "../runtime/financial-statements.ts";
import { DISCLOSURE_EXTRACTION_VERSION, extractFilingDisclosures, parseMarkup, type DisclosureResources, type FilingDisclosures } from "../runtime/disclosure-extraction.ts";
import type { DisclosureAuditSummary } from "../disclosure-audit-contract.ts";
import type { CapitalFiling } from "../capital-structure-contract.ts";
import { CAPITAL_VERSION, extractCapitalFiling } from "../runtime/capital-structure.ts";
import type { DocumentSource } from "./parser.ts";
import { canonicalSecHtml } from "./provider.ts";
import { cacheKeyPrefixRange, D1CacheStore } from "../../storage/sec-cache.ts";
import { outboxStatement } from "../../../pipeline/outbox.ts";
import { TICKER_PATTERN } from "../runtime/policy.ts";
import { omit } from "../../../lib/omit.ts";
import { sha256 } from "../../../lib/sha256.ts";

type ArchiveBucket = {
  get(key: string): Promise<{ text(): Promise<string> } | null>;
  put(key: string, value: string, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
};
export interface DisclosureArchiveEnv { DB: D1Database; SEC_FILINGS: ArchiveBucket }
export type StoredAudit = DisclosureAuditSummary & { rawKey: string; inventoryKey: string; statementsKey?: string; capital?: CapitalFiling };
export const disclosureAuditPrefix = (ticker: string) => `sec:disclosure-audit:v1:${ticker}:`;
export const ARCHIVE_PREFIX = "financial-disclosures/";
const summary = (value: StoredAudit): DisclosureAuditSummary => omit(value, "rawKey", "inventoryKey", "statementsKey", "capital");

async function primaryResources(env: DisclosureArchiveEnv, ticker: string, source: DocumentSource) {
  const row = await env.DB.prepare("SELECT document_url FROM sec_filings WHERE ticker=? AND accession_number=?")
    .bind(ticker, source.accession).first<{ document_url: string }>();
  if (!row || row.document_url === source.url) return;
  const key = disclosureAuditPrefix(ticker) + await sha256(row.document_url);
  const primary = (await new D1CacheStore(env.DB).getCache<StoredAudit>(key))?.payload;
  if (!primary?.inventoryKey || primary.source.accessionNumber !== source.accession || primary.source.documentUrl !== row.document_url) return;
  const stored = await env.SEC_FILINGS.get(primary.inventoryKey);
  if (!stored) return;
  const resources = JSON.parse(await stored.text()) as DisclosureResources;
  if (resources.source.documentUrl === row.document_url) return resources;
}

export async function archiveFilingDisclosures(env: DisclosureArchiveEnv, ticker: string, source: DocumentSource, served: string,
  metadata: { form?: string; reportDate?: string } = {}, causeId: string | null = null, options: {announce?: boolean} = {}): Promise<DisclosureAuditSummary> {
  if (!TICKER_PATTERN.test(ticker) || !/^\d{10}-\d{2}-\d{6}$/.test(source.accession)) throw new Error("INVALID_DISCLOSURE_SOURCE");
  const html = canonicalSecHtml(served);
  if (edgarArchiveCik(source.url) === null) throw new Error("INVALID_DISCLOSURE_SOURCE");
  const sourceBytes = new TextEncoder().encode(html).byteLength;
  if (!sourceBytes || sourceBytes > SEC_DOCUMENT_MAX_BYTES) throw new Error("DISCLOSURE_DOCUMENT_TOO_LARGE");
  const [contentSha256, documentId] = await Promise.all([sha256(html), sha256(source.url)]);
  const repository = new D1CacheStore(env.DB);
  const cacheKey = disclosureAuditPrefix(ticker) + documentId;
  const existing = await repository.getCache<StoredAudit>(cacheKey);
  if (existing?.payload.contentSha256 === contentSha256 && existing.payload.parserVersion === DISCLOSURE_EXTRACTION_VERSION && existing.payload.statements?.version === STATEMENTS_VERSION
    && existing.payload.capital?.version === CAPITAL_VERSION) return summary(existing.payload);
  const parsed = parseMarkup(html);
  const shared = parsed.nodes.some(n => n.attributes.contextref) && !parsed.nodes.some(n => n.local === "context" || n.local === "unit")
    ? await primaryResources(env, ticker, source) : undefined;
  const inventory = extractFilingDisclosures(html, { ticker, accessionNumber: source.accession, documentUrl: source.url,
    form: metadata.form ?? "SEC", reportDate: metadata.reportDate ?? "", filedAt: source.filedAt }, parsed, shared);
  const base = `financial-disclosures/${DISCLOSURE_EXTRACTION_VERSION}/${ticker}/${source.accession}/${documentId}/${contentSha256}`;
  const rawKey = base + "/source.html", inventoryKey = base + "/inventory.json";
  await env.SEC_FILINGS.put(rawKey, html, { httpMetadata: { contentType: "text/html; charset=utf-8" } });
  await env.SEC_FILINGS.put(inventoryKey, JSON.stringify(inventory), { httpMetadata: { contentType: "application/json" } });
  const statements = extractFinancialStatements(html, inventory, parsed);
  const statementsKey = base + "/" + STATEMENTS_VERSION + ".json";
  await env.SEC_FILINGS.put(statementsKey, JSON.stringify(statements), { httpMetadata: { contentType: "application/json" } });
  const capital = extractCapitalFiling(statements, { accession: source.accession, url: source.url, filedAt: source.filedAt, form: inventory.source.form }, inventory);
  const archivedAt = new Date().toISOString();
  const record: StoredAudit = { documentId, ticker, source: inventory.source, contentSha256, parserVersion: inventory.version,
    archivedAt, sourceBytes, factCount: inventory.facts.length,
    periodEnds: [...new Set(inventory.facts.map(f => f.context?.period.end).filter((end): end is string => Boolean(end)))].sort(),
    coverage: { ...inventory.coverage, issues: inventory.coverage.issues.slice(0, 100) },
    issueDetailsTruncated: inventory.coverage.issues.length > 100, rawKey, inventoryKey, statementsKey, capital,
    statements: {version: STATEMENTS_VERSION, status: statements.status, tables: statements.coverage.tables, rows: statements.coverage.rows, cells: statements.coverage.cells} };
  const superseded = existing ? [existing.payload.rawKey, existing.payload.inventoryKey, existing.payload.statementsKey]
    .filter((key): key is string => !!key?.startsWith(ARCHIVE_PREFIX) && ![rawKey, inventoryKey, statementsKey].includes(key)) : [];
  const detail = { form: inventory.source.form, accession: source.accession };
  await env.DB.batch([
    env.DB.prepare("INSERT INTO sec_cache (cache_key, payload, fetched_at) VALUES (?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at")
      .bind(cacheKey, JSON.stringify(record), archivedAt),
    ...(options.announce === false ? [] : [outboxStatement(env.DB, { type: "filing.archived", ticker, cik: source.cik || null, detail, causeId }, archivedAt)]),
    ...superseded.map(key => env.DB.prepare("INSERT INTO pipeline_superseded (key, ticker, superseded_at) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING").bind(key, ticker, archivedAt)),
    ...(superseded.length && options.announce !== false ? [outboxStatement(env.DB, { type: "archive.superseded", ticker, cik: source.cik || null, detail, causeId }, archivedAt)] : []),
  ]);
  return summary(record);
}

export async function refreshStaleProjections(env: DisclosureArchiveEnv, ticker: string, limit = 1, causeId: string | null = null): Promise<Array<{ ticker: string; accession: string }>> {
  const [start, end] = cacheKeyPrefixRange(disclosureAuditPrefix(ticker));
  const rows = await env.DB.prepare(`SELECT json_remove(payload, '$.coverage') AS payload,
      json_extract(payload, '$.coverage.unsupportedNumeric') AS unsupported FROM sec_cache
    WHERE cache_key >= ? AND cache_key < ?
      AND (ifnull(json_extract(payload, '$.capital.version'), '') <> ?
        OR (json_extract(payload, '$.coverage.unsupportedNumeric') > 0 AND json_extract(payload, '$.parserVersion') <> ?))
      AND json_extract(payload, '$.rawKey') LIKE 'financial-disclosures/%'
    ORDER BY json_extract(payload, '$.source.filedAt') DESC`).bind(start, end, CAPITAL_VERSION, DISCLOSURE_EXTRACTION_VERSION)
    .all<{ payload: string; unsupported: number | null }>();
  const stale: StoredAudit[] = [];
  for (const row of rows.results) {
    try {
      const record = JSON.parse(row.payload) as StoredAudit;
      const periodic = /^(?:10-[QK]|20-F|40-F|6-K)(?:\/A)?$/.test(record.source.form);
      const oldCapital = periodic && record.capital?.version !== CAPITAL_VERSION;
      const oldFacts = (row.unsupported ?? 0) > 0 && record.parserVersion !== DISCLOSURE_EXTRACTION_VERSION;
      if ((oldCapital || oldFacts) && record.ticker === ticker && record.rawKey?.startsWith("financial-disclosures/")) stale.push(record);
    } catch {
      continue;
    }
  }
  const done: Array<{ ticker: string; accession: string }> = [];
  for (const record of stale) {
    if (done.length >= limit) break;
    const raw = await env.SEC_FILINGS.get(record.rawKey);
    if (!raw) continue;
    const s = record.source, cik = s.documentUrl.match(/\/Archives\/edgar\/data\/(\d+)\//)?.[1]?.padStart(10, "0") ?? "";
    await archiveFilingDisclosures(env, record.ticker, { url: s.documentUrl, accession: s.accessionNumber, cik, filedAt: s.filedAt, industry: "standard" }, await raw.text(), { form: s.form, reportDate: s.reportDate }, causeId);
    done.push({ ticker: record.ticker, accession: s.accessionNumber });
  }
  return done;
}

export const PRUNE_GRACE_MS = 24 * 60 * 60_000;

export async function readArchivedDocument(env: DisclosureArchiveEnv, ticker: string, url: string): Promise<string | null> {
  const stored = await new D1CacheStore(env.DB).getCache<StoredAudit>(disclosureAuditPrefix(ticker) + await sha256(url));
  const record = stored?.payload;
  if (!record || record.ticker !== ticker || record.source?.documentUrl !== url || !record.rawKey?.startsWith(ARCHIVE_PREFIX)) return null;
  const object = await env.SEC_FILINGS.get(record.rawKey);
  return object ? canonicalSecHtml(await object.text()) : null;
}

export async function readStoredAudits(db: D1Database, ticker: string, since: string): Promise<StoredAudit[]> {
  const [prefixStart, prefixEnd] = cacheKeyPrefixRange(disclosureAuditPrefix(ticker));
  const rows = await db.prepare(`SELECT json_remove(payload, '$.coverage') AS payload FROM sec_cache
    WHERE cache_key >= ? AND cache_key < ? AND json_extract(payload, '$.source.filedAt') >= ? ORDER BY json_extract(payload, '$.source.filedAt') DESC, fetched_at DESC`)
    .bind(prefixStart, prefixEnd, since).all<{ payload: string }>();
  const audits: StoredAudit[] = [];
  for (const row of rows.results) {
    try {
      const audit = JSON.parse(row.payload) as StoredAudit;
      if (audit.ticker === ticker && audit.source?.ticker === ticker) audits.push(audit);
    } catch {
      continue;
    }
  }
  return audits;
}

export async function listFilingDisclosureAudits(db: D1Database, ticker: string): Promise<DisclosureAuditSummary[]> {
  const [prefixStart, prefixEnd] = cacheKeyPrefixRange(disclosureAuditPrefix(ticker));
  const rows = await db.prepare("SELECT payload FROM sec_cache WHERE cache_key >= ? AND cache_key < ? ORDER BY json_extract(payload, '$.source.filedAt') DESC, fetched_at DESC LIMIT 200")
    .bind(prefixStart, prefixEnd).all<{payload: string}>();
  return rows.results.map(row => JSON.parse(row.payload) as StoredAudit).filter(row => row.ticker === ticker).map(summary);
}

export async function getFinancialStatements(env: DisclosureArchiveEnv,ticker:string,documentId:string):Promise<FinancialStatements|null>{
 if(!/^[a-f0-9]{64}$/.test(documentId))return null;
 const stored=await new D1CacheStore(env.DB).getCache<StoredAudit>(disclosureAuditPrefix(ticker)+documentId);
 if(!stored||stored.payload.ticker!==ticker)return null;
 const r=stored.payload;
 if(r.statementsKey&&r.statements?.version===STATEMENTS_VERSION){const object=await env.SEC_FILINGS.get(r.statementsKey);if(!object)throw new Error('DISCLOSURE_ARCHIVE_UNAVAILABLE');const result=JSON.parse(await object.text()) as FinancialStatements;if(result.source.ticker!==ticker||result.source.documentUrl!==r.source.documentUrl)throw new Error('DISCLOSURE_ARCHIVE_IDENTITY_MISMATCH');return result;}
 const [raw,object]=await Promise.all([env.SEC_FILINGS.get(r.rawKey),env.SEC_FILINGS.get(r.inventoryKey)]);
 if(!raw||!object)throw new Error('DISCLOSURE_ARCHIVE_UNAVAILABLE');
 const inventory=JSON.parse(await object.text()) as FilingDisclosures;
 if(inventory.source.ticker!==ticker||inventory.source.documentUrl!==r.source.documentUrl)throw new Error('DISCLOSURE_ARCHIVE_IDENTITY_MISMATCH');
 return extractFinancialStatements(await raw.text(),inventory);
}
