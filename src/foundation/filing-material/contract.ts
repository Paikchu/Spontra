import type { FilingTable, FilingFactRow } from "./filing-content-contract.ts";

export const MATERIAL_VERSION = "filing-material.v1";
// Frozen identity of the archived source grids. Independent of how an agent reads them.
export const MATERIAL_LAYOUT_VERSION = "source-slices.v1";
export const MATERIAL_READ_BYTES = 64_000;
export const MATERIAL_ARCHIVE_INVENTORY_VERSION = "sec-primary-lazy-attachments.v2";
export type MaterialRef = { ticker: string; accession: string; version: string };
export type MaterialAttachmentTier = "lazy-exhibit" | "lazy-pdf" | "lazy-image" | "lazy-archive";
export type MaterialAttachmentEntry = {
  id: string;
  filename: string;
  type: string;
  description: string;
  contentType: string;
  url: string;
  bytes: number | null;
  start: number | null;
  end: number | null;
  container: string | null;
  tier: MaterialAttachmentTier;
};
export type MaterialFiling = {
  ticker: string; accession: string; cik: string; form: string; filedAt: string; reportDate: string;
  companyName: string; primaryDocument: string; documentUrl: string; indexUrl: string;
  acceptedAt?: string; items?: string;
};
export type MaterialSource = {
  id: string; filename: string; type: string; url: string; contentType: string;
  rawKey: string; sha256: string; bytes: number; container: string | null;
};
export type MaterialBlock = {
  id: string; documentId: string; filename: string; sourceUrl: string; title: string; path: string[];
  kind: "paragraph" | "table" | "image" | "code"; text: string; tableId: string | null;
  /** Source cells before CSV normalization, or a long passage stored separately from the export. */
  readingText?: string;
  /** Text offsets refer to the decoded original, never to the UTF-8 Markdown byte range. */
  locator: { start: number | null; end: number | null; page: number | null };
};
export type MaterialTextRange = { anchorOffset: number; offset: number; length: number; chars: number; sha256: string };
export type MaterialIndexedBlock = Omit<MaterialBlock, "text"> & { range: MaterialTextRange | null } & (
  | { storage: "inline"; text: string }
  | { storage: "markdown"; text: null }
);
export type MaterialMarkdown = {
  key: string; bytes: number; chars: number;
  /** Absent on previously materialized exports. Pins the exact extraction receipts used for a lazy export. */
  sourceReceipts?: Record<string, string>;
};
export type MaterialTable = {
  tableId: string; documentId: string; title: string; description: string; filename: string;
  /** Legacy snapshots may name a redundant object. The verified CSV is inline. */
  csvKey?: string; csv: string; sha256: string; sourceUrl: string; anchor: string;
  form: string; filedAt: string; reportDate: string; table: FilingTable;
};
export type MaterialDocumentCoverage = {
  documentId: string; filename: string; sourceTextChars: number; retainedTextChars: number;
  sourceTables: number; retainedTables: number; sourceImages: number; retainedImages: number;
  pages: number; retainedPages: number; issues: string[];
  reconciliation?: { method: "human-source-reconciliation.v1"; receiptKey: string; sourceSha256: string; candidateSha256: string; reviewer: string; reviewedAt: string; failedExtractionKey: string; originalIssues: string[] };
  htmlBaseline?: {
    method: "independent-raw-token-inventory.v1";
    textLeaves: number; mappedLeaves: number; textChars: number; mappedTextChars: number;
    tables: number; mappedTables: number; images: number; mappedImages: number;
  };
};
export type ParsedMaterialDocument = {
  blocks: MaterialBlock[]; tables: MaterialTable[]; facts: FilingFactRow[];
  coverage: MaterialDocumentCoverage;
};
export type MaterialArchiveInventory = {
  inventoryVersion: typeof MATERIAL_ARCHIVE_INVENTORY_VERSION;
  directory: { url: string; rawKey: string; sha256: string; files: string[] };
  excluded: Array<{
    filename: string;
    reason:
      | "archived-as-complete-submission"
      | "sec-generated-filing-index"
      | "sec-generated-filing-header-index"
      | "sec-generated-xbrl-viewer"
      | "sec-technical-xbrl-package";
  }>;
};
export type MaterialCoverage = {
  expectedDocuments: number; archivedDocuments: number; documents: MaterialDocumentCoverage[];
  sourceBlocks: number; retainedBlocks: number; duplicates: Array<{ blockId: string; target: string }>;
  excluded: Array<{ blockId: string; reason: string }>; tableCells: number; checkedCells: number;
  issues: string[];
  archiveInventory?: MaterialArchiveInventory;
};
export type MaterialSnapshot = {
  format: "filing-material.index.v2";
  ref: MaterialRef; filing: MaterialFiling; createdAt: string; documents: MaterialSource[];
  blocks: MaterialIndexedBlock[]; tables: MaterialTable[]; facts: FilingFactRow[];
  markdown: MaterialMarkdown; toc: Array<{ anchor: string; title: string; chars: number; offset: number; kind?: "primary" | "exhibit" | "technical" }>;
  coverage: MaterialCoverage;
  attachments?: MaterialAttachmentEntry[];
};
export type MaterialExtractFile = {
  filename: string;
  type: string;
  status: "pending" | "extracting" | "done" | "failed";
  container?: string | null;
};
export type MaterialState =
  | { status: "preparing"; filing: MaterialFiling; progress: string; files?: MaterialExtractFile[]; updatedAt?: string; stalled?: boolean }
  | { status: "blocked"; filing: MaterialFiling; issues: string[]; files?: MaterialExtractFile[] }
  | { status: "ready"; ref: MaterialRef; filing: MaterialFiling; snapshotKey: string; markdownKey: string; preparedAt: string; preparationVersion: string };

export type MaterialPage = {
  ref: MaterialRef; text: string; blockIds: string[]; nextCursor: string | null;
  toc: MaterialSnapshot["toc"];
};
