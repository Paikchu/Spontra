import type { MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";
import { readFilingMaterialState, readMaterialSnapshot } from "../../../foundation/filing-material/store.ts";
import { filingFullText } from "../../../foundation/filing-material/fulltext.ts";
import { D1SecRepository } from "../../../foundation/sec-filings/index.ts";
import type { AnalysisEnv } from "../../../operations.ts";

// Offsets are UTF-16 positions in one document's reading view. A short primary
// filing and its exhibits must never share a citation window or a source ID.
function filingPassage(material: MaterialSnapshot, query: string) {
  const groups = new Map<string, MaterialSnapshot["blocks"]>();
  for (const block of material.blocks) {
    if (block.kind === "code") continue;
    const blocks = groups.get(block.documentId) ?? [];
    blocks.push(block);
    groups.set(block.documentId, blocks);
  }
  for (const [index, document] of material.documents.entries()) {
    if (!query && document.filename !== material.filing.primaryDocument) continue;
    const blocks = groups.get(document.id);
    if (!blocks?.length) continue;
    const full = filingFullText({ ...material, documents: [document], blocks }).content;
    const match = query ? full.toLowerCase().indexOf(query) : 0;
    if (match < 0) continue;
    let offset = Math.max(0, match - 1_500);
    if (offset && /[\uDC00-\uDFFF]/.test(full[offset]!)) offset--;
    // Different queries that resolve to the same offset must return identical bytes.
    let end = Math.min(full.length, offset + 12_000);
    if (end < full.length && /[\uD800-\uDBFF]/.test(full[end - 1]!)) end--;
    return {
      documentNumber: index + 1,
      filename: document.filename,
      documentUrl: document.url,
      totalChars: full.length,
      offset,
      text: full.slice(offset, end),
    };
  }
  return null;
}

export function companySecModule(env: AnalysisEnv, ticker: string, asOf: string) {
  const db = env.DB;
  return {
    readFiling: async ([rawAccession, rawQuery]: readonly unknown[]) => {
      if (typeof rawAccession !== "string" || !rawAccession.trim()) {
        throw new Error("codemode:sec.readFiling(accession, query?) 需要有效的 accessionNumber");
      }
      const accession = rawAccession.trim();
      const filing = await (db ? new D1SecRepository(db).getPublicFiling(ticker, accession) : null);
      if (!filing || filing.filingDate > asOf.slice(0, 10)
        || (asOf.includes("T") && filing.acceptedAt && Date.parse(filing.acceptedAt) > Date.parse(asOf))) {
        return { found: false, message: `未找到研究日内的申报 ${accession}` };
      }
      const state = await readFilingMaterialState(env, ticker, accession).catch(() => null);
      const material = state?.status === "ready" ? await readMaterialSnapshot(env, state.ref).catch(() => null) : null;
      if (!material) {
        return {
          found: true,
          accessionNumber: accession,
          form: filing.form,
          filingDate: filing.filingDate,
          documentUrl: filing.documentUrl,
          text: "",
          note: "该申报尚未完成全文材料准备，请优先参考 financials.csv 或联网官方投资者关系资料。",
        };
      }
      const query = typeof rawQuery === "string" ? rawQuery.trim().toLowerCase() : "";
      const passage = filingPassage(material, query);
      if (!passage) {
        const note = query ? "未匹配到关键词，请换用原文中的产品名或短语。" : "该申报主文件暂无可读正文。";
        return { found: true, accessionNumber: accession, query, matched: false, text: "", note };
      }
      return {
        found: true,
        accessionNumber: accession,
        form: filing.form,
        filingDate: filing.filingDate,
        sourceId: `sec-${accession}-${passage.documentNumber}-${passage.offset}`,
        ...(query ? { query, matched: true } : {}),
        ...passage,
      };
    },
  };
}
