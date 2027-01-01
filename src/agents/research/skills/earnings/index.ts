import type { MaterialRef } from "../../../../foundation/filing-material/contract.ts";
import { exportMaterialWorkspaceFiles } from "../../../../foundation/filing-material/export.ts";
import { filingFullText } from "../../../../foundation/filing-material/fulltext.ts";
import { readFilingMaterialState, readMaterialSnapshot } from "../../../../foundation/filing-material/store.ts";
import type { WorkspaceFile } from "../../../../ai/computer/index.ts";
import { D1SecRepository, readFiscalFocus } from "../../../../foundation/sec-filings/index.ts";
import type { AnalysisEnv } from "../../../../operations.ts";
import type { ResearchSourceRead } from "../../contract.ts";
import { EARNINGS_SKILL_MD } from "../../prompts-source.ts";
import { extractMarkdownMeta } from "../../reports/validate.ts";
import type { ResearchJournal, ResearchSkillDefinition } from "../../tools/host.ts";
import { priorFilingFileName, type PriorFilingManifestEntry } from "../../tools/input-mount.ts";
import { formatReferencesMarkdown, readResearchFinancials } from "../workspace-inputs.ts";

const MAX_PRIOR_FILINGS = 20;
const MAX_TRANSCRIPT_CHARS = 160_000;

export type FrozenEarningsSnapshot = {
  ticker: string;
  companyName: string;
  accessionNumber: string;
  dataAsOf: string;
  filing: {
    form: string;
    filingDate: string;
    reportDate: string | null;
    acceptedAt: string | null;
    documentUrl: string | null;
    indexUrl: string | null;
  } | null;
  materialRef: MaterialRef | null;
  transcript: {
    title: string;
    sourceUrl: string | null;
    text: string;
  } | null;
  financialsCsv: string;
  quarterCount: number;
  priorFilings: PriorFilingManifestEntry[];
};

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
    text: text.slice(0, MAX_TRANSCRIPT_CHARS),
  };
}

function usesBuiltInEarningsReport(instructionsMd: string | undefined): boolean {
  return Boolean(instructionsMd && instructionsMd.trim() === EARNINGS_SKILL_MD);
}

function formatPriorFilingDocument(
  prior: PriorFilingManifestEntry,
  content: string | null,
): string {
  const header = [
    `# ${prior.form} (${prior.filingDate}) ${prior.accessionNumber}`,
    ...(prior.reportDate ? [`Report Date: ${prior.reportDate}`] : []),
    ...(prior.documentUrl ? [`Public Source: ${prior.documentUrl}`] : []),
    "",
  ].join("\n");
  if (!content || !content.trim()) {
    return `${header}该往期申报暂无本地全文快照。如需核对细节，请参考公开申报链接并在报告中如实说明资料局限。\n`;
  }
  return `${header}${content}`;
}

function createPriorFilingLoader(
  env: AnalysisEnv,
  ticker: string,
  priorFilings: PriorFilingManifestEntry[],
  journal?: ResearchJournal,
): (accessionNumber: string) => Promise<string | null> {
  const byAccession = new Map(priorFilings.map((entry) => [entry.accessionNumber, entry]));
  return async (rawAccession: string) => {
    const accessionNumber = rawAccession.trim();
    const prior = byAccession.get(accessionNumber);
    if (!prior) return null;

    const pinKey = `prior-sec:${accessionNumber}`;
    let pinnedRef: MaterialRef | null = null;
    const storedPin = journal?.get(pinKey);
    if (storedPin) {
      const parsed = JSON.parse(storedPin) as { ref: MaterialRef | null };
      pinnedRef = parsed.ref ?? null;
    } else {
      const priorState = env.DB ? await readFilingMaterialState(env, ticker, accessionNumber).catch(() => null) : null;
      pinnedRef = priorState?.status === "ready" ? priorState.ref : null;
      if (journal) {
        const persisted = JSON.parse(journal.putOnce(pinKey, JSON.stringify({ ref: pinnedRef }))) as { ref: MaterialRef | null };
        pinnedRef = persisted.ref ?? null;
      }
    }

    if (!pinnedRef || !env.SEC_FILINGS) {
      return formatPriorFilingDocument(prior, null);
    }
    const priorMat = await readMaterialSnapshot(env, pinnedRef).catch(() => null);
    if (!priorMat || priorMat.ref.ticker !== ticker || priorMat.ref.accession !== accessionNumber) {
      return formatPriorFilingDocument(prior, null);
    }
    return formatPriorFilingDocument(prior, filingFullText(priorMat).content);
  };
}

export const earningsSkill: ResearchSkillDefinition = {
  id: "earnings",
  tools: {
    research: [],
    web: [],
    sec: [],
    business: [],
  },
  displayName: "财报分析",
  subjectKey: ({ ticker, accessionNumber }) =>
    `earnings:${ticker.trim().toUpperCase()}:${(accessionNumber || "latest").trim()}`,

  reportIssue(markdown, skill) {
    if (
      /^\s*await\s+(?:[\w$]+\.)?writeFile\(\s*["']\/workspace\/out\/report\.md["']/m.test(markdown) ||
      /^\s*(?:const|let|var)\s+[^\n=]+\s*=\s*await\s+import\(\s*["']codemode:/m.test(markdown)
    ) {
      return "请删除误写进财报报告的工作区脚本和工具调用，只保留给读者的中文正文。";
    }
    if (!usesBuiltInEarningsReport(skill.instructionsMd)) return null;
    const { toc } = extractMarkdownMeta(markdown, "earnings");
    const h2Count = toc.filter((entry) => entry.level === 2).length;
    if (h2Count < 2) {
      return "财报报告结构不完整（至少需要包含核心结论、财务分析与风险/参考等二级标题），请补全后再提交。";
    }
    if (markdown.trim().length < 500) {
      return "财报报告正文过短，请补充完整财务数据对比、经营拆解与风险说明。";
    }
    return null;
  },

  async prepareWorkspace(env: AnalysisEnv, input) {
    const ticker = input.ticker.trim().toUpperCase();
    const db = env.DB;
    const nowIso = new Date().toISOString();
    const repo = db ? new D1SecRepository(db) : null;

    const previous = input.journal?.get("earnings-snapshot");
    if (input.restoring && !previous) {
      throw new Error("未找到本次财报研究的冻结输入快照，已停止恢复。");
    }

    let snapshot: FrozenEarningsSnapshot;
    let material = null;

    if (previous) {
      snapshot = JSON.parse(previous) as FrozenEarningsSnapshot;
      if (snapshot.ticker !== ticker) {
        throw new Error("本次财报研究快照与公司代码不匹配，已停止分析。");
      }
      if (snapshot.materialRef) {
        material = await readMaterialSnapshot(env, snapshot.materialRef);
        if (material.ref.ticker !== ticker || material.ref.accession !== snapshot.accessionNumber) {
          throw new Error("财报原文快照与冻结申报不匹配，已停止分析。");
        }
      }
    } else {
      const filing = input.accessionNumber && repo ? await repo.getPublicFiling(ticker, input.accessionNumber) : null;
      if (repo && !filing) throw new Error("未找到本次研究绑定的财报，已停止分析。");

      const accession = filing?.accessionNumber ?? input.accessionNumber ?? "";
      const materialState = accession && db ? await readFilingMaterialState(env, ticker, accession) : null;
      const [loadedMaterial, financials, fiscalFocus, transcript, recentFilings] = await Promise.all([
        materialState?.status === "ready" ? readMaterialSnapshot(env, materialState.ref) : null,
        readResearchFinancials(db, ticker, "earnings", filing?.filingDate),
        db ? readFiscalFocus(db, ticker).catch(() => null) : null,
        accession ? loadLatestTranscript(env, ticker, accession, filing?.reportDate ?? null) : null,
        repo ? repo.listPublicFilings(ticker, null, 50).catch(() => ({ filings: [], nextCursor: null })) : { filings: [], nextCursor: null },
      ]);

      if (repo && (!loadedMaterial || loadedMaterial.ref.ticker !== ticker || loadedMaterial.ref.accession !== accession)) {
        throw new Error("财报原文缺失或与指定申报不匹配，已停止分析。");
      }
      material = loadedMaterial;

      const companyName = fiscalFocus?.issuers.get(ticker)?.name || filing?.companyName || ticker;
      const dataAsOf = filing?.filingDate || filing?.reportDate || nowIso.slice(0, 10);
      const isPrior = (f: typeof recentFilings.filings[number]) =>
        f.accessionNumber !== accession
        && f.filingDate <= dataAsOf
        && (!filing?.acceptedAt || !f.acceptedAt || Date.parse(f.acceptedAt) <= Date.parse(filing.acceptedAt));
      const priorFilings: PriorFilingManifestEntry[] = recentFilings.filings
        .filter((f) => isPrior(f) && /^(?:10-[QK]|20-F|40-F|6-K|8-K)(?:\/A)?$/.test(f.form))
        .slice(0, MAX_PRIOR_FILINGS)
        .map(({ accessionNumber, form, filingDate, reportDate, documentUrl }) => ({
          accessionNumber,
          form,
          filingDate,
          reportDate: reportDate ?? null,
          documentUrl: documentUrl ?? null,
          fileName: priorFilingFileName({ filingDate, form, accessionNumber }),
        }));

      snapshot = {
        ticker,
        companyName,
        accessionNumber: accession,
        dataAsOf,
        filing: filing
          ? {
              form: filing.form,
              filingDate: filing.filingDate,
              reportDate: filing.reportDate ?? null,
              acceptedAt: filing.acceptedAt ?? null,
              documentUrl: filing.documentUrl ?? null,
              indexUrl: filing.indexUrl ?? null,
            }
          : null,
        materialRef: material?.ref ?? null,
        transcript,
        financialsCsv: financials.csv,
        quarterCount: financials.quarterCount,
        priorFilings,
      };
      if (input.journal) {
        snapshot = JSON.parse(input.journal.putOnce("earnings-snapshot", JSON.stringify(snapshot))) as FrozenEarningsSnapshot;
      }
    }

    const { companyName, accessionNumber: accession, dataAsOf, filing, transcript, financialsCsv, quarterCount, priorFilings } = snapshot;
    const initialSources: ResearchSourceRead[] = [];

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
            priorFilings: priorFilings.map((prior) => ({
              accessionNumber: prior.accessionNumber,
              form: prior.form,
              filingDate: prior.filingDate,
              reportDate: prior.reportDate ?? null,
              documentUrl: prior.documentUrl ?? null,
              workspacePath: `/workspace/in/prior-filings/${prior.fileName}`,
            })),
          },
          null,
          2,
        ),
      },
      {
        path: "/workspace/in/financials-history.csv",
        content: financialsCsv,
      },
      { path: "/workspace/in/references.md", content: formatReferencesMarkdown(input.referenceInputs) },
    ];

    if (material) {
      const exported = exportMaterialWorkspaceFiles(material);
      workspaceFiles.push(...exported.files);
      initialSources.push({
        title: `${ticker} ${filing?.form ?? ""} 原文材料（${accession}）`,
        sourceType: "sec_filing",
        url: filing?.documentUrl ?? undefined,
        readAt: nowIso,
      });
    }
    if (quarterCount > 0) {
      initialSources.push({
        title: `${ticker} 历史季度财务数据（${quarterCount} 期）`,
        sourceType: "financials",
        readAt: nowIso,
      });
    }
    if (transcript) {
      workspaceFiles.push({
        path: "/workspace/in/transcript.md",
        content: `# ${transcript.title}\n\n${transcript.text}`,
      });
      initialSources.push({
        title: transcript.title,
        sourceType: "transcript",
        url: transcript.sourceUrl ?? undefined,
        readAt: nowIso,
      });
    }

    const contextSummary = [
      `公司：${companyName}（${ticker}）`,
      `目标申报：${filing ? `${filing.form} / 报告期 ${filing.reportDate} / 披露日 ${filing.filingDate} / ${accession}` : "未指定"}`,
      `申报全文材料：${material ? "已就绪（只读挂载于 /workspace/in/filing/）" : "暂未准备"}`,
      `财报电话会：${transcript ? `${transcript.title}（/workspace/in/transcript.md）` : "暂未收录"}`,
      `历史财务数据：${quarterCount} 期（/workspace/in/financials-history.csv）`,
      `往期申报：${priorFilings.slice(0, 5).map((f) => `${f.form}(${f.filingDate}) /workspace/in/prior-filings/${f.fileName}`).join("、") || "暂无"}`,
    ].join("\n");

    return {
      workspaceFiles,
      contextSummary,
      dataAsOf,
      researchCutoff: filing?.acceptedAt || dataAsOf,
      priorFilings,
      loadPriorFiling: createPriorFilingLoader(env, ticker, priorFilings, input.journal),
      initialSources,
    };
  },
};
