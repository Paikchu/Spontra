import { readFilingMaterialState, readMaterialSnapshot } from "../../../foundation/filing-material/store.ts";
import { filingFullText } from "../../../foundation/filing-material/fulltext.ts";
import { D1SecRepository } from "../../../foundation/sec-filings/index.ts";
import type { AnalysisEnv } from "../../../operations.ts";

export function companySecModule(env: AnalysisEnv, ticker: string) {
  const db = env.DB;
  return {
    readFiling: async ([rawAccession, rawQuery]: readonly unknown[]) => {
      if (typeof rawAccession !== "string" || !rawAccession.trim()) {
        throw new Error("codemode:sec.readFiling(accession, query?) 需要有效的 accessionNumber");
      }
      const accession = rawAccession.trim();
      const filing = await (db ? new D1SecRepository(db).getPublicFiling(ticker, accession) : null);
      if (!filing) return { found: false, message: `未找到申报 ${accession}` };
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
      const full = filingFullText(material).content;
      const query = typeof rawQuery === "string" ? rawQuery.trim().toLowerCase() : "";
      if (!query) {
        return {
          found: true,
          accessionNumber: accession,
          form: filing.form,
          filingDate: filing.filingDate,
          documentUrl: filing.documentUrl,
          totalChars: full.length,
          text: full.slice(0, 12_000),
        };
      }
      const lower = full.toLowerCase();
      const idx = lower.indexOf(query);
      if (idx < 0) {
        return { found: true, accessionNumber: accession, query, matched: false, text: full.slice(0, 6_000) };
      }
      const start = Math.max(0, idx - 1_500);
      const end = Math.min(full.length, idx + 9_000);
      return {
        found: true,
        accessionNumber: accession,
        form: filing.form,
        filingDate: filing.filingDate,
        documentUrl: filing.documentUrl,
        query,
        matched: true,
        offset: start,
        text: full.slice(start, end),
      };
    },
  };
}
