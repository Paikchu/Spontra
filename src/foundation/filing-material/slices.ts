import type { MaterialIndexedBlock, MaterialSnapshot } from "./contract.ts";

const TEXT_TARGET = 3_000;
const LONG_PASSAGE = 12_000;
const CONTEXT_LIMIT = 3_000;

type Passage = { block: MaterialIndexedBlock; text: string };

export type SourceSlice = {
  kind: "text" | "table" | "image";
  documentId: string;
  filename: string;
  title: string;
  page: number | null;
  /** Only the owning slice lists these refs. Nearby context is repeated for reading, not counted twice. */
  refs: string[];
  content: string;
};

function passage(block: MaterialIndexedBlock): Passage {
  const text = block.readingText ?? block.text;
  if (text === null) throw new Error("SOURCE_PASSAGE_NOT_LOADED:" + block.id);
  return { block, text };
}

function marked({ block, text }: Passage): string {
  return "[source: " + block.id + "]\n" + text;
}

function samePage(a: MaterialIndexedBlock, b: MaterialIndexedBlock) {
  return a.documentId === b.documentId && a.locator.page === b.locator.page;
}

function nearby(blocks: MaterialIndexedBlock[], index: number, step: -1 | 1): Passage[] {
  const count = step < 0 ? 4 : 3;
  const context: Passage[] = [];
  let length = 0;
  for (let i = 1; i <= count; i++) {
    const other = blocks[index + i * step];
    if (!other || other.kind !== "paragraph" || !samePage(other, blocks[index]!)) break;
    const p = passage(other);
    if (length + p.text.length > CONTEXT_LIMIT) break;
    context.push(p);
    length += p.text.length;
  }
  return step < 0 ? context.reverse() : context;
}

/** Plain TXT filings may arrive as a single multi-megabyte block. Keep the same ref across continuations. */
function* splitLongPassage(text: string): Generator<string> {
  let start = 0;
  while (text.length - start > LONG_PASSAGE) {
    const limit = start + LONG_PASSAGE;
    let end = text.lastIndexOf("\n", limit - 1) + 1;
    if (end <= start) end = text.lastIndexOf(" ", limit - 1) + 1;
    if (end <= start) end = limit;
    if (/[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
    yield text.slice(start, end);
    start = end;
  }
  yield text.slice(start);
}

/** Use the accession's source order, including identical paragraphs in different contexts. */
export function buildSourceSlices(snapshot: MaterialSnapshot): SourceSlice[] {
  const blocks = snapshot.blocks.filter(block => block.kind !== "code");
  const slices: SourceSlice[] = [];
  let pending: Passage[] = [];
  let size = 0;
  function emit(items: Passage[], kind: SourceSlice["kind"], before: Passage[] = [], after: Passage[] = []) {
    const first = items[0]!.block;
    const lines = [first.filename + (first.locator.page === null ? "" : " · page " + first.locator.page)];
    if (before.length) lines.push("[preceding context]", ...before.map(marked));
    if (kind === "table") lines.push("[table]");
    lines.push(...items.map(marked));
    if (after.length) lines.push("[following context]", ...after.map(marked));
    slices.push({
      kind, documentId: first.documentId, filename: first.filename, page: first.locator.page,
      title: first.title, refs: items.map(p => p.block.id), content: lines.join("\n\n") + "\n",
    });
  }
  function flush() {
    if (pending.length) emit(pending, "text");
    pending = [];
    size = 0;
  }
  blocks.forEach((block, i) => {
    const item = passage(block);
    if (block.kind !== "paragraph") {
      flush();
      if (block.kind === "table") emit([item], "table", nearby(blocks, i, -1), nearby(blocks, i, 1));
      else emit([item], "image");
      return;
    }
    if (pending.length && (!samePage(pending[0]!.block, block) || size + item.text.length > TEXT_TARGET
      || /^(?:part\s+[IVX]+\b|item\s+\d+[A-Z]?\b|note\s+\d+\b)/i.test(item.text))) flush();
    if (item.text.length > LONG_PASSAGE) {
      for (const text of splitLongPassage(item.text)) emit([{ block, text }], "text");
      return;
    }
    pending.push(item);
    size += item.text.length;
  });
  flush();
  return slices;
}
