import { arithmeticUnit } from "../../lib/computed-units.ts";
import type { WorkspaceFile } from "../../ai/computer/contract.ts";
import type { DataProvenanceSourceEntry } from "../publishing/artifact-contract.ts";
import { MATERIAL_LAYOUT_VERSION, type MaterialIndexedBlock, type MaterialSnapshot, type MaterialTable } from "./contract.ts";
import type { FilingFactRow } from "./filing-content-contract.ts";
import { periodText } from "./filing-facts.ts";
import { buildSourceSlices } from "./slices.ts";

export type ExportedMaterialWorkspace = {
  files: WorkspaceFile[];
  sourceProvenance: Record<string, DataProvenanceSourceEntry>;
  validSourceRefs: string[];
  slicePaths: Map<string, string>;
};

const DEFAULT_PREFIX = "/workspace/in/filing";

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
export function buildSourceProvenance(snapshot: MaterialSnapshot): Record<string, DataProvenanceSourceEntry> {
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

/** Mount source slices and the companion numeric indexes. No Markdown body is required. */
export function exportMaterialWorkspaceFiles(
  snapshot: MaterialSnapshot,
  options?: { prefix?: string },
): ExportedMaterialWorkspace {
  const prefix = (options?.prefix ?? DEFAULT_PREFIX).replace(/\/+$/, "");
  const { blockById, tableById } = buildIndexes(snapshot);
  const sourceProvenance = buildSourceProvenance(snapshot);
  const validSourceRefs = Object.keys(sourceProvenance);

  const files: WorkspaceFile[] = [];

  const slicePaths = new Map<string, string>();
  const slices = buildSourceSlices(snapshot).map(({ content, ...info }, index) => {
    const path = `${prefix}/slices/${String(index + 1).padStart(4, "0")}-${info.kind}.txt`;
    files.push({ path, content, readOnly: true });
    for (const ref of info.refs) if (!slicePaths.has(ref)) slicePaths.set(ref, path);
    return { ...info, path };
  });

  // Numeric indexes reference the owning slice, never a copy of a nearby paragraph.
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
      slice: slicePaths.get(fact.passageId) ?? null,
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

  // Retain structured tables for arithmetic and trace each one to the physical grid.
  const tableIndex: Array<{ tableId: string; title: string; csvPath: string; metaPath: string; slice: string; sourceUrl: string }> = [];
  snapshot.tables.forEach((table, idx) => {
    const slice = slicePaths.get(table.tableId);
    if (!slice) throw new Error("MISSING_TABLE_SLICE:" + table.tableId);
    const slug = `${String(idx + 1).padStart(3, "0")}-${slugify(table.title || table.tableId, `table-${idx + 1}`)}`;
    const csvPath = `${prefix}/tables/${slug}.csv`;
    const metaPath = `${prefix}/tables/${slug}.meta.json`;
    files.push({ path: csvPath, content: table.csv, readOnly: true });
    files.push({
      path: metaPath,
      content: JSON.stringify(
        {
          tableId: table.tableId,
          slice,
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
      slice,
      sourceUrl: table.sourceUrl,
    });
  });

  // The manifest only describes files mounted in this version of the workspace.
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
          slices: slices.length,
          documents: snapshot.documents.filter(d => d.type !== "SUBMISSION").length,
          attachments: snapshot.attachments?.length ?? 0,
        },
        reading: MATERIAL_LAYOUT_VERSION,
        documents: snapshot.documents.filter(d => d.type !== "SUBMISSION").map(({ id, filename, type, url, sha256 }) =>
          ({ id, filename, type, url, sha256 })),
        slices,
        tables: tableIndex,
        ...(snapshot.attachments?.length ? { attachments: snapshot.attachments } : {}),
      },
      null,
      2,
    ),
    readOnly: true,
  });

  return { files, sourceProvenance, validSourceRefs, slicePaths };
}
