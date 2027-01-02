import type { MaterialRef, MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";
import { filingFullText } from "../../../foundation/filing-material/fulltext.ts";
import { readFilingMaterialState, readMaterialSnapshot } from "../../../foundation/filing-material/store.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { priorFilingFileName, type PriorFilingManifestEntry } from "../tools/input-mount.ts";
import type { SourceDocument } from "./business/evidence.ts";
import type { ResearchJournal } from "./types.ts";

export type PriorFilingSeed = {
  accessionNumber: string;
  form: string;
  filingDate: string;
  reportDate?: string | null;
  acceptedAt?: string | null;
  documentUrl?: string | null;
};

export function buildPriorFilingManifest(
  filings: ReadonlyArray<PriorFilingSeed>,
  maxCount = 20,
): PriorFilingManifestEntry[] {
  const seen = new Set<string>();
  const out: PriorFilingManifestEntry[] = [];
  for (const f of filings) {
    const accessionNumber = f.accessionNumber.trim();
    if (!accessionNumber || seen.has(accessionNumber)) continue;
    seen.add(accessionNumber);
    out.push({
      accessionNumber,
      form: f.form,
      filingDate: f.filingDate,
      reportDate: f.reportDate ?? null,
      acceptedAt: f.acceptedAt ?? null,
      documentUrl: f.documentUrl ?? null,
      fileName: priorFilingFileName({
        filingDate: f.filingDate,
        form: f.form,
        accessionNumber,
      }),
    });
    if (out.length >= maxCount) break;
  }
  return out;
}

export function priorFilingWorkspacePath(entry: Pick<PriorFilingManifestEntry, "fileName">): string {
  return `/workspace/in/prior-filings/${entry.fileName}`;
}

export function priorFilingPrimarySourceId(accessionNumber: string): string {
  return `sec-${accessionNumber.trim()}-1`;
}

function extractDocumentTexts(
  prior: PriorFilingManifestEntry,
  material: MaterialSnapshot,
): Array<{ docNumber: number; filename: string; type: string; url: string; text: string }> {
  const groups = new Map<string, MaterialSnapshot["blocks"]>();
  for (const block of material.blocks) {
    if (block.kind === "code") continue;
    const list = groups.get(block.documentId) ?? [];
    list.push(block);
    groups.set(block.documentId, list);
  }
  const results: Array<{ docNumber: number; filename: string; type: string; url: string; text: string }> = [];
  for (const [index, document] of material.documents.entries()) {
    const blocks = groups.get(document.id);
    if (!blocks?.length) continue;
    const full = filingFullText({ ...material, documents: [document], blocks }).content.trim();
    if (!full) continue;
    results.push({
      docNumber: index + 1,
      filename: document.filename,
      type: document.type || prior.form,
      url: document.url || prior.documentUrl || "",
      text: full,
    });
  }
  return results;
}

function formatPriorFilingDocument(
  prior: PriorFilingManifestEntry,
  docs: ReadonlyArray<{ docNumber: number; filename: string; type: string; url: string; text: string }>,
): string {
  const header = [
    `# ${prior.form} (${prior.filingDate}) ${prior.accessionNumber}`,
    `Source ID: ${priorFilingPrimarySourceId(prior.accessionNumber)}`,
    ...(prior.reportDate ? [`Report Date: ${prior.reportDate}`] : []),
    ...(prior.acceptedAt ? [`Accepted At: ${prior.acceptedAt}`] : []),
    ...(prior.documentUrl ? [`Public Source: ${prior.documentUrl}`] : []),
    "",
  ].join("\n");
  if (!docs.length) {
    return `${header}该申报暂无本地全文快照。如需核对细节，请参考公开申报链接或财务数据，并在报告中如实说明资料局限。\n`;
  }
  if (docs.length === 1) {
    return `${header}${docs[0]!.text}\n`;
  }
  const sections = docs.map((doc) =>
    [
      `=== Document ${doc.docNumber} (${doc.type} · ${doc.filename}) · Source ID: sec-${prior.accessionNumber}-${doc.docNumber}${doc.url ? ` · ${doc.url}` : ""} ===`,
      doc.text,
    ].join("\n"),
  );
  return `${header}${sections.join("\n\n")}\n`;
}

export function createPriorFilingLoader(
  env: AnalysisEnv,
  ticker: string,
  priorFilings: PriorFilingManifestEntry[],
  journal?: ResearchJournal,
): {
  loadPriorFiling: (accessionNumber: string) => Promise<string | null>;
  loadPriorFilingDocuments: (accessionNumber: string) => Promise<SourceDocument[]>;
} {
  const byAccession = new Map(priorFilings.map((entry) => [entry.accessionNumber, entry]));
  const docCache = new Map<string, Array<{ docNumber: number; filename: string; type: string; url: string; text: string }>>();

  async function resolveDocs(accessionNumber: string): Promise<{
    prior: PriorFilingManifestEntry;
    docs: Array<{ docNumber: number; filename: string; type: string; url: string; text: string }>;
  } | null> {
    const cleanAcc = accessionNumber.trim();
    const prior = byAccession.get(cleanAcc);
    if (!prior) return null;

    const cached = docCache.get(cleanAcc);
    if (cached) return { prior, docs: cached };

    const pinKey = `prior-sec:${cleanAcc}`;
    let pinnedRef: MaterialRef | null = null;
    const storedPin = journal?.get(pinKey);
    if (storedPin) {
      const parsed = JSON.parse(storedPin) as { ref: MaterialRef | null };
      pinnedRef = parsed.ref ?? null;
    } else {
      const priorState = env.DB ? await readFilingMaterialState(env, ticker, cleanAcc).catch(() => null) : null;
      pinnedRef = priorState?.status === "ready" ? priorState.ref : null;
      if (journal) {
        const persisted = JSON.parse(journal.putOnce(pinKey, JSON.stringify({ ref: pinnedRef }))) as { ref: MaterialRef | null };
        pinnedRef = persisted.ref ?? null;
      }
    }

    if (!pinnedRef || !env.SEC_FILINGS) {
      docCache.set(cleanAcc, []);
      return { prior, docs: [] };
    }
    const priorMat = await readMaterialSnapshot(env, pinnedRef).catch(() => null);
    if (!priorMat || priorMat.ref.ticker !== ticker || priorMat.ref.accession !== cleanAcc) {
      docCache.set(cleanAcc, []);
      return { prior, docs: [] };
    }
    const docs = extractDocumentTexts(prior, priorMat);
    docCache.set(cleanAcc, docs);
    return { prior, docs };
  }

  return {
    async loadPriorFiling(rawAccession: string): Promise<string | null> {
      const resolved = await resolveDocs(rawAccession);
      if (!resolved) return null;
      return formatPriorFilingDocument(resolved.prior, resolved.docs);
    },

    async loadPriorFilingDocuments(rawAccession: string): Promise<SourceDocument[]> {
      const resolved = await resolveDocs(rawAccession);
      if (!resolved || !resolved.docs.length) return [];
      const { prior, docs } = resolved;
      const date = prior.acceptedAt || prior.filingDate;
      return docs.map((doc) => ({
        id: `sec-${prior.accessionNumber}-${doc.docNumber}`,
        title: `${prior.form} (${prior.filingDate}) ${doc.filename}`,
        url: doc.url || prior.documentUrl || undefined,
        date,
        text: doc.text,
      }));
    },
  };
}
