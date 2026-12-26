import { readFilingMaterialState, readMaterialSnapshot } from "../../../../foundation/filing-material/store.ts";
import { filingFullText } from "../../../../foundation/filing-material/fulltext.ts";
import { D1SecRepository, readFiscalFocus } from "../../../../foundation/sec-filings/index.ts";
import type { AnalysisEnv } from "../../../../operations.ts";
import type { ResearchSourceRead } from "../../contract.ts";
import { formatReferencesMarkdown, readResearchFinancials } from "../workspace-inputs.ts";
import type { ResearchSkillDefinition } from "../../tools/host.ts";

export const businessSkill: ResearchSkillDefinition = {
  id: "business",
  displayName: "公司业务分析",
  subjectKey: ({ ticker }) => `business:${ticker.trim().toUpperCase()}`,

  async prepareWorkspace(env: AnalysisEnv, input) {
    const ticker = input.ticker.trim().toUpperCase();
    const db = env.DB;
    const nowIso = new Date().toISOString();
    const initialSources: ResearchSourceRead[] = [];

    const [financials, fiscalFocus, filingsPage] = await Promise.all([
      readResearchFinancials(db, ticker, "business"),
      db ? readFiscalFocus(db, ticker).catch(() => null) : null,
      db ? new D1SecRepository(db).listPublicFilings(ticker, null, 20).catch(() => ({ filings: [], nextCursor: null })) : { filings: [], nextCursor: null },
    ]);

    const companyName = fiscalFocus?.issuers.get(ticker)?.name || filingsPage.filings[0]?.companyName || ticker;
    const latestPeriod = financials.latestPeriod ?? filingsPage.filings[0]?.reportDate ?? nowIso.slice(0, 10);

    const filingsSummary = filingsPage.filings.map((f) => ({
      accessionNumber: f.accessionNumber,
      form: f.form,
      filingDate: f.filingDate,
      reportDate: f.reportDate,
      documentUrl: f.documentUrl,
      indexUrl: f.indexUrl,
    }));

    if (financials.quarterCount > 0) {
      initialSources.push({
        title: `${ticker} 标准化财务报表（${financials.quarterCount} 个季度，截至 ${latestPeriod}）`,
        sourceType: "financials",
        readAt: nowIso,
      });
    }
    if (filingsSummary.length > 0) {
      initialSources.push({
        title: `${ticker} SEC 申报索引（${filingsSummary.length} 份）`,
        sourceType: "sec_filing",
        readAt: nowIso,
      });
    }

    const companyMeta = {
      ticker,
      companyName,
      latestPeriodEnd: latestPeriod,
      currency: financials.currency ?? null,
      fiscalYearEndMonth: fiscalFocus?.issuers.get(ticker)?.fiscalYearEndMonth ?? null,
    };

    const workspaceFiles = [
      { path: "/workspace/in/company.json", content: JSON.stringify(companyMeta, null, 2) },
      { path: "/workspace/in/financials.csv", content: financials.csv },
      { path: "/workspace/in/filings-index.json", content: JSON.stringify(filingsSummary, null, 2) },
      { path: "/workspace/in/references.md", content: formatReferencesMarkdown(input.referenceInputs) },
    ];

    const contextSummary = [
      `公司：${companyName}（${ticker}）`,
      `最新财务报告期：${latestPeriod}`,
      `可用季度财务数据：${financials.quarterCount} 期`,
      `可用 SEC 申报：${filingsSummary.slice(0, 8).map((f) => `${f.form} (${f.filingDate}, ${f.accessionNumber})`).join("、") || "暂无"}`,
    ].join("\n");

    const secHostModule = {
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

    return {
      workspaceFiles,
      contextSummary,
      dataAsOf: latestPeriod,
      secHostModule,
      initialSources,
    };
  },
};
