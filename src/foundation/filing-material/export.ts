import { arithmeticUnit } from "../../lib/computed-units.ts";
import type { WorkspaceFile } from "../../ai/computer/contract.ts";
import type { DataProvenanceSourceEntry } from "../publishing/artifact-contract.ts";
import type { MaterialIndexedBlock, MaterialSnapshot, MaterialTable } from "./contract.ts";
import type { FilingFactRow } from "./filing-content-contract.ts";
import { periodText } from "./filing-facts.ts";

export type MaterialExportInput = MaterialSnapshot | { snapshot: MaterialSnapshot; markdownText?: string };

export type ExportedMaterialWorkspace = {
  files: WorkspaceFile[];
  sourceProvenance: Record<string, DataProvenanceSourceEntry>;
  validSourceRefs: string[];
};

const DEFAULT_PREFIX = "/workspace/in/filing";

function normalizeInput(input: MaterialExportInput): { snapshot: MaterialSnapshot; markdownText?: string } {
  return "snapshot" in input ? input : { snapshot: input };
}

function slugify(raw: string, fallback: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || fallback;
}

function normalizeBaseUnit(value: number, unit: string): { valueBase: number | null; baseUnit: string | null } {
  try {
    const parsed = arithmeticUnit(unit);
    return {
      valueBase: Number.isFinite(value * parsed.scale) ? value * parsed.scale : null,
      baseUnit: parsed.baseUnit,
    };
  } catch {
    return { valueBase: null, baseUnit: null };
  }
}

function uniqueFactRef(fact: FilingFactRow, index: number, seen: Set<string>): string {
  const candidate = fact.factId?.trim() || `f${index + 1}`;
  if (!seen.has(candidate)) {
    seen.add(candidate);
    return candidate;
  }
  const fallback = `${candidate}_${index + 1}`;
  seen.add(fallback);
  return fallback;
}

function buildIndexes(snapshot: MaterialSnapshot) {
  const blockById = new Map<string, MaterialIndexedBlock>();
  for (const block of snapshot.blocks) blockById.set(block.id, block);
  const tableById = new Map<string, MaterialTable>();
  for (const table of snapshot.tables) tableById.set(table.tableId, table);
  return { blockById, tableById };
}

/**
 * Builds deterministic `DataProvenanceSourceEntry` records for every extracted SEC fact
 * in a `MaterialSnapshot`, anchored back to its SEC EDGAR document/section URL.
 */
export function buildSourceProvenance(input: MaterialExportInput): Record<string, DataProvenanceSourceEntry> {
  const { snapshot } = normalizeInput(input);
  const { blockById, tableById } = buildIndexes(snapshot);
  const seen = new Set<string>();
  const filingLabel = `${snapshot.filing.form} (${snapshot.filing.filedAt || snapshot.filing.reportDate})`;
  const out: Record<string, DataProvenanceSourceEntry> = {};

  snapshot.facts.forEach((fact, idx) => {
    const ref = uniqueFactRef(fact, idx, seen);
    const block = blockById.get(fact.passageId);
    const table = block?.tableId ? tableById.get(block.tableId) : undefined;
    const { valueBase } = normalizeBaseUnit(fact.value, fact.unit);
    const statement = table?.title || block?.title || (block?.path.length ? block.path.join(" > ") : null);
    const locator = table?.anchor
      ? `#${table.anchor}`
      : block?.locator?.page !== null && block?.locator?.page !== undefined
        ? `p.${block.locator.page}`
        : null;

    out[ref] = {
      origin: "source",
      ref,
      label: fact.dimensions ? `${fact.label} (${fact.dimensions})` : fact.label,
      filingLabel,
      statement,
      period: periodText(fact),
      shown: fact.shown || String(fact.value),
      unit: fact.unit,
      valueBase,
      url: table?.sourceUrl || block?.sourceUrl || snapshot.filing.documentUrl,
      locator,
    };
  });

  for (const table of snapshot.tables) {
    if (!table.tableId || out[table.tableId]) continue;
    out[table.tableId] = {
      origin: "source",
      ref: table.tableId,
      label: table.title || table.tableId,
      filingLabel,
      statement: table.title || null,
      period: table.reportDate || snapshot.filing.reportDate || null,
      url: table.sourceUrl || snapshot.filing.documentUrl,
      locator: table.anchor ? `#${table.anchor}` : null,
    };
  }

  for (const block of snapshot.blocks) {
    if (!block.id || out[block.id]) continue;
    const table = block.tableId ? tableById.get(block.tableId) : undefined;
    out[block.id] = {
      origin: "source",
      ref: block.id,
      label: block.title || (block.path.length ? block.path.join(" > ") : block.id),
      filingLabel,
      statement: table?.title || block.path[0] || block.title || null,
      period: snapshot.filing.reportDate || snapshot.filing.filedAt || null,
      url: table?.sourceUrl || block.sourceUrl || snapshot.filing.documentUrl,
      locator: table?.anchor
        ? `#${table.anchor}`
        : block.locator?.page !== null && block.locator?.page !== undefined
          ? `p.${block.locator.page}`
          : null,
    };
  }

  return out;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8");

export function blockTextForExport(
  block: MaterialIndexedBlock,
  markdownBytes?: Uint8Array | string,
): string {
  if (block.storage === "inline") return block.text;
  if (!markdownBytes || !block.range) return "";
  const { offset, length } = block.range;
  if (!Number.isFinite(offset) || !Number.isFinite(length) || offset < 0 || length <= 0) {
    return "";
  }
  const bytes = typeof markdownBytes === "string" ? utf8Encoder.encode(markdownBytes) : markdownBytes;
  if (offset >= bytes.byteLength) return "";
  const end = Math.min(bytes.byteLength, offset + length);
  return utf8Decoder.decode(bytes.subarray(offset, end));
}

/**
 * Exports an immutable `/workspace/in/filing/` file tree from an L1 `MaterialSnapshot`
 * (plus optional full markdown body) for read-only consumption inside the agent sandbox.
 */
export function exportMaterialWorkspaceFiles(
  input: MaterialExportInput,
  options?: { prefix?: string },
): ExportedMaterialWorkspace {
  const { snapshot, markdownText } = normalizeInput(input);
  const markdownBytes = markdownText ? utf8Encoder.encode(markdownText) : undefined;
  const prefix = (options?.prefix ?? DEFAULT_PREFIX).replace(/\/+$/, "");
  const { blockById, tableById } = buildIndexes(snapshot);
  const sourceProvenance = buildSourceProvenance(snapshot);
  const validSourceRefs = Object.keys(sourceProvenance);

  const files: WorkspaceFile[] = [];

  // 1. facts.jsonl
  const seen = new Set<string>();
  const factLines = snapshot.facts.map((fact, idx) => {
    const ref = uniqueFactRef(fact, idx, seen);
    const prov = sourceProvenance[ref]!;
    const { baseUnit } = normalizeBaseUnit(fact.value, fact.unit);
    const block = blockById.get(fact.passageId);
    const table = block?.tableId ? tableById.get(block.tableId) : undefined;
    return JSON.stringify({
      ref,
      factId: fact.factId,
      passageId: fact.passageId,
      tableId: table?.tableId ?? null,
      row: fact.row,
      col: fact.col,
      label: fact.label,
      concept: fact.concept,
      dimensions: fact.dimensions,
      statement: prov.statement ?? null,
      period: prov.period ?? null,
      periodStart: fact.periodStart,
      periodEnd: fact.periodEnd,
      periodMonths: fact.periodMonths,
      shown: prov.shown ?? String(fact.value),
      value: fact.value,
      unit: fact.unit,
      valueBase: prov.valueBase ?? null,
      baseUnit,
      url: prov.url,
      locator: prov.locator ?? null,
      tagged: fact.tagged,
    });
  });

  files.push({
    path: `${prefix}/facts.jsonl`,
    content: factLines.join("\n") + (factLines.length ? "\n" : ""),
    readOnly: true,
  });

  files.push({
    path: `${prefix}/sources.json`,
    content: JSON.stringify(sourceProvenance, null, 2),
    readOnly: true,
  });

  // 2. tables/*.csv & *.meta.json
  const tableIndex: Array<{ tableId: string; title: string; csvPath: string; metaPath: string; sourceUrl: string }> = [];
  snapshot.tables.forEach((table, idx) => {
    const slug = `${String(idx + 1).padStart(3, "0")}-${slugify(table.title || table.tableId, `table-${idx + 1}`)}`;
    const csvPath = `${prefix}/tables/${slug}.csv`;
    const metaPath = `${prefix}/tables/${slug}.meta.json`;
    files.push({ path: csvPath, content: table.csv, readOnly: true });
    files.push({
      path: metaPath,
      content: JSON.stringify(
        {
          tableId: table.tableId,
          documentId: table.documentId,
          title: table.title,
          description: table.description,
          filename: table.filename,
          sourceUrl: table.sourceUrl,
          anchor: table.anchor,
          form: table.form,
          filedAt: table.filedAt,
          reportDate: table.reportDate,
          unit: table.table.unit,
          columns: table.table.columns,
          notes: table.table.notes,
        },
        null,
        2,
      ),
      readOnly: true,
    });
    tableIndex.push({
      tableId: table.tableId,
      title: table.title,
      csvPath,
      metaPath,
      sourceUrl: table.sourceUrl,
    });
  });

  // 3. sections/*.md (group text blocks by documentId / top-level title, tagging each block id for provenance citations)
  const sectionGroups = new Map<string, { title: string; parts: string[] }>();
  for (const block of snapshot.blocks) {
    const text = blockTextForExport(block, markdownBytes).trim();
    if (!text) continue;
    const heading = block.path[0] || block.title || block.documentId || "section";
    const key = `${block.documentId}:${heading}`;
    let group = sectionGroups.get(key);
    if (!group) {
      group = { title: heading, parts: [`# ${heading}`] };
      sectionGroups.set(key, group);
    }
    const subheading = block.path.slice(1).join(" > ") || (block.title && block.title !== heading ? block.title : "");
    if (subheading) group.parts.push(`\n## ${subheading}`);
    group.parts.push(`\n[source: ${block.id}]\n${text}`);
  }

  const sectionIndex: Array<{ title: string; path: string }> = [];
  let secIdx = 0;
  for (const group of sectionGroups.values()) {
    secIdx += 1;
    const slug = `${String(secIdx).padStart(3, "0")}-${slugify(group.title, `section-${secIdx}`)}`;
    const secPath = `${prefix}/sections/${slug}.md`;
    files.push({
      path: secPath,
      content: group.parts.join("\n") + "\n",
      readOnly: true,
    });
    sectionIndex.push({ title: group.title, path: secPath });
  }

  if (!sectionGroups.size && markdownText?.trim()) {
    const fallbackPath = `${prefix}/sections/001-filing.md`;
    files.push({ path: fallbackPath, content: markdownText, readOnly: true });
    sectionIndex.push({ title: snapshot.filing.primaryDocument || "filing", path: fallbackPath });
  }

  // 4. manifest.json
  files.unshift({
    path: `${prefix}/manifest.json`,
    content: JSON.stringify(
      {
        format: snapshot.format,
        ref: snapshot.ref,
        filing: snapshot.filing,
        createdAt: snapshot.createdAt,
        counts: {
          facts: snapshot.facts.length,
          tables: snapshot.tables.length,
          sections: sectionIndex.length,
          documents: snapshot.documents.length,
          attachments: snapshot.attachments?.length ?? 0,
        },
        toc: snapshot.toc,
        tables: tableIndex,
        sections: sectionIndex,
        ...(snapshot.attachments?.length ? { attachments: snapshot.attachments } : {}),
      },
      null,
      2,
    ),
    readOnly: true,
  });

  return { files, sourceProvenance, validSourceRefs };
}
