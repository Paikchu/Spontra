import type { AnalysisEnv } from "../../operations.ts";
import { sha256 } from "../../lib/sha256.ts";
import {
  MATERIAL_READ_BYTES,
  type MaterialBlock,
  type MaterialCoverage,
  type MaterialFiling,
  type MaterialIndexedBlock,
  type MaterialSnapshot,
  type MaterialSource,
  type MaterialTable,
  type ParsedMaterialDocument,
} from "./contract.ts";
import { planMaterialMarkdown, type MaterialKeptBlock, type MarkdownPlan } from "./document.ts";

type MarkdownStore = Pick<AnalysisEnv["SEC_FILINGS"], "get">;
type IndexFields = Pick<MaterialSnapshot, "markdown" | "blocks" | "toc">;

/**
 * Reserve stable byte ranges for existing readers without writing a second
 * multi-megabyte copy of the filing. Pi consumes the source projection directly.
 */
export async function indexMaterialBlocks(
  key: string,
  filing: MaterialFiling,
  sources: MaterialSource[],
  tables: MaterialTable[],
  allBlocks: MaterialBlock[],
  kept: MaterialKeptBlock[],
  coverage: MaterialCoverage,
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

/** Pre-slice indexes have no receipt pointers. Their compact companion
 * keeps references to existing extracts and only otherwise lost blocks.
 * Never mutate a pinned index, and verify every recovered block below. */
export const blockIndexKey = (snapshot: MaterialSnapshot) => snapshot.markdown.key + ".blocks.v1.json.gz";
type BlockIndex = { version: string; receipts: Record<string, string>; blocks: Record<string, string> };

async function archivedBlocks(store: MarkdownStore, snapshot: MaterialSnapshot): Promise<BlockIndex> {
  const file = await store.get(blockIndexKey(snapshot));
  if (!file) throw new Error("MATERIAL_BLOCK_INDEX_MISSING:" + snapshot.ref.version);
  const buffer = await file.arrayBuffer();
  const input = new ReadableStream<BufferSource>({
    start(out) {
      out.enqueue(buffer);
      out.close();
    },
  });
  const index = await new Response(input.pipeThrough(new DecompressionStream("gzip"))).json<BlockIndex>();
  if (index.version !== snapshot.ref.version || !index.receipts || !index.blocks)
    throw new Error("MATERIAL_BLOCK_INDEX_MISMATCH");
  const prefix = "sec-materials/v1/" + snapshot.ref.ticker + "/" + snapshot.ref.accession + "/extracted/";
  if (Object.values(index.receipts).some((k) => !k.startsWith(prefix))) throw new Error("MATERIAL_RECEIPT_SCOPE");
  return index;
}

/** Replay the exact recorded order, including prior duplicate/omission decisions. */
export async function restoreMarkdownPlan(
  store: Pick<MarkdownStore, "get">,
  snapshot: MaterialSnapshot,
): Promise<MarkdownPlan> {
  const { filing, documents, tables, coverage, markdown, toc } = snapshot;
  const legacy =
    !markdown.sourceReceipts && snapshot.blocks.some((b) => b.range && b.text === null)
      ? await archivedBlocks(store, snapshot)
      : undefined;
  const external = new Map<string, string>();
  const need = new Set(snapshot.blocks.filter((b) => b.range && b.text === null).map((b) => b.id));
  for (const [documentId, key] of Object.entries(markdown.sourceReceipts ?? legacy?.receipts ?? {})) {
    const object = await store.get(key);
    if (!object) throw new Error("MARKDOWN_RECEIPT_MISSING:" + documentId);
    const parsed: ParsedMaterialDocument = JSON.parse(await object.text());
    if (parsed.coverage.documentId !== documentId) throw new Error("MARKDOWN_RECEIPT_MISMATCH:" + documentId);
    for (const block of parsed.blocks)
      if (block.documentId === documentId && need.has(block.id)) external.set(block.id, block.text);
  }
  for (const [id, text] of Object.entries(legacy?.blocks ?? {})) if (need.has(id)) external.set(id, text);
  const ordered = snapshot.blocks.filter((b) => b.range).sort((a, b) => a.range!.anchorOffset - b.range!.anchorOffset);
  const kept: MaterialKeptBlock[] = [];
  let section = 0;
  for (const block of ordered) {
    const range = block.range!;
    while (toc[section + 1] && toc[section + 1]!.offset <= range.anchorOffset) section++;
    const entry = toc[section];
    const text = block.text ?? external.get(block.id);
    if (!entry || text === undefined || (await sha256(text)) !== range.sha256)
      throw new Error("MARKDOWN_BLOCK_MISMATCH:" + block.id);
    kept.push({ block: { ...block, text }, section: entry.title, sectionKind: entry.kind });
  }
  const plan = planMaterialMarkdown(filing, documents, tables, kept, coverage.duplicates, coverage.excluded, true);
  if (plan.bytes !== markdown.bytes || plan.chars !== markdown.chars) throw new Error("MARKDOWN_LAYOUT_MISMATCH");
  for (const block of ordered) {
    const range = plan.ranges.get(block.id);
    if (
      range?.anchorOffset !== block.range!.anchorOffset ||
      range?.offset !== block.range!.offset ||
      range?.length !== block.range!.length
    ) {
      throw new Error("MARKDOWN_RANGE_MISMATCH:" + block.id);
    }
  }
  return plan;
}

// Consumers such as business research read many small ranges from the same
// pinned snapshot during one request. Keep only verified immutable pieces,
// never an R2 body or a second entire Markdown file.
const rangePlans = new WeakMap<MaterialSnapshot, WeakMap<MarkdownStore, Promise<MarkdownPlan>>>();
function rangePlan(store: MarkdownStore, snapshot: MaterialSnapshot) {
  let cached = rangePlans.get(snapshot);
  if (!cached) {
    cached = new WeakMap();
    rangePlans.set(snapshot, cached);
  }
  let pending = cached.get(store);
  if (!pending) {
    pending = restoreMarkdownPlan(store, snapshot);
    cached.set(store, pending);
    void pending.catch(() => cached.delete(store));
  }
  return pending;
}

/** Generate the compatibility download or a bounded range on demand. A
 * read must not recreate a retired multi-megabyte object in the SEC archive. */
export async function getMaterialMarkdown(
  env: { SEC_FILINGS: MarkdownStore },
  snapshot: MaterialSnapshot,
  range?: { offset: number; length: number },
) {
  const store = env.SEC_FILINGS;
  // Older files remain readable during the migration. The full-text reader uses indexed passages directly.
  if (!snapshot.markdown.sourceReceipts) {
    const old = await store.get(snapshot.markdown.key, range ? { range } : undefined);
    if (old) return old;
  }
  const plan = await (range ? rangePlan(store, snapshot) : restoreMarkdownPlan(store, snapshot));
  const encoder = new TextEncoder();
  if (range) {
    const bytes = new Uint8Array(Math.min(range.length, Math.max(0, plan.bytes - range.offset)));
    let at = 0;
    for (const { text } of plan.pieces) {
      const piece = encoder.encode(text);
      const start = Math.max(0, range.offset - at);
      const end = Math.min(piece.length, range.offset + bytes.length - at);
      if (end > start) bytes.set(piece.subarray(start, end), at + start - range.offset);
      at += piece.length;
      if (at >= range.offset + bytes.length) break;
    }
    return new Response(bytes);
  }
  let index = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        const piece = plan.pieces[index++];
        if (!piece) controller.close();
        else controller.enqueue(encoder.encode(piece.text));
      },
    }),
    { headers: { "Content-Type": "text/markdown; charset=utf-8" } },
  );
}
