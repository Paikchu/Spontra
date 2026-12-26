import { readCompletePublicationForTicker } from "../../../../foundation/financials/data/publication.ts";
import { readMapDerived } from "../../../../foundation/financials/data/derived.ts";
import { readFilingMaterialState, readMaterialSnapshot } from "../../../../foundation/filing-material/store.ts";
import { exportMaterialWorkspaceFiles } from "../../../../foundation/filing-material/export.ts";
import { filingFullText } from "../../../../foundation/filing-material/fulltext.ts";
import { readFilingOriginal } from "../../../../foundation/filing-material/original.ts";
import type { WorkspaceFile } from "../../../../ai/computer/index.ts";
import { createReadingPass } from "../../../../ai/pi/reading.ts";
import { D1SecRepository, readFiscalFocus } from "../../../../foundation/sec-filings/index.ts";
import type { AnalysisEnv } from "../../../../operations.ts";
import type { ResearchReferenceInput, ResearchSourceRead } from "../../contract.ts";
import type { ResearchSkillDefinition } from "../../tools/host.ts";

function formatReferencesMarkdown(refs: ResearchReferenceInput[]): string {
  if (!refs.length) return "# 补充参考资料\n\n（无额外指定参考资料）\n";
  return [
    "# 补充参考资料",
    "",
    ...refs.map((r, i) => `## ${i + 1}. ${r.label || (r.kind === "url" ? "参考链接" : "补充说明")}\n\n${r.content}`),
  ].join("\n");
}

function buildCompactHistoryCsv(
  quarters: Array<{
    periodEnd: string;
    income?: {
      revenue?: { value?: string | number | null };
      grossProfit?: { value?: string | number | null };
      operatingIncome?: { value?: string | number | null };
      netIncome?: { value?: string | number | null };
    } | null;
  }>,
  capital?: Array<{
    periodEnd: string;
    cashFlow?: { operatingCashFlow?: { value?: string | number | null }; capex?: { value?: string | number | null } };
  }>,
): string {
  const capByPeriod = new Map((capital ?? []).map((c) => [c.periodEnd, c]));
  const rows = ["periodEnd,revenue,grossProfit,operatingIncome,netIncome,operatingCashFlow,capex"];
  for (const q of quarters.slice(0, 12)) {
    const cap = capByPeriod.get(q.periodEnd);
    rows.push(
      [
        q.periodEnd,
        q.income?.revenue?.value ?? "",
        q.income?.grossProfit?.value ?? "",
        q.income?.operatingIncome?.value ?? "",
        q.income?.netIncome?.value ?? "",
        cap?.cashFlow?.operatingCashFlow?.value ?? "",
        cap?.cashFlow?.capex?.value ?? "",
      ].join(","),
    );
  }
  return rows.join("\n");
}

async function loadLatestTranscript(
  env: AnalysisEnv,
  ticker: string,
  accession: string,
  reportDate: string | null,
): Promise<{ title: string; sourceUrl: string | null; text: string } | null> {
  if (!env.DB) return null;
  const row = await env.DB
    .prepare(
      `SELECT title, source_url, content
       FROM company_transcripts
       WHERE ticker = ? AND status = 'ready' AND content IS NOT NULL
         AND (accession = ? OR (? IS NOT NULL AND period_end = ?))
       ORDER BY CASE WHEN accession = ? THEN 0 ELSE 1 END, updated_at DESC
       LIMIT 1`,
    )
    .bind(ticker, accession, reportDate, reportDate, accession)
    .first<{ title: string | null; source_url: string | null; content: string }>()
    .catch(() => null);
  const text = row?.content ?? "";
  if (!row || !text.trim()) return null;
  return {
    title: row.title || `${ticker} 财报电话会`,
    sourceUrl: row.source_url,
    text,
  };
}

export const earningsSkill: ResearchSkillDefinition = {
  id: "earnings",
  displayName: "财报分析",
  subjectKey: ({ ticker, accessionNumber }) =>
    `earnings:${ticker.trim().toUpperCase()}:${(accessionNumber || "latest").trim()}`,

  async prepareWorkspace(env: AnalysisEnv, input) {
    const ticker = input.ticker.trim().toUpperCase();
    const db = env.DB;
    const nowIso = new Date().toISOString();
    const repo = db ? new D1SecRepository(db) : null;
    const initialSources: ResearchSourceRead[] = [];

    let filing = input.accessionNumber && repo
      ? await repo.getPublicFiling(ticker, input.accessionNumber).catch(() => null)
      : null;
    if (!filing && repo) {
      const recent = await repo.listPublicFilings(ticker, null, 15).catch(() => ({ filings: [], nextCursor: null }));
      filing = recent.filings.find((f) => /^(?:10-[QK]|20-F|40-F|8-K|6-K)/.test(f.form)) ?? recent.filings[0] ?? null;
    }

    const accession = filing?.accessionNumber ?? input.accessionNumber ?? "";
    const materialState = accession ? await readFilingMaterialState(env, ticker, accession).catch(() => null) : null;
    const [material, publication, fiscalFocus, transcript, recentFilings] = await Promise.all([
      materialState?.status === "ready" ? readMaterialSnapshot(env, materialState.ref).catch(() => null) : null,
      db ? readCompletePublicationForTicker(db, ticker).catch(() => null) : null,
      db ? readFiscalFocus(db, ticker).catch(() => null) : null,
      accession ? loadLatestTranscript(env, ticker, accession, filing?.reportDate ?? null) : null,
      repo ? repo.listPublicFilings(ticker, null, 12).catch(() => ({ filings: [], nextCursor: null })) : { filings: [], nextCursor: null },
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

    const companyName = fiscalFocus?.issuers.get(ticker)?.name || filing?.companyName || ticker;
    const dataAsOf = filing?.filingDate || filing?.reportDate || nowIso.slice(0, 10);

    const workspaceFiles: WorkspaceFile[] = [
      {
        path: "/workspace/in/filing-meta.json",
        content: JSON.stringify(
          {
            ticker,
            companyName,
            accessionNumber: accession,
            form: filing?.form ?? null,
            filingDate: filing?.filingDate ?? null,
            reportDate: filing?.reportDate ?? null,
            documentUrl: filing?.documentUrl ?? null,
            indexUrl: filing?.indexUrl ?? null,
          },
          null,
          2,
        ),
      },
      {
        path: "/workspace/in/financials-history.csv",
        content: buildCompactHistoryCsv(mergedQuarters as never, (derived?.capital?.quarters ?? []) as never),
      },
      { path: "/workspace/in/references.md", content: formatReferencesMarkdown(input.referenceInputs) },
    ];

    if (material) {
      const exported = exportMaterialWorkspaceFiles(material);
      workspaceFiles.push(...exported.files);
      initialSources.push({
        title: `${ticker} ${filing?.form ?? ""} 原文材料（${accession}）`,
        sourceType: "sec_filing",
        url: filing?.documentUrl,
        readAt: nowIso,
      });
    }
    if (mergedQuarters.length > 0) {
      initialSources.push({
        title: `${ticker} 历史季度财务数据（${Math.min(mergedQuarters.length, 12)} 期）`,
        sourceType: "financials",
        readAt: nowIso,
      });
    }
    if (transcript) {
      workspaceFiles.push({
        path: "/workspace/in/transcript.md",
        content: `# ${transcript.title}\n\n${transcript.text.slice(0, 160_000)}`,
      });
      initialSources.push({
        title: transcript.title,
        sourceType: "transcript",
        url: transcript.sourceUrl ?? undefined,
        readAt: nowIso,
      });
    }

    // Build transient Chinese ReadingPass for the primary filing text when available.
    const readingSources = [];
    if (material) {
      const fulltext = filingFullText(material).content;
      if (fulltext.trim().length > 0) {
        readingSources.push({
          id: `${ticker}-${filing?.form ?? "filing"}-${accession}`,
          files: ["/workspace/in/filing/fulltext.txt"],
          text: fulltext.slice(0, 320_000),
          version: accession,
        });
      }
    }
    const readingPass = readingSources.length ? await createReadingPass(readingSources) : undefined;

    const priorFilings = recentFilings.filings.filter((f) => f.accessionNumber !== accession);
    const contextSummary = [
      `公司：${companyName}（${ticker}）`,
      `目标申报：${filing ? `${filing.form} / 报告期 ${filing.reportDate} / 披露日 ${filing.filingDate} / ${accession}` : "未指定"}`,
      `申报全文材料：${material ? "已就绪" : "暂未准备"}`,
      `财报电话会：${transcript ? transcript.title : "暂未收录"}`,
      `历史财务数据：${mergedQuarters.length} 期`,
      `往期申报：${priorFilings.slice(0, 5).map((f) => `${f.form}(${f.filingDate})`).join("、") || "暂无"}`,
    ].join("\n");

    const secHostModule = {
      readOriginal: async ([rawRef, rawCursor]: readonly unknown[]) => {
        if (!material) return { ok: false, message: "当前申报没有可用的原始文件快照" };
        if (typeof rawRef !== "string" || !rawRef.trim()) return { ok: false, message: "请提供有效的 ref / passageId / factId" };
        return readFilingOriginal(env, [material], {
          ref: rawRef.trim(),
          ...(typeof rawCursor === "string" ? { cursor: rawCursor } : {}),
          maxChars: 20_000,
        }).catch((err: unknown) => ({
          ok: false,
          message: err instanceof Error ? err.message : String(err),
        }));
      },
      readTranscript: async ([rawOffset]: readonly unknown[]) => {
        if (!transcript) return { available: false, message: "本期尚未收录财报电话会" };
        const offset = typeof rawOffset === "number" && Number.isFinite(rawOffset) ? Math.max(0, Math.trunc(rawOffset)) : 0;
        return {
          available: true,
          title: transcript.title,
          totalChars: transcript.text.length,
          offset,
          text: transcript.text.slice(offset, offset + 24_000),
        };
      },
      readPriorFiling: async ([rawAccession, rawQuery]: readonly unknown[]) => {
        if (typeof rawAccession !== "string" || !rawAccession.trim()) {
          return { available: false, message: "请提供往期申报的 accessionNumber" };
        }
        const priorState = await readFilingMaterialState(env, ticker, rawAccession.trim()).catch(() => null);
        const priorMat = priorState?.status === "ready" ? await readMaterialSnapshot(env, priorState.ref).catch(() => null) : null;
        if (!priorMat) return { available: false, message: `未找到 ${rawAccession} 的已准备材料` };
        const full = filingFullText(priorMat).content;
        const query = typeof rawQuery === "string" ? rawQuery.trim().toLowerCase() : "";
        if (!query) return { available: true, totalChars: full.length, text: full.slice(0, 20_000) };
        const idx = full.toLowerCase().indexOf(query);
        const start = idx >= 0 ? Math.max(0, idx - 1500) : 0;
        return { available: true, matched: idx >= 0, offset: start, text: full.slice(start, start + 16_000) };
      },
    };

    return {
      workspaceFiles,
      contextSummary,
      dataAsOf,
      readingPass,
      secHostModule,
      initialSources,
    };
  },
};
