import { WORKSPACE_OUT } from "../../../ai/computer/contract.ts";
import type { ResearchPlan, ResearchRunLaunchSpec, ResearchSkillConfig } from "../contract.ts";
import { citationIssue } from "../skills/business/citations.ts";
import { evidenceDocuments, type EvidenceEntry, type SourceDocument } from "../skills/business/evidence.ts";
import { usesBuiltInBusinessReport } from "../skills/business/report.ts";
import { extractValuationDrivers } from "../skills/business/valuation.ts";
import type { PreparedSkillContext, ResearchJournal } from "../skills/types.ts";
import { VALUATION_PATH } from "../skills/valuation/index.ts";
import { prepareDraft } from "../skills/valuation/model.ts";
import { appendResearchStep } from "../store/runs.ts";
import { listReadPriorFilings, parseJson, readVerifiedWebState, type StateRow } from "./state-store.ts";

export async function loadPriorFilingDocuments(
  prepared: PreparedSkillContext | null,
  journal: ResearchJournal,
  runId: string,
): Promise<SourceDocument[]> {
  const priorFilings = prepared?.priorFilings ?? [];
  const loader = prepared?.loadPriorFilingDocuments;
  if (!priorFilings.length || !loader) return [];
  const readEntries = listReadPriorFilings(journal, runId, priorFilings);
  if (!readEntries.length) return [];
  const groups = await Promise.all(readEntries.map((entry) => loader(entry.accessionNumber).catch(() => [])));
  return groups.flat();
}

export async function loadResearchMaterials(opts: {
  row: StateRow;
  sql: SqlStorage;
  prepared: PreparedSkillContext | null;
  journal: ResearchJournal;
}): Promise<{ docs: SourceDocument[]; entries: EvidenceEntry[] }> {
  const spec = JSON.parse(opts.row.spec_json) as ResearchRunLaunchSpec;
  const filings = await loadPriorFilingDocuments(opts.prepared, opts.journal, opts.row.run_id);
  const web = readVerifiedWebState(opts.sql);
  const local = [...(opts.prepared?.documents ?? []), ...filings];
  return { docs: evidenceDocuments(web, spec.referenceInputs, local), entries: [] };
}

export async function evaluateBusinessDraft(
  row: StateRow,
  skill: ResearchSkillConfig,
  body: string,
  materials: { docs: SourceDocument[]; entries: EvidenceEntry[] },
) {
  const spec = JSON.parse(row.spec_json) as ResearchRunLaunchSpec;
  const drivers = usesBuiltInBusinessReport(skill)
    ? await extractValuationDrivers(
        body,
        spec.ticker,
        row.data_as_of,
        materials.docs,
        parseJson<ResearchPlan>(row.plan_json, { summary: "", items: [] }).businessLines,
      )
    : null;
  const issue = [citationIssue(body, materials.docs, materials.entries), drivers && !drivers.ok ? drivers.issue : null]
    .filter(Boolean)
    .join("\n");
  return { drivers, issue: issue || null };
}

export async function loadValuationDraft(opts: {
  docs: SourceDocument[];
  prepared: PreparedSkillContext | null;
  readWorkspaceFile: (path: string) => Promise<string>;
}) {
  const snapshot = opts.prepared?.valuation;
  if (!snapshot) throw new Error("缺少冻结的估值资料。");
  const raw = await opts.readWorkspaceFile(VALUATION_PATH).catch(() => "");
  if (!raw.trim()) {
    const missing = await opts.readWorkspaceFile(`${WORKSPACE_OUT}/missing.txt`).catch(() => "");
    throw new Error(missing.trim() ? "估值资料不足：" + missing.trim().slice(0, 500) : "尚未提交 valuation.json");
  }
  if (raw.length > 96_000) throw new Error("估值输入过长，请保留关键依据。");
  const proposal = JSON.parse(raw);
  if (snapshot.analysisVersion === 1 && !Array.isArray(proposal?.analysis)) {
    throw new Error("请提交 template.json 的完整估值对象，在其中填入 analysis 数组，缺少适用图表时填写 []。");
  }
  const draft = await prepareDraft(proposal, snapshot.basis, opts.docs, snapshot.previous);
  return { draft, docs: opts.docs };
}

export async function validateValuationDraftForRepair(opts: {
  row: StateRow;
  loadDraft: () => Promise<unknown>;
  getRepairCount: (key: string) => Promise<number>;
  putRepairCount: (key: string, value: number) => Promise<void>;
  db?: D1Database;
}): Promise<string | null> {
  try {
    await opts.loadDraft();
    return null;
  } catch (error) {
    if (String(error).includes("估值资料不足")) return null;
    const missing = String(error).includes("尚未提交 valuation.json");
    const countKey = missing ? "valuation-missing" : "valuation-repairs";
    const repairs = await opts.getRepairCount(countKey);
    if (repairs >= (missing ? 2 : 3)) return null;
    await opts.putRepairCount(countKey, repairs + 1);
    if (opts.db) {
      await appendResearchStep(opts.db, {
        runId: opts.row.run_id,
        phase: "write",
        stepType: "tool_activity",
        summary: "估值输入校验，第 " + (repairs + 1) + " 次修订：" + String(error).slice(0, 280),
      }).catch(() => undefined);
    }
    if (missing) {
      return "尚未写入文件。请直接用 exec 读取 template.json，补全并写入 /workspace/out/valuation.json。若必要资料缺失，写入 /workspace/out/missing.txt。";
    }
    return (
      "请用 edit 或 exec 局部修正 /workspace/out/valuation.json，保留已核实的字段。每组 assumptions 用 1 至 5 项字段和 1 至 4 条原文证据，模板中的 watch 必须保留。"
      + String(error).slice(0, 600)
    );
  }
}
