import type { AnalysisEnv } from "../../operations.ts";
import { sha256 } from "../../lib/sha256.ts";
import {
  MATERIAL_READ_BYTES, type MaterialBlock, type MaterialCoverage, type MaterialFiling,
  type MaterialIndexedBlock, type MaterialSnapshot, type MaterialSource, type MaterialTable,
  type ParsedMaterialDocument,
} from "./contract.ts";
import { planMaterialMarkdown, type MaterialKeptBlock, type MarkdownPlan } from "./document.ts";

type MarkdownStore = Pick<AnalysisEnv["SEC_FILINGS"], "get"> & Partial<Pick<AnalysisEnv["SEC_FILINGS"], "put">>;
type IndexFields = Pick<MaterialSnapshot, "markdown" | "blocks" | "toc">;

/**
 * Reserve stable byte ranges for existing readers without writing a second
 * multi-megabyte copy of the filing. Pi consumes the source projection directly.
 */
export async function indexMaterialBlocks(
  key: string, filing: MaterialFiling, sources: MaterialSource[], tables: MaterialTable[],
  allBlocks: MaterialBlock[], kept: MaterialKeptBlock[], coverage: MaterialCoverage,
  receipts: ReadonlyMap<string, string>,
): Promise<IndexFields> {
  const plan = planMaterialMarkdown(filing, sources, tables, kept, coverage.duplicates, coverage.excluded);
  const sourceReceipts: Record<string, string> = {};
  const blocks: MaterialIndexedBlock[] = [];
  for (const block of allBlocks) {
    const { text, ...meta } = block;
    const range = plan.ranges.get(block.id) ?? null;
    if (range) range.sha256 = await sha256(text);
    const receipt = receipts.get(block.documentId);
    if (range && receipt && (block.kind === "code" || range.length > MATERIAL_READ_BYTES)) {
      sourceReceipts[block.documentId] = receipt;
      if (block.kind !== "code") meta.readingText ??= text;
      blocks.push({ ...meta, range, storage: "markdown", text: null });
    } else {
      blocks.push({ ...meta, range, storage: "inline", text });
    }
  }
  return { markdown: { key, bytes: plan.bytes, chars: plan.chars, sourceReceipts }, blocks, toc: plan.toc };
}

/** Replay the exact recorded order, including prior duplicate/omission decisions. */
export async function restoreMarkdownPlan(store: Pick<MarkdownStore, "get">, snapshot: MaterialSnapshot): Promise<MarkdownPlan> {
  const { filing, documents, tables, coverage, markdown, toc } = snapshot;
  const external = new Map<string, string>();
  for (const [documentId, key] of Object.entries(markdown.sourceReceipts ?? {})) {
    const object = await store.get(key);
    if (!object) throw new Error("MARKDOWN_RECEIPT_MISSING:" + documentId);
    const parsed: ParsedMaterialDocument = JSON.parse(await object.text());
    if (parsed.coverage.documentId !== documentId) throw new Error("MARKDOWN_RECEIPT_MISMATCH:" + documentId);
    for (const block of parsed.blocks) if (block.documentId === documentId) external.set(block.id, block.text);
  }
  const ordered = snapshot.blocks.filter(b => b.range).sort((a, b) => a.range!.anchorOffset - b.range!.anchorOffset);
  const kept: MaterialKeptBlock[] = [];
  let section = 0;
  for (const block of ordered) {
    const range = block.range!;
    while (toc[section + 1] && toc[section + 1]!.offset <= range.anchorOffset) section++;
    const entry = toc[section];
    const text = block.text ?? external.get(block.id);
    if (!entry || text === undefined || await sha256(text) !== range.sha256) throw new Error("MARKDOWN_BLOCK_MISMATCH:" + block.id);
    kept.push({ block: { ...block, text }, section: entry.title, sectionKind: entry.kind });
  }
  const plan = planMaterialMarkdown(filing, documents, tables, kept, coverage.duplicates, coverage.excluded);
  if (plan.bytes !== markdown.bytes || plan.chars !== markdown.chars) throw new Error("MARKDOWN_LAYOUT_MISMATCH");
  for (const block of ordered) {
    const range = plan.ranges.get(block.id);
    if (range?.anchorOffset !== block.range!.anchorOffset || range?.offset !== block.range!.offset || range?.length !== block.range!.length) {
      throw new Error("MARKDOWN_RANGE_MISMATCH:" + block.id);
    }
  }
  return plan;
}

/** Old versions already have a file. Only an explicit compatibility read builds and caches a new one. */
export async function getMaterialMarkdown(
  env: { SEC_FILINGS: MarkdownStore }, snapshot: MaterialSnapshot, range?: { offset: number; length: number },
) {
  const store = env.SEC_FILINGS;
  const { key, sourceReceipts } = snapshot.markdown;
  const read = () => store.get(key, range ? { range } : undefined);
  const existing = await read();
  if (existing || !sourceReceipts) return existing;
  const plan = await restoreMarkdownPlan(store, snapshot);
  if (!store.put) {
    const bytes = new TextEncoder().encode(plan.pieces.map(p => p.text).join(""));
    return new Response(range ? bytes.slice(range.offset, range.offset + range.length) : bytes);
  }
  const stream = new FixedLengthStream(plan.bytes);
  const writer = stream.writable.getWriter(), encoder = new TextEncoder();
  const put = store.put(key, stream.readable, { httpMetadata: { contentType: "text/markdown; charset=utf-8" } });
  void put.catch(error => writer.abort(error).catch(() => undefined));
  try {
    for (const piece of plan.pieces) await writer.write(encoder.encode(piece.text));
    await writer.close();
    await put;
  } catch (error) {
    await writer.abort(error).catch(() => undefined);
    await put.catch(() => undefined);
    throw error;
  } finally { writer.releaseLock(); }
  return read();
}
