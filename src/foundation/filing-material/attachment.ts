import { Buffer } from "node:buffer";
import { unzipSync } from "fflate";
import { extractText } from "unpdf";
import type {
  MaterialAttachmentEntry,
  MaterialFiling,
  MaterialRef,
  MaterialSnapshot,
  MaterialSource,
} from "./contract.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { D1CacheStore } from "../storage/sec-cache.ts";
import { decodeUuencoded, sourceMimeType } from "./codec.ts";
import { createMaterialTable, MATERIAL_PARSER_VERSION, parseMaterialHtml, parseMaterialText } from "./runtime.ts";
import { MATERIAL_PREFIX, materialDigest } from "./store.ts";

export type AttachmentSourceItem = {
  sourceId: string;
  title: string;
  url: string;
  text: string;
};

export type AttachmentTableItem = {
  tableId: string;
  title: string;
  csv: string;
};

export type AttachmentReadResult = {
  ref: MaterialRef;
  attachment: MaterialAttachmentEntry;
  mode: "html" | "text" | "pdf-text" | "vision" | "zip-index";
  totalPages: number | null;
  pageRange: string | null;
  cacheKey: string;
  sources: AttachmentSourceItem[];
  tables: AttachmentTableItem[];
  text: string;
  nextCursor: string | null;
  note?: string;
};

type CachedParsedAttachment = {
  attachmentId: string;
  mode: AttachmentReadResult["mode"];
  totalPages: number | null;
  pageRange: string | null;
  chunks: AttachmentSourceItem[];
  tables: AttachmentTableItem[];
  note?: string;
  sourcesById: Record<string, { title: string; url: string; text: string }>;
};

const DEFAULT_MAX_CHARS = 24_000;
const HARD_MAX_CHARS = 48_000;
const CHUNK_TARGET_CHARS = 8_000;
const MAX_VISION_PAGES_PER_CALL = 4;

export function listFilingAttachments(snapshot: MaterialSnapshot): MaterialAttachmentEntry[] {
  return snapshot.attachments ?? [];
}

function resolveAttachment(
  snapshot: MaterialSnapshot,
  request: { attachmentId?: string; filename?: string },
): MaterialAttachmentEntry {
  const attachments = listFilingAttachments(snapshot);
  if (!attachments.length) {
    throw new Error(`Filing ${snapshot.ref.accession} has no lazy attachments; only the formal filing was archived.`);
  }
  const byId = request.attachmentId?.trim();
  if (byId) {
    const hit = attachments.find(a => a.id === byId);
    if (hit) return hit;
  }
  const byName = request.filename?.trim().toLowerCase();
  if (byName) {
    const hit = attachments.find(a => a.filename.toLowerCase() === byName)
      ?? attachments.find(a => a.filename.toLowerCase().split("/").pop() === byName);
    if (hit) return hit;
  }
  const available = attachments.slice(0, 12).map(a => `${a.id} (${a.filename}, ${a.type}, ${a.tier})`).join("; ");
  throw new Error(`Unknown attachment "${byId || byName || ""}". Available attachments: ${available}`);
}

function splitChunks(text: string, target = CHUNK_TARGET_CHARS): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= target) return [trimmed];
  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < trimmed.length) {
    let end = Math.min(trimmed.length, cursor + target);
    if (end < trimmed.length) {
      const newline = trimmed.lastIndexOf("\n", end);
      if (newline > cursor + Math.floor(target * 0.5)) end = newline;
    }
    const piece = trimmed.slice(cursor, end).trim();
    if (piece) chunks.push(piece);
    cursor = end;
  }
  return chunks;
}

function parsePageSelection(spec: string | undefined, totalPages: number): number[] {
  if (!spec?.trim()) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const pages = new Set<number>();
  for (const raw of spec.split(",")) {
    const part = raw.trim();
    if (!part) continue;
    const range = /^(\d+)\s*-\s*(\d+)$/.exec(part);
    if (range) {
      const start = Math.max(1, Number(range[1]));
      const end = Math.min(totalPages, Number(range[2]));
      for (let p = start; p <= end; p++) pages.add(p);
    } else if (/^\d+$/.test(part)) {
      const p = Number(part);
      if (p >= 1 && p <= totalPages) pages.add(p);
    }
  }
  if (!pages.size) {
    throw new Error(`Invalid page selector "${spec}" for PDF with ${totalPages} page(s). Use e.g. "1-5" or "2,4".`);
  }
  return [...pages].sort((a, b) => a - b);
}

/** Read only the indexed range in this filing's archived submission. A model
 * cannot choose a network URL, object key or arbitrary offset. */
export async function embeddedBytes(
  env: Pick<AnalysisEnv, "SEC_FILINGS">,
  snapshot: MaterialSnapshot,
  attachment: MaterialAttachmentEntry,
): Promise<Uint8Array | null> {
  const { start, end } = attachment;
  const submission = snapshot.documents.find(d => d.type === "SUBMISSION");
  if (!submission?.rawKey || start === null || end === null) return null;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > submission.bytes)
    throw new Error("INVALID_ATTACHMENT_RANGE:" + attachment.id);
  const ranged = await env.SEC_FILINGS.get(submission.rawKey, { range: { offset: start, length: end - start } });
  if (!ranged) return null;
  const slice = new Uint8Array(await ranged.arrayBuffer());
  if (slice.byteLength !== end - start) throw new Error("INCOMPLETE_ATTACHMENT_RANGE:" + attachment.id);
  return decodeUuencoded(slice);
}

async function loadAttachmentBytes(
  env: AnalysisEnv,
  snapshot: MaterialSnapshot,
  attachment: MaterialAttachmentEntry,
  fetcher?: typeof fetch,
): Promise<{ bytes: Uint8Array; sha256: string }> {
  const receiptKey = `filing-material:attachment-raw:v1:${snapshot.filing.ticker}:${snapshot.filing.accession}:${attachment.id}`;
  const cache = env.DB ? new D1CacheStore(env.DB) : null;
  if (cache) {
    const existing = (await cache.getCache<{ rawKey: string; sha256: string }>(receiptKey))?.payload;
    if (existing?.rawKey && existing.sha256) {
      const obj = await env.SEC_FILINGS.get(existing.rawKey);
      if (obj) {
        const bytes = new Uint8Array(await obj.arrayBuffer());
        if (await materialDigest(bytes) === existing.sha256) return { bytes, sha256: existing.sha256 };
      }
    }
  }

  let bytes = await embeddedBytes(env, snapshot, attachment);
  if (!bytes) {
    const { materialEdgarReader } = await import("../sec-archive/index.ts");
    const response = await materialEdgarReader(env.SEC_USER_AGENT, { ...(fetcher ? { fetcher } : {}), delayMs: 250 }).document(attachment.url);
    bytes = new Uint8Array(await response.arrayBuffer());
  }

  const sha256 = await materialDigest(bytes);
  const rawKey = `${MATERIAL_PREFIX}sources/${sha256}`;
  await env.SEC_FILINGS.put(rawKey, bytes, { httpMetadata: { contentType: attachment.contentType || sourceMimeType(attachment.filename) }, onlyIf: { etagDoesNotMatch: "*" } });
  if (cache) await cache.setCache(receiptKey, { rawKey, sha256 }, new Date().toISOString());
  return { bytes, sha256 };
}

function buildSourceIndex(chunks: readonly AttachmentSourceItem[], tables: readonly AttachmentTableItem[], attachmentUrl: string) {
  const map: CachedParsedAttachment["sourcesById"] = {};
  for (const chunk of chunks) map[chunk.sourceId] = { title: chunk.title, url: chunk.url, text: chunk.text };
  for (const table of tables) map[table.tableId] = { title: table.title, url: attachmentUrl, text: `${table.title}\n${table.csv}` };
  return map;
}

function buildMaterialSource(attachment: MaterialAttachmentEntry, sha256: string, byteLength: number): MaterialSource {
  return {
    id: attachment.id,
    filename: attachment.filename,
    type: attachment.type,
    url: attachment.url,
    contentType: attachment.contentType,
    rawKey: `${MATERIAL_PREFIX}sources/${sha256}`,
    sha256,
    bytes: byteLength,
    container: attachment.container,
  };
}

function extractStructuredText(
  filing: MaterialFiling,
  attachment: MaterialAttachmentEntry,
  source: MaterialSource,
  bytes: Uint8Array,
): Omit<CachedParsedAttachment, "attachmentId"> {
  const rawText = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const unwrapped = rawText.replace(/^\s*<(?:XML|JSON)>\s*([\s\S]*?)\s*<\/(?:XML|JSON)>\s*$/i, "$1");
  const isHtml = /\.html?$/i.test(attachment.filename) || /text\/html|application\/xhtml\+xml/i.test(attachment.contentType) || /<html\b/i.test(unwrapped);

  if (isHtml) {
    const parsed = parseMaterialHtml(filing, source, unwrapped);
    const bodyText = parsed.blocks
      .filter(b => b.kind !== "code")
      .map(b => b.readingText ?? b.text)
      .join("\n\n");
    const rawChunks = splitChunks(bodyText);
    const chunks: AttachmentSourceItem[] = rawChunks.map((text, idx) => ({
      sourceId: `${attachment.id}#c${idx + 1}`,
      title: `${attachment.filename} (${attachment.type}) chunk ${idx + 1}/${rawChunks.length}`,
      url: attachment.url,
      text,
    }));
    const tables: AttachmentTableItem[] = parsed.tables.map((t, idx) => ({
      tableId: `${attachment.id}#t${idx + 1}`,
      title: t.title,
      csv: t.csv,
    }));
    return {
      mode: "html",
      totalPages: null,
      pageRange: null,
      chunks,
      tables,
      sourcesById: buildSourceIndex(chunks, tables, attachment.url),
    };
  }

  const parsed = parseMaterialText(filing, source, unwrapped, /\.(?:xml|xsd|xsl|json|js|mjs|css)$/i.test(attachment.filename) ? "code" : "paragraph");
  const rawChunks = splitChunks(parsed.blocks.map(b => b.text).join("\n\n"));
  const chunks: AttachmentSourceItem[] = rawChunks.map((text, idx) => ({
    sourceId: `${attachment.id}#c${idx + 1}`,
    title: `${attachment.filename} (${attachment.type}) chunk ${idx + 1}/${rawChunks.length}`,
    url: attachment.url,
    text,
  }));
  return {
    mode: "text",
    totalPages: null,
    pageRange: null,
    chunks,
    tables: [],
    sourcesById: buildSourceIndex(chunks, [], attachment.url),
  };
}

async function renderPdfPagesWithVision(
  env: AnalysisEnv,
  filing: MaterialFiling,
  attachment: MaterialAttachmentEntry,
  source: MaterialSource,
  bytes: Uint8Array,
  pageNumbers: number[],
): Promise<Omit<CachedParsedAttachment, "attachmentId"> & { totalPages: number }> {
  if (!env.BROWSER) throw new Error("PDF_VISION_BROWSER_UNAVAILABLE");
  const [{ default: puppeteer }, { default: runtime }] = await Promise.all([
    import("@cloudflare/puppeteer"),
    import("../../../.generated/pdfjs-source.txt"),
  ]);
  const browser = await puppeteer.launch(env.BROWSER);
  const page = await browser.newPage();
  const chunks: AttachmentSourceItem[] = [];
  const tables: AttachmentTableItem[] = [];
  let tableSeq = 0;
  try {
    await page.setContent("<!doctype html><html><body></body></html>");
    await page.addScriptTag({ type: "module", content: runtime });
    await page.waitForFunction("typeof globalThis.pdfjsLib?.getDocument === 'function'");
    const totalPages = await page.evaluate(async ({ encoded }) => {
      const pdfjs = Reflect.get(globalThis, "pdfjsLib");
      const data = Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0));
      const pdf = await pdfjs.getDocument({ data, useSystemFonts: true }).promise;
      Reflect.set(globalThis, "__spontraLazyPdf", pdf);
      return Number(pdf.numPages);
    }, { encoded: Buffer.from(bytes).toString("base64") });

    const limited = pageNumbers.filter(p => p >= 1 && p <= totalPages).slice(0, MAX_VISION_PAGES_PER_CALL);
    for (const number of limited) {
      const rendered = await page.evaluate(async (n) => {
        const pdf = Reflect.get(globalThis, "__spontraLazyPdf");
        const p = await pdf.getPage(n);
        const viewport = p.getViewport({ scale: 1.75 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await p.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
        return canvas.toDataURL("image/png");
      }, number);
      const { transcribeImageOnce } = await import("./formats.ts");
      const transcription = await transcribeImageOnce(env, filing, source, rendered, number);
      chunks.push({
        sourceId: `${attachment.id}#p${number}`,
        title: `${attachment.filename} page ${number}/${totalPages}`,
        url: `${attachment.url}#page=${number}`,
        text: `[Page ${number}] ${transcription.title ? `${transcription.title}\n` : ""}${transcription.text}`.trim(),
      });
      for (const table of transcription.tables) {
        tableSeq++;
        const asset = createMaterialTable(filing, source, table.title || `${attachment.filename} p.${number} table ${tableSeq}`, {
          rowHeader: table.rowHeader,
          columns: table.columns,
          rows: table.rows.map(row => ({ label: row.label, path: [], cells: row.cells.map(text => ({ text, value: null })) })),
          unit: table.unit,
          notes: table.notes,
          xbrlBlock: null,
        }, number * 100 + tableSeq);
        tables.push({ tableId: `${attachment.id}#t${tableSeq}`, title: asset.title, csv: asset.csv });
      }
    }
    return {
      mode: "vision",
      totalPages,
      pageRange: limited.length ? `${limited[0]}-${limited[limited.length - 1]}` : null,
      chunks,
      tables,
      sourcesById: buildSourceIndex(chunks, tables, attachment.url),
    };
  } finally {
    await page.close();
    await browser.close();
  }
}

/** Reads a cached attachment chunk or table by sourceId so semantic audit & citations remain 100% verifiable. */
export async function readCachedAttachmentSource(
  env: Pick<AnalysisEnv, "SEC_FILINGS">,
  cacheKey: string,
  sourceId: string,
): Promise<{ title: string; url: string; text: string } | null> {
  const cached = await env.SEC_FILINGS.get(cacheKey);
  if (!cached) return null;
  const parsed = JSON.parse(await cached.text()) as CachedParsedAttachment;
  return parsed.sourcesById?.[sourceId] ?? null;
}

/**
 * Lazily downloads (or slices from archived submission), extracts, caches, and paginates one SEC attachment on demand.
 * PDF text layers are extracted with zero LLM tokens via unpdf; Vision OCR runs only when needed and requested.
 */
export async function readFilingAttachment(
  env: AnalysisEnv,
  snapshot: MaterialSnapshot,
  request: {
    attachmentId?: string;
    filename?: string;
    pages?: string;
    cursor?: string;
    maxChars?: number;
    useVision?: boolean;
    fetcher?: typeof fetch;
  },
): Promise<AttachmentReadResult> {
  const attachment = resolveAttachment(snapshot, request);
  const maxChars = Math.min(HARD_MAX_CHARS, Math.max(1_500, Number(request.maxChars) || DEFAULT_MAX_CHARS));
  const { bytes, sha256 } = await loadAttachmentBytes(env, snapshot, attachment, request.fetcher);
  const source = buildMaterialSource(attachment, sha256, bytes.byteLength);

  const isPdf = attachment.tier === "lazy-pdf" || /\.pdf$/i.test(attachment.filename) || attachment.contentType === "application/pdf";
  const isImage = attachment.tier === "lazy-image" || /\.(?:png|jpe?g|gif|webp|bmp|svg)$/i.test(attachment.filename) || attachment.contentType.startsWith("image/");
  const isZip = attachment.tier === "lazy-archive" || /\.zip$/i.test(attachment.filename) || attachment.contentType === "application/zip";

  const pageScopeKey = request.useVision && request.pages ? `-p-${request.pages.replace(/[^0-9,-]/g, "")}` : "";
  const zipEntryKey = isZip && request.pages?.trim() ? `-zip-${await materialDigest(request.pages.trim())}` : "";
  const parser = isPdf || isImage ? "" : "-" + MATERIAL_PARSER_VERSION;
  const cacheKey = `${MATERIAL_PREFIX}${snapshot.ref.ticker}/${snapshot.ref.accession}/lazy-attachments/${attachment.id}/${sha256}${parser}${request.useVision ? `-vision${pageScopeKey}` : zipEntryKey}.json`;

  let parsed: CachedParsedAttachment | null = null;
  const cachedObj = await env.SEC_FILINGS.get(cacheKey);
  if (cachedObj) {
    parsed = JSON.parse(await cachedObj.text()) as CachedParsedAttachment;
  }

  if (!parsed) {
    let built: Omit<CachedParsedAttachment, "attachmentId">;
    if (isZip) {
      const entries = unzipSync(new Uint8Array(bytes));
      const wantedEntry = request.pages?.trim();
      if (wantedEntry) {
        const hit = Object.entries(entries).find(([name]) => !name.endsWith("/") && name.toLowerCase() === wantedEntry.toLowerCase())
          ?? Object.entries(entries).find(([name]) => !name.endsWith("/") && name.toLowerCase().endsWith(`/${wantedEntry.toLowerCase()}`));
        if (!hit) {
          throw new Error(`ZIP entry "${wantedEntry}" not found in ${attachment.filename}. Call without pages first to list entries.`);
        }
        const innerAttachment: MaterialAttachmentEntry = {
          ...attachment,
          filename: hit[0],
          contentType: sourceMimeType(hit[0]),
          tier: "lazy-exhibit",
        };
        built = extractStructuredText(snapshot.filing, innerAttachment, source, hit[1]);
      } else {
        const listing = Object.entries(entries)
          .filter(([name]) => !name.endsWith("/"))
          .map(([name, content]) => `${name} (${content.byteLength} bytes)`)
          .join("\n");
        const chunks: AttachmentSourceItem[] = [{
          sourceId: `${attachment.id}#index`,
          title: `${attachment.filename} ZIP directory`,
          url: attachment.url,
          text: listing || "(empty ZIP archive)",
        }];
        built = {
          mode: "zip-index",
          totalPages: null,
          pageRange: null,
          chunks,
          tables: [],
          note: "Pass an inner filename in `pages` to extract one file from this ZIP archive.",
          sourcesById: buildSourceIndex(chunks, [], attachment.url),
        };
      }
    } else if (isImage) {
      const { transcribeImageOnce } = await import("./formats.ts");
      const dataUrl = `data:${attachment.contentType || sourceMimeType(attachment.filename)};base64,${Buffer.from(bytes).toString("base64")}`;
      const transcription = await transcribeImageOnce(env, snapshot.filing, source, dataUrl, null);
      const chunks: AttachmentSourceItem[] = [{
        sourceId: `${attachment.id}#img`,
        title: transcription.title || attachment.filename,
        url: attachment.url,
        text: `${transcription.description ? `[${transcription.description}]\n` : ""}${transcription.text}`.trim(),
      }];
      const tables: AttachmentTableItem[] = transcription.tables.map((table, idx) => {
        const asset = createMaterialTable(snapshot.filing, source, table.title || `${attachment.filename} table ${idx + 1}`, {
          rowHeader: table.rowHeader,
          columns: table.columns,
          rows: table.rows.map(row => ({ label: row.label, path: [], cells: row.cells.map(text => ({ text, value: null })) })),
          unit: table.unit,
          notes: table.notes,
          xbrlBlock: null,
        }, idx + 1);
        return { tableId: `${attachment.id}#t${idx + 1}`, title: asset.title, csv: asset.csv };
      });
      built = {
        mode: "vision",
        totalPages: 1,
        pageRange: "1",
        chunks,
        tables,
        sourcesById: buildSourceIndex(chunks, tables, attachment.url),
      };
    } else if (isPdf) {
      if (request.useVision) {
        const preliminary = await extractText(new Uint8Array(bytes), { mergePages: false }).catch(() => ({ totalPages: 1, text: [] as string[] }));
        const selected = parsePageSelection(request.pages, Math.max(1, preliminary.totalPages || 1));
        built = await renderPdfPagesWithVision(env, snapshot.filing, attachment, source, bytes, selected);
      } else {
        const extracted = await extractText(new Uint8Array(bytes), { mergePages: false });
        const pageTexts = Array.isArray(extracted.text) ? extracted.text : [String(extracted.text ?? "")];
        const totalPages = Math.max(extracted.totalPages || pageTexts.length, pageTexts.length);
        const nonEmptyChars = pageTexts.join("").replace(/\s+/g, "").length;
        if (nonEmptyChars < 40 && env.BROWSER) {
          const selected = parsePageSelection(request.pages ?? `1-${Math.min(MAX_VISION_PAGES_PER_CALL, totalPages)}`, totalPages);
          built = {
            ...(await renderPdfPagesWithVision(env, snapshot.filing, attachment, source, bytes, selected)),
            note: "PDF text layer was empty/scanned; rendered selected pages via vision OCR.",
          };
        } else {
          const chunks: AttachmentSourceItem[] = pageTexts.map((txt, idx) => ({
            sourceId: `${attachment.id}#p${idx + 1}`,
            title: `${attachment.filename} page ${idx + 1}/${totalPages}`,
            url: `${attachment.url}#page=${idx + 1}`,
            text: `[Page ${idx + 1}/${totalPages}]\n${txt.trim()}`,
          }));
          built = {
            mode: "pdf-text",
            totalPages,
            pageRange: totalPages > 0 ? `1-${totalPages}` : null,
            chunks,
            tables: [],
            ...(nonEmptyChars < 40 ? { note: "PDF has minimal selectable text and no browser OCR runtime is bound; inspect source URL directly or retry with useVision=true when browser binding is active." } : {}),
            sourcesById: buildSourceIndex(chunks, [], attachment.url),
          };
        }
      }
    } else {
      built = extractStructuredText(snapshot.filing, attachment, source, bytes);
    }

    parsed = { attachmentId: attachment.id, ...built };
    await env.SEC_FILINGS.put(cacheKey, JSON.stringify(parsed), { httpMetadata: { contentType: "application/json" } });
  }

  let selectedChunks = parsed.chunks;
  let pageRange = parsed.pageRange;
  if (isPdf && !request.useVision && request.pages?.trim() && parsed.totalPages) {
    const wantedPages = new Set(parsePageSelection(request.pages, parsed.totalPages).map(p => `${attachment.id}#p${p}`));
    selectedChunks = parsed.chunks.filter(c => wantedPages.has(c.sourceId));
    pageRange = request.pages.trim();
  }

  const start = Math.max(0, Number(request.cursor ?? 0) || 0);
  if (start >= selectedChunks.length && selectedChunks.length > 0) {
    throw new Error(`Attachment cursor ${start} is beyond the ${selectedChunks.length} available chunk(s).`);
  }

  const returnedSources: AttachmentSourceItem[] = [];
  let charBudgetUsed = 0;
  let end = start;
  for (let i = start; i < selectedChunks.length; i++) {
    const item = selectedChunks[i]!;
    if (returnedSources.length > 0 && charBudgetUsed + item.text.length > maxChars) break;
    returnedSources.push(item);
    charBudgetUsed += item.text.length;
    end = i + 1;
    if (charBudgetUsed >= maxChars) break;
  }

  const tablesOnFirstPage = start === 0 ? parsed.tables : [];
  let text = returnedSources.map(s => `[source ${s.sourceId}] ${s.title}\n${s.text}`).join("\n\n");
  if (text.length > HARD_MAX_CHARS && returnedSources.length === 1) {
    text = text.slice(0, HARD_MAX_CHARS) + "\n… [single oversized page truncated at 48k limit]";
  }

  return {
    ref: snapshot.ref,
    attachment,
    mode: parsed.mode,
    totalPages: parsed.totalPages,
    pageRange,
    cacheKey,
    sources: returnedSources,
    tables: tablesOnFirstPage,
    text,
    nextCursor: end < selectedChunks.length ? String(end) : null,
    ...(parsed.note ? { note: parsed.note } : {}),
  };
}
