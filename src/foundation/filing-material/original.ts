import type { AnalysisEnv } from "../../operations.ts";
import { parseMarkup, nodeText } from "../financials/runtime/disclosure-extraction.ts";
import { sourceTableText, tableGrid } from "../financials/runtime/table-grid.ts";
import { readSourceBytes } from "./archive.ts";
import { decodeSourceText } from "./codec.ts";
import type { MaterialIndexedBlock, MaterialSnapshot, MaterialSource } from "./contract.ts";
import { getMaterialMarkdown } from "./markdown.ts";
import { sha256 } from "../../lib/sha256.ts";

type SourceEnv = Pick<AnalysisEnv, "SEC_FILINGS">;
type Range = { start: number | null; end: number | null };

function textDocument(source: MaterialSource) {
  return source.type !== "SUBMISSION" && (/^text\/|application\/(?:xhtml\+xml|xml)/i.test(source.contentType)
    || /\.(?:html?|txt|xml)$/i.test(source.filename));
}

function originalRange(text: string, range: Range) {
  const { start, end } = range;
  if (start === null || end === null || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
    || start < 0 || end > text.length || start >= end) throw new Error("INVALID_ORIGINAL_RANGE");
  return text.slice(start, end);
}

// Pre-slice PDF/image snapshots only store very large transcriptions in a byte range.
// Never treat a page locator as a text offset, or a byte offset as a JS string index.
async function legacyTranscription(env: SourceEnv, snapshot: MaterialSnapshot, block: MaterialIndexedBlock) {
  const range = block.range;
  if (!range) throw new Error("TRANSCRIPTION_RANGE_MISSING:" + block.id);
  const obj = await getMaterialMarkdown(env, snapshot, {offset:range.offset, length:range.length});
  if (!obj) throw new Error("TRANSCRIPTION_MISSING:" + block.id);
  const bytes = new Uint8Array(await obj.arrayBuffer());
  if (bytes.length !== range.length || await sha256(bytes) !== range.sha256) throw new Error("TRANSCRIPTION_MISMATCH:" + block.id);
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/** Old pinned snapshots remain immutable. Reconstruct just their missing views from the verified archive. */
export async function withSourceReadings(env: SourceEnv, snapshot: MaterialSnapshot): Promise<MaterialSnapshot> {
  const missing = new Map<string, number[]>();
  snapshot.blocks.forEach((block, i) => {
    if (block.kind === "code" || block.readingText !== undefined) return;
    if (block.kind !== "table" && block.storage === "inline") return;
    const group = missing.get(block.documentId) ?? [];
    group.push(i);
    missing.set(block.documentId, group);
  });
  if (!missing.size) return snapshot;
  const blocks = snapshot.blocks.slice();
  for (const [documentId, indices] of missing) {
    const source = snapshot.documents.find(item => item.id === documentId);
    if (!source) throw new Error("ORIGINAL_DOCUMENT_MISSING:" + documentId);
    const text = textDocument(source) ? decodeSourceText(await readSourceBytes(env, source)) : null;
    for (const i of indices) {
      const block = blocks[i]!;
      let readingText: string;
      if (text === null || block.locator.page !== null) {
        readingText = block.text ?? await legacyTranscription(env, snapshot, block);
      } else {
        const raw = originalRange(text, block.locator);
        if (block.kind === "table") {
          const table = parseMarkup(raw).nodes.find(n => n.local === "table" && n.start === 0 && n.end === raw.length);
          if (!table) throw new Error("ORIGINAL_TABLE_RANGE_MISMATCH:" + block.id);
          readingText = sourceTableText(tableGrid(table));
        } else {
          readingText = /<html\b/i.test(text) ? nodeText(parseMarkup(raw).root, { blocks: true, documentTextMode: true }) : raw;
        }
      }
      if (!readingText.trim()) throw new Error("EMPTY_ORIGINAL_PASSAGE:" + block.id);
      blocks[i] = { ...block, readingText };
    }
  }
  return { ...snapshot, blocks };
}

export type OriginalRequest = { ref: string; accession?: string; cursor?: string; maxChars?: number };

/** Literal filing markup, restricted to one pinned source id. No URL or storage key comes from the model. */
export async function readFilingOriginal(env: SourceEnv, snapshots: readonly MaterialSnapshot[], request: OriginalRequest) {
  const { ref, accession, cursor, maxChars = 6_000 } = request;
  const matches = snapshots.flatMap(snapshot => {
    if (accession && snapshot.ref.accession !== accession) return [];
    const fact = snapshot.facts.find(item => item.factId === ref);
    const block = snapshot.blocks.find(item => item.id === (fact?.passageId ?? ref));
    return block ? [{ snapshot, block, fact }] : [];
  });
  if (matches.length !== 1) throw new Error(matches.length ? "AMBIGUOUS_ORIGINAL: specify accession" : "UNKNOWN_ORIGINAL_REF");
  const { snapshot, block, fact } = matches[0]!;
  const source = snapshot.documents.find(item => item.id === block.documentId);
  if (!source || !textDocument(source) || block.locator.page !== null || (block.kind === "code" && !fact?.sourceLocator)) {
    throw new Error("NO_TEXT_ORIGINAL: use the cited page or transcription");
  }
  const prefix = [snapshot.ref.accession, snapshot.ref.version, ref, ""].join(":");
  const token = cursor === undefined ? "0" : cursor.startsWith(prefix) ? cursor.slice(prefix.length) : "";
  const start = Number(token);
  if (!/^(0|[1-9]\d*)$/.test(token) || !Number.isSafeInteger(start)) throw new Error("INVALID_ORIGINAL_CURSOR");
  if (!Number.isSafeInteger(maxChars) || maxChars < 2) throw new Error("INVALID_ORIGINAL_LIMIT");
  const decoded = decodeSourceText(await readSourceBytes(env, source));
  const range = fact?.sourceLocator ?? block.locator;
  const original = originalRange(decoded, range);
  if (start >= original.length || /[\uDC00-\uDFFF]/.test(original[start]!)) throw new Error("INVALID_ORIGINAL_CURSOR");
  let end = Math.min(original.length, start + Math.min(maxChars, 24_000));
  if (end < original.length && /[\uD800-\uDBFF]/.test(original[end - 1]!)) end--;
  return {
    ref, material: snapshot.ref, passage: block.id, filename: source.filename, url: source.url, sha256: source.sha256,
    range: { start: range.start, end: range.end, unit: "UTF-16" }, text: original.slice(start, end),
    nextCursor: end < original.length ? prefix + end : null,
  };
}
