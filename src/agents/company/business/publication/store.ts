import { parseHtml, type HtmlNode } from "../../../../foundation/publishing/artifact-runtime/html.ts";
import type { BusinessMapCandidate, BusinessMapDirectory, BusinessMapDocument, BusinessMapVersionSummary, BusinessMapVersionsResponse } from "./contract.ts";

export class BusinessMapPublicationError extends Error {
  readonly status: 400 | 409;
  constructor(message: string, status: 400 | 409) {
    super(message);
    this.status = status;
  }
}

function reject(message: string): never { throw new BusinessMapPublicationError(message, 400); }

// The guide renderer emits passive HTML, native details and radio-based comparisons.
const guideTags = new Set("article section footer h1 h2 h3 h4 p sup a div details summary input label meter span strong em small ol ul li br hr".split(" "));
const guideAttributes = new Set("id class lang href aria-label aria-labelledby aria-hidden name type checked open for min max value".split(" "));

function documentAnchors(document: BusinessMapDocument): Set<string> {
  const parsed = parseHtml(document.html);
  const sourceUrls = new Set(document.sources.map(source => source.url));
  if (/</.test(document.css) || /@import|url\s*\(/i.test(document.css)) reject("External or embedded resources are not supported");
  if (parsed.errors.length) reject(parsed.errors.join("; "));
  const anchors = new Set<string>();
  function visit(node: HtmlNode) {
    if (node.type !== "element") return;
    if (!guideTags.has(node.tag)) reject("Unsupported guide element: " + node.tag);
    for (const [attr, value] of node.attrs) {
      if (!guideAttributes.has(attr)) reject("Unsupported guide attribute: " + attr);
      if (attr === "href" && (node.tag !== "a" || !sourceUrls.has(value))) reject("Unregistered source link");
      if (attr === "id") {
        if (anchors.has(value)) reject("Duplicate document anchor: " + value);
        anchors.add(value);
      }
    }
    node.children.forEach(visit);
  }
  parsed.nodes.forEach(visit);
  return anchors;
}

function verifyReferences({ directory, documents }: BusinessMapCandidate) {
  const byId = new Map(documents.map(doc => [doc.documentId, doc]));
  const businesses = new Set(directory.businesses.map(entry => entry.businessId));
  if (!businesses.has(directory.defaultBusinessId) || businesses.size !== directory.businesses.length) reject("Invalid business directory IDs");
  if (byId.size !== documents.length || new Set(directory.businesses.map(entry => entry.documentId)).size !== byId.size) reject("Directory and documents do not match");
  for (const entry of directory.businesses) {
    const document = byId.get(entry.documentId);
    if (!document || document.ticker !== directory.ticker) reject("Missing business document: " + entry.documentId);
    const anchors = documentAnchors(document);
    if (new Set(entry.bookmarks.map(mark => mark.anchor)).size !== entry.bookmarks.length) reject("Duplicate bookmark");
    for (const mark of entry.bookmarks) if (!anchors.has(mark.anchor)) reject("Missing bookmark: " + mark.anchor);
  }
}

/** One batch stages immutable records and switches the pointer. A compare conflict rolls back the whole batch. */
export async function publishBusinessMap(db: D1Database, candidate: BusinessMapCandidate, expectedVersion: string | null,
  inspect?: (documents: readonly BusinessMapDocument[]) => Promise<void>): Promise<BusinessMapDirectory> {
  verifyReferences(candidate);
  if (inspect) await inspect(candidate.documents);
  const { directory, documents } = candidate;
  const { ticker, publicationVersion } = directory;
  const statements = documents.map(doc => db.prepare(
    "INSERT INTO business_map_documents(ticker, document_id, payload) VALUES(?,?,?) ON CONFLICT(ticker,document_id) DO UPDATE SET payload=excluded.payload"
  ).bind(ticker, doc.documentId, JSON.stringify(doc)));
  statements.push(db.prepare(
    "INSERT INTO business_map_versions(ticker, version, directory) VALUES(?,?,?) ON CONFLICT(ticker,version) DO UPDATE SET directory=excluded.directory"
  ).bind(ticker, publicationVersion, JSON.stringify(directory)));
  statements.push(db.prepare(
    "INSERT INTO business_map_current(ticker, version, expected_version) VALUES(?,?,?) ON CONFLICT(ticker) DO UPDATE SET version=excluded.version, expected_version=excluded.expected_version WHERE version!=excluded.version"
  ).bind(ticker, publicationVersion, expectedVersion));
  try {
    await db.batch(statements);
  } catch (error) {
    if (/immutable business map|business map current version changed/.test(String(error))) throw new BusinessMapPublicationError(String(error), 409);
    throw error;
  }
  return directory;
}

export async function readBusinessMapDirectory(db: D1Database, ticker: string): Promise<BusinessMapDirectory | null> {
  const value = await db.prepare(
    "SELECT directory FROM business_map_current JOIN business_map_versions USING(ticker, version) WHERE ticker=?"
  ).bind(ticker).first<string>("directory");
  return value ? JSON.parse(value) as BusinessMapDirectory : null;
}

export async function readBusinessMapDirectoryVersion(db: D1Database, ticker: string, version: string): Promise<BusinessMapDirectory | null> {
  const value = await db.prepare(
    "SELECT directory FROM business_map_versions WHERE ticker=? AND version=?"
  ).bind(ticker, version).first<string>("directory");
  return value ? JSON.parse(value) as BusinessMapDirectory : null;
}

export async function listBusinessMapVersions(db: D1Database, ticker: string): Promise<BusinessMapVersionsResponse> {
  const rows = (await db.prepare(`SELECT v.version,
      json_valid(v.directory) AS valid_json,
      json_extract(v.directory, '$.periodEnd') AS period_end,
      json_array_length(v.directory, '$.businesses') AS business_count,
      CASE WHEN c.version IS NOT NULL THEN 1 ELSE 0 END AS is_current
    FROM business_map_versions v
    LEFT JOIN business_map_current c ON c.ticker = v.ticker AND c.version = v.version
    WHERE v.ticker = ?
    ORDER BY is_current DESC, v.rowid DESC
    LIMIT 50`)
    .bind(ticker)
    .all<{ version: string; valid_json: number; period_end: string | null; business_count: number | null; is_current: number }>()
    .catch(() => ({ results: [] }))).results;

  const versions: BusinessMapVersionSummary[] = [];
  let currentVersion: string | null = null;
  for (const row of rows) {
    if (row.valid_json !== 1) continue;
    const isCurrent = row.is_current === 1;
    if (isCurrent) currentVersion = row.version;
    versions.push({
      publicationVersion: row.version,
      periodEnd: typeof row.period_end === "string" ? row.period_end : "",
      businessCount: typeof row.business_count === "number" ? row.business_count : 0,
      isCurrent,
    });
  }
  return {
    schemaVersion: "business-map-versions.v1",
    ticker,
    currentVersion: currentVersion ?? versions[0]?.publicationVersion ?? null,
    versions,
  };
}

export async function readBusinessMapDocument(db: D1Database, ticker: string, version: string, documentId: string): Promise<BusinessMapDocument | null> {
  const value = await db.prepare(`SELECT d.payload FROM business_map_documents d
    JOIN business_map_versions v ON v.ticker=d.ticker
    WHERE d.ticker=? AND v.version=? AND d.document_id=?
    AND EXISTS (SELECT 1 FROM json_each(v.directory,'$.businesses') b WHERE json_extract(b.value,'$.documentId')=d.document_id)`)
    .bind(ticker, version, documentId).first<string>("payload");
  return value ? JSON.parse(value) as BusinessMapDocument : null;
}
