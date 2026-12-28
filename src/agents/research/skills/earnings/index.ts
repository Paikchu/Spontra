import { PLAN_TOOLS, WEB_TOOLS } from "../../tools/policy.ts";
import { readFilingMaterialState, readMaterialSnapshot } from "../../../../foundation/filing-material/store.ts";
import { exportMaterialWorkspaceFiles } from "../../../../foundation/filing-material/export.ts";
import { filingFullText } from "../../../../foundation/filing-material/fulltext.ts";
import { readFilingOriginal } from "../../../../foundation/filing-material/original.ts";
import type { WorkspaceFile } from "../../../../ai/computer/index.ts";
import { createReadingPass } from "../../../../ai/pi/reading.ts";
import { D1SecRepository, readFiscalFocus } from "../../../../foundation/sec-filings/index.ts";
import type { AnalysisEnv } from "../../../../operations.ts";
import type { ResearchSourceRead } from "../../contract.ts";
import { formatReferencesMarkdown, readResearchFinancials } from "../workspace-inputs.ts";
import type { ResearchSkillDefinition } from "../../tools/host.ts";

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
  tools: {
    research: PLAN_TOOLS,
    web: WEB_TOOLS,
    sec: ["readOriginal", "readTranscript", "readPriorFiling"],
    business: [],
  },
  displayName: "财报分析",
  subjectKey: ({ ticker, accessionNumber }) =>
    `earnings:${ticker.trim().toUpperCase()}:${(accessionNumber || "latest").trim()}`,

  async prepareWorkspace(env: AnalysisEnv, input) {
    const ticker = input.ticker.trim().toUpperCase();
    const db = env.DB;
    const nowIso = new Date().toISOString();
    const repo = db ? new D1SecRepository(db) : null;
    const initialSources: ResearchSourceRead[] = [];

    const filing = input.accessionNumber && repo ? await repo.getPublicFiling(ticker, input.accessionNumber) : null;
    if (repo && !filing) throw new Error("未找到本次研究绑定的财报，已停止分析。");

    const accession = filing?.accessionNumber ?? input.accessionNumber ?? "";
    const materialState = accession ? await readFilingMaterialState(env, ticker, accession) : null;
    const [material, financials, fiscalFocus, transcript, recentFilings] = await Promise.all([
      materialState?.status === "ready" ? readMaterialSnapshot(env, materialState.ref) : null,
      readResearchFinancials(db, ticker, "earnings", filing?.filingDate),
      db ? readFiscalFocus(db, ticker).catch(() => null) : null,
      accession ? loadLatestTranscript(env, ticker, accession, filing?.reportDate ?? null) : null,
      repo ? repo.listPublicFilings(ticker, null, 50).catch(() => ({ filings: [], nextCursor: null })) : { filings: [], nextCursor: null },
    ]);

    if (repo && (!material || material.ref.ticker !== ticker || material.ref.accession !== accession))
      throw new Error("财报原文缺失或与指定申报不匹配，已停止分析。");
    const companyName = fiscalFocus?.issuers.get(ticker)?.name || filing?.companyName || ticker;
    const dataAsOf = filing?.filingDate || filing?.reportDate || nowIso.slice(0, 10);
    const isPrior = (f: typeof recentFilings.filings[number]) => f.accessionNumber !== accession && f.filingDate <= dataAsOf
      && (!filing?.acceptedAt || !f.acceptedAt || Date.parse(f.acceptedAt) <= Date.parse(filing.acceptedAt));
    const priorFilings = recentFilings.filings
      .filter(f => isPrior(f) && /^(?:10-[QK]|20-F|40-F|6-K|8-K)(?:\/A)?$/.test(f.form))
      .map(({ accessionNumber, form, filingDate, reportDate, documentUrl }) =>
        ({ accessionNumber, form, filingDate, reportDate, documentUrl }));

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
            transcriptUrl: transcript?.sourceUrl ?? null,
            priorFilings,
          },
          null,
          2,
        ),
      },
      {
        path: "/workspace/in/financials-history.csv",
        content: financials.csv,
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
    if (financials.quarterCount > 0) {
      initialSources.push({
        title: `${ticker} 历史季度财务数据（${financials.quarterCount} 期）`,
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

    const contextSummary = [
      `公司：${companyName}（${ticker}）`,
      `目标申报：${filing ? `${filing.form} / 报告期 ${filing.reportDate} / 披露日 ${filing.filingDate} / ${accession}` : "未指定"}`,
      `申报全文材料：${material ? "已就绪" : "暂未准备"}`,
      `财报电话会：${transcript ? transcript.title : "暂未收录"}`,
      `历史财务数据：${financials.quarterCount} 期`,
      `往期申报：${priorFilings.slice(0, 5).map((f) => `${f.form}(${f.filingDate}) ${f.accessionNumber}`).join("、") || "暂无"}`,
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
          sourceUrl: transcript.sourceUrl,
          totalChars: transcript.text.length,
          offset,
          text: transcript.text.slice(offset, offset + 24_000),
        };
      },
      readPriorFiling: async ([rawAccession, rawQuery]: readonly unknown[]) => {
        if (typeof rawAccession !== "string" || !rawAccession.trim()) {
          return { available: false, message: "请提供往期申报的 accessionNumber" };
        }
        const number = rawAccession.trim();
        const prior = recentFilings.filings.find(f => f.accessionNumber === number) ?? await repo?.getPublicFiling(ticker, number);
        if (!prior || !isPrior(prior))
          return { available: false, message: "不属于本公司当时已披露的往期申报" };
        const priorState = await readFilingMaterialState(env, ticker, number).catch(() => null);
        const priorMat = priorState?.status === "ready" ? await readMaterialSnapshot(env, priorState.ref).catch(() => null) : null;
        if (!priorMat || priorMat.ref.ticker !== ticker || priorMat.ref.accession !== number)
          return { available: false, documentUrl: prior.documentUrl, message: "暂无已准备材料，可按公开申报网址核对。" };
        const full = filingFullText(priorMat).content;
        const query = typeof rawQuery === "string" ? rawQuery.trim().toLowerCase() : "";
        if (!query) return { available: true, documentUrl: prior.documentUrl, totalChars: full.length, text: full.slice(0, 20_000) };
        const idx = full.toLowerCase().indexOf(query);
        const start = idx >= 0 ? Math.max(0, idx - 1500) : 0;
        return { available: true, documentUrl: prior.documentUrl, matched: idx >= 0, offset: start, text: full.slice(start, start + 16_000) };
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
