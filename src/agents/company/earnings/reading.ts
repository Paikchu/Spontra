import { Buffer } from "node:buffer";
import { embeddedBytes } from "../../../foundation/filing-material/attachment.ts";
import { sourceMimeType } from "../../../foundation/filing-material/codec.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { ReadingInput } from "../../../ai/pi/reading.ts";
import type { MaterialAttachmentEntry, MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";

export function isResultsExhibit(entry: MaterialAttachmentEntry) {
  return /^EX-99/i.test(entry.type.trim()) || /(?:^|[-_./])ex-?99/i.test(entry.filename) ||
    /(?:earnings|financial results|results of operations) (?:release|presentation)/i.test(entry.description);
}

/** Include images actually referenced in the earnings disclosure. Do not
 * follow arbitrary links in an untrusted filing. */
export function resultsGraphics(material: MaterialSnapshot) {
  const owners = new Set(material.documents.filter(d => /^EX-99/i.test(d.type) ||
    (/^(?:8-K|6-K)(?:\/A)?$/i.test(material.filing.form) && d.filename === material.filing.primaryDocument)).map(d => d.id));
  const graphics = new Map((material.attachments ?? []).filter(e => e.tier === "lazy-image").map(e => [e.url, e]));
  return material.blocks.flatMap(block => {
    if (!owners.has(block.documentId) || block.kind !== "image") return [];
    const url = /\]\((.*)\)$/.exec(block.readingText ?? block.text ?? "")?.[1];
    const entry = url && graphics.get(url);
    if (!entry) return [];
    graphics.delete(entry.url);
    return [{ ref: block.id, entry }];
  });
}

export function graphicInputs(env: AnalysisEnv, material: MaterialSnapshot, id: string, items: ReturnType<typeof resultsGraphics>) {
  const inputs: ReadingInput[] = [];
  for (let i = 0; i < items.length; i += 4) {
    const batch = items.slice(i, i + 4);
    inputs.push({
      id: id + " · exhibit graphics",
      version: material.ref.version,
      files: batch.map(g => g.entry.filename),
      text: batch.map(g => "[" + g.ref + "] " + g.entry.filename).join("\n"),
      images: async () => Promise.all(batch.map(async ({ entry }) => {
        const bytes = await embeddedBytes(env, material, entry);
        if (!bytes?.length) throw Error("MISSING_EARNINGS_GRAPHIC:" + entry.filename);
        return { type: "image" as const, mimeType: sourceMimeType(entry.filename), data: Buffer.from(bytes).toString("base64") };
      })),
    });
  }
  return inputs;
}

type ReadRequest = { cursor?: string; useVision?: boolean; pages?: string };
type ExhibitPage = {
  mode: string;
  sources: Array<{ ref: string; text: string }>;
  totalPages: number | null;
  nextCursor: string | null;
};

/** Existing archives may have deferred an EX-99 PDF or image. Consume the
 * entire cursor chain, including pages beyond the OCR tool's per-call limit. */
export async function completeExhibit(entry: MaterialAttachmentEntry, read: (request: ReadRequest) => Promise<ExhibitPage>) {
  const failure = () => new Error("INCOMPLETE_EARNINGS_EXHIBIT:" + entry.filename);
  const parts: string[] = [];
  const pdf = entry.tier === "lazy-pdf";
  const image = entry.tier === "lazy-image";
  let expected: number | null = null;
  let cursor: string | undefined;
  do {
    const page = await read({ cursor, useVision: image });
    if (page.mode === "zip-index" || !page.sources.length) throw failure();
    expected ??= page.totalPages;
    for (const item of page.sources) {
      let source = item;
      const pageNumber = parts.length + 1;
      if (pdf && (page.mode === "vision" || !item.text.replace(/^\[Page [^\]]+\]/, "").trim())) {
        const rendered = await read({ useVision: true, pages: String(pageNumber) });
        if (rendered.sources.length !== 1) throw failure();
        source = rendered.sources[0]!;
      }
      if (!source.text.trim()) throw failure();
      parts.push("[" + source.ref + "] " + source.text);
    }
    if (page.nextCursor !== null && (!Number.isSafeInteger(Number(page.nextCursor)) ||
        Number(page.nextCursor) <= Number(cursor ?? 0))) throw failure();
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  if (pdf && (!expected || parts.length !== expected)) throw failure();
  return parts.join("\n\n");
}
