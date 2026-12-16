import type { MaterialSnapshot } from "./contract.ts";

export const FULL_TEXT_FORMAT = "sec-fulltext.v1";

/** One continuous view per accession. Source IDs remain stable across the
 * reading pass, numeric index, independent review and published links. */
export function filingFullText(snapshot: MaterialSnapshot) {
  const lines: string[] = [];
  const refs = new Set<string>();
  const documents = new Set<string>();
  let previous: string | undefined;
  let page: number | null = null;
  for (const block of snapshot.blocks) {
    if (block.kind === "code") continue;
    const text = block.readingText ?? block.text;
    if (text === null) throw new Error("SOURCE_PASSAGE_NOT_LOADED:" + block.id);
    if (previous !== block.documentId) {
      const file = snapshot.documents.find(d => d.id === block.documentId);
      lines.push("=== " + (file?.type ?? snapshot.filing.form) + " · " + block.filename + " ===");
      documents.add(block.filename);
      previous = block.documentId;
      page = null;
    }
    if (block.locator.page !== page) {
      page = block.locator.page;
      if (page !== null) lines.push("[page " + page + "]");
    }
    lines.push("[" + block.id + "] " + (block.kind === "table" ? "\n" : "") + text);
    refs.add(block.id);
  }
  return { content: lines.join("\n\n"), refs, documents: [...documents] };
}
