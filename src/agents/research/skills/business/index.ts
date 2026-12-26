import { readCompletePublicationForTicker } from "../../../../foundation/financials/data/publication.ts";
import { readMapDerived } from "../../../../foundation/financials/data/derived.ts";
import { readFilingMaterialState, readMaterialSnapshot } from "../../../../foundation/filing-material/store.ts";
import { filingFullText } from "../../../../foundation/filing-material/fulltext.ts";
import { D1SecRepository, readFiscalFocus } from "../../../../foundation/sec-filings/index.ts";
import type { AnalysisEnv } from "../../../../operations.ts";
import type { ResearchReferenceInput, ResearchSourceRead } from "../../contract.ts";
import type { ResearchSkillDefinition } from "../../tools/host.ts";

function csvCell(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function formatFinancialsCsv(
  quarters: Array<{
    periodEnd: string;
    fiscalYear?: number | null;
    fiscalQuarter?: number | null;
    income?: {
      revenue?: { value?: string | number | null };
      grossProfit?: { value?: string | number | null };
      operatingIncome?: { value?: string | number | null };
      netIncome?: { value?: string | number | null };
    } | null;
    segments?: Array<{ name?: string; label?: string; revenue?: { value?: string | number | null } }>;
  }>,
  capital?: Array<{
    periodEnd: string;
    cashFlow?: { operatingCashFlow?: { value?: string | number | null }; capex?: { value?: string | number | null } };
    balanceSheet?: { cash?: { value?: string | number | null }; debt?: { value?: string | number | null } };
  }>,
): string {
  const capByPeriod = new Map((capital ?? []).map((c) => [c.periodEnd, c]));
  const header = ["periodEnd", "fiscal", "revenue", "grossProfit", "operatingIncome", "netIncome", "operatingCashFlow", "capex", "cash", "debt", "segments"];
  const rows = [header.join(",")];
  for (const q of quarters) {
    const cap = capByPeriod.get(q.periodEnd);
    const fiscal = q.fiscalYear && q.fiscalQuarter ? `FY${q.fiscalYear}Q${q.fiscalQuarter}` : "";
    const segs = (q.segments ?? [])
      .slice(0, 8)
      .map((s) => `${s.label || s.name || "seg"}:${s.revenue?.value ?? ""}`)
      .join(" | ");
    rows.push(
      [
        q.periodEnd,
        fiscal,
        q.income?.revenue?.value ?? "",
        q.income?.grossProfit?.value ?? "",
        q.income?.operatingIncome?.value ?? "",
        q.income?.netIncome?.value ?? "",
        cap?.cashFlow?.operatingCashFlow?.value ?? "",
        cap?.cashFlow?.capex?.value ?? "",
        cap?.balanceSheet?.cash?.value ?? "",
        cap?.balanceSheet?.debt?.value ?? "",
        segs,
      ].map(csvCell).join(","),
    );
  }
  return rows.join("\n");
}

function formatReferencesMarkdown(refs: ResearchReferenceInput[]): string {
  if (!refs.length) return "# 补充参考资料\n\n（无额外指定参考资料）\n";
  return [
    "# 补充参考资料",
    "",
    ...refs.map((r, i) => `## ${i + 1}. ${r.label || (r.kind === "url" ? "参考链接" : "补充说明")}\n\n${r.content}`),
  ].join("\n");
}

export const businessSkill: ResearchSkillDefinition = {
  id: "business",
  displayName: "公司业务分析",
  subjectKey: ({ ticker }) => `business:${ticker.trim().toUpperCase()}`,

  async prepareWorkspace(env: AnalysisEnv, input) {
    const ticker = input.ticker.trim().toUpperCase();
    const db = env.DB;
    const nowIso = new Date().toISOString();
    const initialSources: ResearchSourceRead[] = [];

    const [publication, fiscalFocus, filingsPage] = await Promise.all([
      db ? readCompletePublicationForTicker(db, ticker).catch(() => null) : null,
      db ? readFiscalFocus(db, ticker).catch(() => null) : null,
      db ? new D1SecRepository(db).listPublicFilings(ticker, null, 20).catch(() => ({ filings: [], nextCursor: null })) : { filings: [], nextCursor: null },
    ]);

    const flow = publication?.status === "ready" ? publication.flow : null;
    const derived = db && flow ? await readMapDerived(db, flow).catch(() => null) : null;
    const mergedQuarters = flow
      ? [
          ...new Map(
            [...(derived?.reports?.quarters ?? []), ...flow.quarters].map((q) => [q.periodEnd, q]),
          ).values(),
        ].sort((a, b) => b.periodEnd.localeCompare(a.periodEnd))
      : [];

    const companyName = fiscalFocus?.issuers.get(ticker)?.name || filingsPage.filings[0]?.companyName || ticker;
    const latestPeriod = mergedQuarters[0]?.periodEnd ?? filingsPage.filings[0]?.reportDate ?? nowIso.slice(0, 10);

    const financialsCsv = formatFinancialsCsv(
      mergedQuarters as never,
      (derived?.capital?.quarters ?? []) as never,
    );

    const filingsSummary = filingsPage.filings.map((f) => ({
      accessionNumber: f.accessionNumber,
      form: f.form,
      filingDate: f.filingDate,
      reportDate: f.reportDate,
      documentUrl: f.documentUrl,
      indexUrl: f.indexUrl,
    }));

    if (mergedQuarters.length > 0) {
      initialSources.push({
        title: `${ticker} 标准化财务报表（${mergedQuarters.length} 个季度，截至 ${latestPeriod}）`,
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
      currency: flow?.quarters[0]?.currency ?? "USD",
      fiscalYearEndMonth: fiscalFocus?.issuers.get(ticker)?.fiscalYearEndMonth ?? null,
    };

    const workspaceFiles = [
      { path: "/workspace/in/company.json", content: JSON.stringify(companyMeta, null, 2) },
      { path: "/workspace/in/financials.csv", content: financialsCsv },
      { path: "/workspace/in/filings-index.json", content: JSON.stringify(filingsSummary, null, 2) },
      { path: "/workspace/in/references.md", content: formatReferencesMarkdown(input.referenceInputs) },
    ];

    const contextSummary = [
      `公司：${companyName}（${ticker}）`,
      `最新财务报告期：${latestPeriod}`,
      `可用季度财务数据：${mergedQuarters.length} 期`,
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
            text: full.slice(0, 24_000),
          };
        }
        const lower = full.toLowerCase();
        const idx = lower.indexOf(query);
        if (idx < 0) {
          return { found: true, accessionNumber: accession, query, matched: false, text: full.slice(0, 6_000) };
        }
        const start = Math.max(0, idx - 2_000);
        const end = Math.min(full.length, idx + 14_000);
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
