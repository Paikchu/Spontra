import { aiToolEnvironment } from "../../ai/config.ts";
import { MATERIAL_VERSION, MATERIAL_LAYOUT_VERSION, type MaterialAttachmentEntry, type MaterialAttachmentTier, type MaterialBlock, type MaterialCoverage, type MaterialExtractFile, type MaterialFiling, type MaterialSnapshot, type MaterialSource, type MaterialState, type MaterialTable, type ParsedMaterialDocument } from "./contract.ts";
import { classifyFilingEntry } from "./classify.ts";
import { MATERIAL_PARSER_VERSION, verifyTableCsv } from "./runtime.ts";
import type { MaterialKeptBlock } from "./document.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { archiveMaterialEntry, loadCachedSources, loadMaterialManifest, readSourceBytes, readSubmissionHeaderBytes, referencedMaterialEntries, saveMaterialManifest, sourceMimeType } from "./archive.ts";
import { extractMaterialDocument } from "./formats.ts";
import { MATERIAL_PREFIX, MATERIAL_PREPARATION_VERSION, claimMaterialLease, getFilingMaterial, materialBase, materialDigest, materialSnapshotKey, ownsMaterialLease, publishMaterialState, releaseMaterialLease, requestFilingMaterial, writeMaterialState } from "./store.ts";
import { indexMaterialBlocks } from "./markdown.ts";

const LAYOUT_VERSION = MATERIAL_LAYOUT_VERSION;
const EXTRACTOR_VERSION = MATERIAL_PARSER_VERSION;
const ASSEMBLE_STEP_FILENAME = "SEC 全文与表格";

export type PrepareMaterialOptions = { fetcher?: typeof fetch; causeId?: string; maxDocuments?: number; accessionOnly?: boolean };

function submissionHeader(source: MaterialSource, bytes: Uint8Array, end: number): ParsedMaterialDocument {
  const text = new TextDecoder().decode(bytes.subarray(0, end)).trim();
  return {
    blocks: [{ id: `${source.id}-header`, documentId: source.id, filename: source.filename, sourceUrl: source.url, title: "SEC submission header", path: ["Submission metadata"], kind: "code", text: `\`\`\`text\n${text}\n\`\`\``, tableId: null, locator: { start: 0, end, page: null } }],
    tables: [], facts: [], coverage: { documentId: source.id, filename: source.filename, sourceTextChars: text.length, retainedTextChars: text.length, sourceTables: 0, retainedTables: 0, sourceImages: 0, retainedImages: 0, pages: 0, retainedPages: 0, issues: [] },
  };
}

export const parsedKey = (filing: MaterialFiling, source: MaterialSource) => `${MATERIAL_PREFIX}${filing.ticker}/${filing.accession}/extracted/${EXTRACTOR_VERSION}/${source.id}/${source.sha256}.json`;

async function listExtractedReceipts(env: Pick<AnalysisEnv, "SEC_FILINGS">, filing: MaterialFiling): Promise<Map<string, Set<string>>> {
  const prefix = `${MATERIAL_PREFIX}${filing.ticker}/${filing.accession}/extracted/${EXTRACTOR_VERSION}/`;
  const byDoc = new Map<string, Set<string>>();
  let cursor: string | undefined;
  do {
    const listed = await env.SEC_FILINGS.list({ prefix, ...(cursor ? { cursor } : {}) });
    for (const obj of listed.objects) {
      const rel = obj.key.slice(prefix.length);
      const slash = rel.indexOf("/");
      if (slash <= 0) continue;
      const docId = rel.slice(0, slash);
      let set = byDoc.get(docId);
      if (!set) { set = new Set(); byDoc.set(docId, set); }
      set.add(obj.key);
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
  return byDoc;
}

function hasCompletedReceiptKey(keys: Set<string> | undefined): boolean {
  if (!keys) return false;
  for (const key of keys) {
    if (key.endsWith(".json") || key.endsWith(".recovered")) return true;
  }
  return false;
}

const completeExtraction = (document: ParsedMaterialDocument) => {
  const c = document.coverage;
  return !c.issues.length && c.retainedTextChars >= c.sourceTextChars && c.retainedTables >= c.sourceTables
    && c.retainedImages >= c.sourceImages && c.retainedPages >= c.pages;
};
/** Reuse successful receipts; an explicit recovery gets one immutable attempt per failed source. */
async function extractionReceipt(
  env: AnalysisEnv,
  filing: MaterialFiling,
  source: MaterialSource,
  knownKeys?: Set<string>,
): Promise<{ key: string; document: ParsedMaterialDocument | null }> {
  const originalKey = parsedKey(filing, source), successPointer = `${originalKey}.recovered`;
  if (!knownKeys || knownKeys.has(successPointer)) {
    const pointer = await env.SEC_FILINGS.get(successPointer);
    if (pointer) {
      const recoveredKey = await pointer.text();
      const receipt = await env.SEC_FILINGS.get(recoveredKey);
      if (receipt) { const document: ParsedMaterialDocument = JSON.parse(await receipt.text()); if (completeExtraction(document)) return { key: recoveredKey, document }; }
    }
  }
  const repairedKey = `${originalKey}.text-offsets-v1`;
  const readReceipt = async (key: string): Promise<ParsedMaterialDocument | null> => {
    const object = !knownKeys || knownKeys.has(key) ? await env.SEC_FILINGS.get(key) : null;
    return object ? JSON.parse(await object.text()) : null;
  };
  const document = await readReceipt(originalKey);
  if (document && /^(?:text\/html|application\/xhtml\+xml)/i.test(source.contentType)
    && document.coverage.issues.length && document.coverage.issues.every(issue => /^INDEPENDENT_HTML_TEXT:\d+:\d+$/.test(issue))) {
    const repaired = await readReceipt(repairedKey);
    return { key: repairedKey, document: repaired };
  }
  return { key: originalKey, document };
}
async function extractOnce(env: AnalysisEnv, filing: MaterialFiling, source: MaterialSource, bytes: Uint8Array, knownReceipt?: { key: string; document: ParsedMaterialDocument | null }): Promise<{ key: string; document: ParsedMaterialDocument }> {
  const receipt = knownReceipt ?? await extractionReceipt(env, filing, source);
  if (receipt.document) return { key: receipt.key, document: receipt.document };
  const document = await extractMaterialDocument(env, filing, source, bytes, receipt.key);
  await env.SEC_FILINGS.put(receipt.key, JSON.stringify(document), { httpMetadata: { contentType: "application/json" } });
  return { key: receipt.key, document };
}

/** Zero-LLM deterministic source layout: primary document first, business exhibits next, code/technical originals last. */
function organizeDeterministic(
  filing: MaterialFiling,
  sources: MaterialSource[],
  blocks: MaterialBlock[],
  tables: MaterialTable[],
): { kept: MaterialKeptBlock[]; duplicates: MaterialCoverage["duplicates"]; excluded: MaterialCoverage["excluded"] } {
  const tableById = new Map(tables.map(table => [table.tableId, table]));
  const docRank = new Map<string, number>();
  sources.forEach((source, idx) => {
    const isPrimary = source.filename === filing.primaryDocument && !source.container;
    const isEarningsExhibit = /^EX-99/i.test(source.type) || /^ex99/i.test(source.filename);
    docRank.set(source.id, isPrimary ? 0 : isEarningsExhibit ? 1000 + idx : 2000 + idx);
  });
  const ordered = blocks.map((block, index) => ({ block, index })).sort((a, b) => {
    const aCode = a.block.kind === "code" ? 1 : 0;
    const bCode = b.block.kind === "code" ? 1 : 0;
    if (aCode !== bCode) return aCode - bCode;
    const ra = docRank.get(a.block.documentId) ?? 9999;
    const rb = docRank.get(b.block.documentId) ?? 9999;
    return ra !== rb ? ra - rb : a.index - b.index;
  });

  const kept: MaterialKeptBlock[] = [];
  const duplicates: MaterialCoverage["duplicates"] = [];
  const seen = new Map<string, MaterialBlock>();
  for (const { block } of ordered) {
    const table = block.tableId ? tableById.get(block.tableId) : null;
    const tableSig = table ? JSON.stringify(table.table) : "";
    const sig = `${block.kind}\u0000${block.title}\u0000${block.path.join("|")}\u0000${block.text}\u0000${tableSig}`;
    const earlier = seen.get(sig);
    if (earlier) {
      duplicates.push({ blockId: block.id, target: earlier.id });
      continue;
    }
    seen.set(sig, block);
    if (block.kind === "code") {
      kept.push({ block, section: "Technical & Submission Originals", sectionKind: "technical" });
      continue;
    }
    const isPrimary = block.filename === filing.primaryDocument;
    const topic = block.path[0]?.trim() || block.title.trim() || (isPrimary ? "Primary Filing" : block.filename);
    kept.push({
      block,
      section: isPrimary ? topic : `${block.filename}: ${topic}`,
      sectionKind: isPrimary ? "primary" : "exhibit",
    });
  }
  return { kept, duplicates, excluded: [] };
}

export async function prepareFilingMaterial(env: AnalysisEnv, filing: MaterialFiling, options: PrepareMaterialOptions = {}): Promise<MaterialState> {
  if (env.DB && env.AI_TOOL_SETTINGS === undefined) env = await aiToolEnvironment(env);
  const existing = await getFilingMaterial(env, filing.ticker, filing.accession, options.accessionOnly);
  if (existing?.status === "ready") return existing;
  const owner = crypto.randomUUID();
  if (!await claimMaterialLease(env, filing, owner)) return existing ?? (options.accessionOnly ? { status: "preparing", filing, progress: "awaiting active material preparation" } : requestFilingMaterial(env, filing));
  try { return await prepareOwnedMaterial(env, filing, owner, options); }
  finally { await releaseMaterialLease(env, filing, owner); }
}

async function prepareOwnedMaterial(env: AnalysisEnv, filing: MaterialFiling, owner: string, options: PrepareMaterialOptions): Promise<MaterialState> {
  const existing = await getFilingMaterial(env, filing.ticker, filing.accession, options.accessionOnly);
  if (existing?.status === "ready") return existing;
  const files: MaterialExtractFile[] = [];
  const fileMap = new Map<string, MaterialExtractFile>();
  const registerFile = (filename: string, type: string, status: MaterialExtractFile["status"], container: string | null = null): MaterialExtractFile => {
    const key = `${container ?? ""}::${filename}`;
    const existingItem = fileMap.get(key);
    if (existingItem) return existingItem;
    const item: MaterialExtractFile = { filename, type, status, ...(container ? { container } : {}) };
    fileMap.set(key, item);
    files.push(item);
    return item;
  };
  const withAssemble = (assembleStatus: MaterialExtractFile["status"]): MaterialExtractFile[] => [
    ...files.map(f => ({ ...f })),
    { filename: ASSEMBLE_STEP_FILENAME, type: "ASSEMBLE", status: assembleStatus },
  ];
  const progress = async (message: string, assembleStatus: MaterialExtractFile["status"] = "pending"): Promise<MaterialState> => {
    const state: MaterialState = {
      status: "preparing",
      filing,
      progress: message,
      ...(files.length ? { files: withAssemble(assembleStatus) } : {}),
      updatedAt: new Date().toISOString(),
    };
    if (!await ownsMaterialLease(env, filing, owner)) return await getFilingMaterial(env, filing.ticker, filing.accession, options.accessionOnly) ?? state;
    await writeMaterialState(env, state); return state;
  };
  try {
    const manifest = await loadMaterialManifest(env, filing, { fetcher: options.fetcher });
    const [receipts, cachedSources] = await Promise.all([
      listExtractedReceipts(env, filing),
      loadCachedSources(env, filing),
    ]);
    const cachedSourceById = new Map(cachedSources.map(s => [s.id, s]));
    const lazyAttachments: MaterialAttachmentEntry[] = [...(manifest.attachments ?? [])];
    const lazyUrls = new Set(lazyAttachments.map(a => a.url));
    const appendLazy = async (entry: { filename: string; type: string; description?: string; url: string; start: number | null; end: number | null; container: string | null }, tier: MaterialAttachmentTier) => {
      if (lazyUrls.has(entry.url)) return;
      lazyUrls.add(entry.url);
      lazyAttachments.push({
        id: `att_${(await materialDigest(entry.url)).slice(0, 20)}`,
        filename: entry.filename,
        type: entry.type,
        description: entry.description ?? "",
        contentType: sourceMimeType(entry.filename),
        url: entry.url,
        bytes: entry.start !== null && entry.end !== null ? Math.max(0, entry.end - entry.start) : null,
        start: entry.start,
        end: entry.end,
        container: entry.container,
        tier,
      });
    };

    const eagerEntries: typeof manifest.entries = [];
    for (const entry of manifest.entries) {
      const disposition = classifyFilingEntry(filing, { filename: entry.filename, type: entry.type, contentType: sourceMimeType(entry.filename) });
      if (disposition === "eager") eagerEntries.push(entry);
      else if (disposition !== "exclude") await appendLazy(entry, disposition);
    }

    for (const entry of eagerEntries) {
      const id = `d${(await materialDigest(entry.url)).slice(0, 24)}`;
      registerFile(entry.filename, entry.type, hasCompletedReceiptKey(receipts.get(id)) ? "done" : "pending", entry.container);
    }
    await progress("已获取 SEC 文件清单，开始提取核心正式文件", "pending");

    const headerBytes = await readSubmissionHeaderBytes(env, manifest.submission, manifest.headerEnd);
    let cachedSubmissionBytes: Uint8Array | null = null;
    const getSubmissionBytes = async (): Promise<Uint8Array> => {
      if (!cachedSubmissionBytes) cachedSubmissionBytes = await readSourceBytes(env, manifest.submission);
      return cachedSubmissionBytes;
    };

    const sources: MaterialSource[] = [manifest.submission], parsed: ParsedMaterialDocument[] = [submissionHeader(manifest.submission, headerBytes, headerBytes.byteLength)];
    const sourceReceipts = new Map<string, string>();
    let processed = 0;
    const budget = options.maxDocuments ?? 8;
    for (let index = 0; index < eagerEntries.length; index++) {
      const entry = eagerEntries[index]!;
      const item = registerFile(entry.filename, entry.type, "pending", entry.container);
      const entryId = `d${(await materialDigest(entry.url)).slice(0, 24)}`;
      const source = await archiveMaterialEntry(env, manifest, entry, getSubmissionBytes, {
        fetcher: options.fetcher,
        cachedSource: cachedSourceById.get(entryId),
      });
      const receipt = await extractionReceipt(env, filing, source, receipts.get(source.id));
      let document: ParsedMaterialDocument;
      let rawBytes: Uint8Array | null = null;
      if (receipt.document) {
        item.status = completeExtraction(receipt.document) ? "done" : "failed";
        document = receipt.document;
        sourceReceipts.set(source.id, receipt.key);
      } else {
        if (processed >= budget) return progress(`extracting source ${index + 1} of ${eagerEntries.length}`, "pending");
        item.status = "extracting";
        await progress(`extracting ${entry.filename} (${index + 1}/${eagerEntries.length})`, "pending");
        rawBytes = await readSourceBytes(env, source);
        const extracted = await extractOnce(env, filing, source, rawBytes, receipt);
        document = extracted.document;
        sourceReceipts.set(source.id, extracted.key);
        processed++;
        item.status = completeExtraction(document) ? "done" : "failed";
        await progress(`extracted ${entry.filename} (${index + 1}/${eagerEntries.length})`, "pending");
        const added = referencedMaterialEntries(manifest, source, rawBytes);
        if (added.length) {
          let addedLazy = false;
          for (const extra of added) {
            if (lazyUrls.has(extra.url)) continue;
            const disposition = classifyFilingEntry(filing, { filename: extra.filename, type: extra.type, contentType: sourceMimeType(extra.filename) });
            if (disposition === "eager" || disposition === "exclude") continue;
            await appendLazy(extra, disposition);
            addedLazy = true;
          }
          if (addedLazy) {
            manifest.attachments = lazyAttachments;
            await saveMaterialManifest(env, manifest);
          }
        }
      }
      sources.push(source); parsed.push(document);
    }
    // Release submission buffer before assembly to keep peak Worker memory low.
    cachedSubmissionBytes = null;
    await progress("所有文件已提取，正在校验 SEC 全文和数据表…", "extracting");
    const blocks = parsed.flatMap(document => document.blocks), tables = parsed.flatMap(document => document.tables), facts = parsed.flatMap(document => document.facts);
    const docCoverages = parsed.map(document => document.coverage);
    parsed.length = 0;

    const issues = docCoverages.flatMap(c => {
      const out = c.issues.map(issue => `${c.filename}: ${issue}`);
      if (c.retainedTextChars < c.sourceTextChars) out.push(`${c.filename}: uncovered source text`);
      if (c.retainedTables < c.sourceTables) out.push(`${c.filename}: uncovered tables`);
      if (c.retainedImages < c.sourceImages) out.push(`${c.filename}: uncovered images`);
      if (c.retainedPages < c.pages) out.push(`${c.filename}: uncovered pages`);
      return out;
    });
    if (issues.length) { const state: MaterialState = { status: "blocked", filing, issues, ...(files.length ? { files: withAssemble("failed") } : {}) }; await writeMaterialState(env, state); return state; }
    const version = await materialDigest(JSON.stringify({ version: MATERIAL_VERSION, extractor: EXTRACTOR_VERSION, layout: LAYOUT_VERSION,
      inventory: { version: manifest.inventory.inventoryVersion, sha256: manifest.inventory.directory.sha256 }, sources: sources.map(source => [source.id, source.sha256]), attachments: lazyAttachments.map(a => [a.id, a.filename, a.type, a.tier]) }));
    const ref = { ticker: filing.ticker, accession: filing.accession, version }, base = materialBase(ref);
    let checkedCells = 0;
    for (const table of tables) {
      const check = verifyTableCsv(table.table, table.csv);
      checkedCells += check.checkedCells;
      issues.push(...check.issues.map(issue => `${table.tableId}:${issue}`));
      const sha = await materialDigest(table.csv);
      if (table.sha256 && table.sha256 !== sha) throw new Error(`CSV_HASH_MISMATCH:${table.tableId}`);
      table.sha256 = sha;
    }
    if (issues.length) { const state: MaterialState = { status: "blocked", filing, issues, ...(files.length ? { files: withAssemble("failed") } : {}) }; await writeMaterialState(env, state); return state; }
    if (!await ownsMaterialLease(env, filing, owner)) return progress("awaiting active material preparation", "extracting");

    // The immutable snapshot already embeds the checked CSVs and coverage.
    await progress("正在建立 SEC 全文和来源索引…", "extracting");
    const organized = organizeDeterministic(filing, sources, blocks, tables);
    const coverage: MaterialCoverage = { expectedDocuments: sources.length, archivedDocuments: sources.length, documents: docCoverages,
      sourceBlocks: blocks.length, retainedBlocks: organized.kept.length, duplicates: organized.duplicates, excluded: organized.excluded,
      tableCells: tables.reduce((count, table) => count + table.table.columns.length + 1 + table.table.rows.reduce((n, row) => n + row.cells.length + 1, 0), 0), checkedCells, issues, archiveInventory: manifest.inventory };
    if (!await ownsMaterialLease(env, filing, owner)) return progress("awaiting active material preparation", "extracting");
    const snapshotKey = materialSnapshotKey(ref), markdownKey = `${base}/filing.md`;
    const document = await indexMaterialBlocks(markdownKey, filing, sources, tables, blocks, organized.kept, coverage, sourceReceipts);
    const snapshot: MaterialSnapshot = { format: "filing-material.index.v2", ref, filing, createdAt: new Date().toISOString(), documents: sources, tables, facts, ...document, coverage, ...(lazyAttachments.length ? { attachments: lazyAttachments } : {}) };
    const written = await env.SEC_FILINGS.put(snapshotKey, JSON.stringify(snapshot), { httpMetadata: { contentType: "application/json" }, onlyIf: { etagDoesNotMatch: "*" } });
    if (written === null) {
      const prior = await env.SEC_FILINGS.get(snapshotKey);
      if (!prior) throw new Error("MATERIAL_INDEX_RECEIPT_MISSING");
      snapshot.createdAt = JSON.parse(await prior.text()).createdAt;
    }
    const state: MaterialState = { status: "ready", ref, filing, snapshotKey, markdownKey, preparedAt: snapshot.createdAt, preparationVersion: MATERIAL_PREPARATION_VERSION };
    if (await publishMaterialState(env, state, owner, options.causeId, options.accessionOnly)) return state;
    return await getFilingMaterial(env, filing.ticker, filing.accession, options.accessionOnly) ?? progress("awaiting active material preparation", "extracting");
  } catch (error) {
    const state: MaterialState = { status: "blocked", filing, issues: [error instanceof Error ? error.message : String(error)], ...(files.length ? { files: withAssemble("failed") } : {}) };
    if (await ownsMaterialLease(env, filing, owner)) { await writeMaterialState(env, state); return state; }
    return await getFilingMaterial(env, filing.ticker, filing.accession, options.accessionOnly) ?? { status: "preparing", filing, progress: "awaiting active material preparation" };
  }
}
