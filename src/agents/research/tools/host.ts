import { z } from "zod";
import { businessTools, evidenceDocuments, type SourceDocument, type EvidenceEntry } from "../skills/business/evidence.ts";
import { businessGuide, strictBusinessLinesSchema } from "../skills/business/classifier.ts";
import { emptyWorkspaceWebState, executeWebRead, executeWebSearch, type WorkspaceFile, type WorkspaceWebState } from "../../../ai/computer/index.ts";
import { writeWorkspaceFile } from "../../../ai/computer/fs-helpers.ts";
import type { ReadingPass } from "../../../ai/pi/reading.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type {
  ResearchPlan,
  ResearchReferenceInput,
  ResearchSkillConfig,
  ResearchSkillId,
  ResearchSourceRead,
} from "../contract.ts";
import type { ResearchHostModules } from "./registry.ts";
import type { PriorFilingManifestEntry } from "./input-mount.ts";
import { skillTools } from "../skills/registry.ts";
import { permittedMethods, researchWebLimits, type SkillTools } from "./policy.ts";

/** Per-run input snapshot retained across Durable Object restarts. */
export type ResearchJournal = {
  get(key: string): string | null;
  putOnce(key: string, json: string): string;
};

export type PreparedSkillContext = {
  valuation?: import("../skills/valuation/snapshot.ts").ValuationSnapshot;
  researchCutoff?: string;
  workspaceFiles: WorkspaceFile[];
  contextSummary: string;
  productLeads?: string[];
  documents?: SourceDocument[];
  dataAsOf: string;
  readingPass?: ReadingPass;
  secHostModule?: ResearchHostModules["sec"];
  priorFilings?: PriorFilingManifestEntry[];
  loadPriorFiling?: (accessionNumber: string) => Promise<string | null>;
  initialSources: ResearchSourceRead[];
};

export type ResearchSkillDefinition = {
  id: ResearchSkillId;
  tools: SkillTools;
  displayName: string;
  subjectKey(params: { ticker: string; accessionNumber?: string | null; sourceFingerprint?: string | null }): string;
  reportIssue?(markdown: string, skill: ResearchSkillConfig, web: WorkspaceWebState, canResearch?: boolean): string | null;
  prepareWorkspace(
    env: AnalysisEnv,
    input: {
      ticker: string;
      accessionNumber?: string | null;
      objective: string;
      referenceInputs: ResearchReferenceInput[];
      runId: string;
      triggerMode?: "admin" | "auto";
      researchDate?: string;
      journal?: ResearchJournal;
      restoring?: boolean;
    },
  ): Promise<PreparedSkillContext>;
};

const planUpdateSchema = z.object({
  summary: z.string().min(1).max(500).optional(),
  items: z.array(
    z.object({
      id: z.string().min(1).max(64),
      goal: z.string().min(1).max(240),
      status: z.enum(["pending", "in_progress", "done", "skipped"]),
      findings: z.array(z.string().max(500)).max(20).optional(),
      openQuestions: z.array(z.string().max(300)).max(20).optional(),
      sources: z.array(z.string().max(500)).max(20).optional(),
      addedInRound: z.number().int().min(0).max(10).optional(),
    }),
  ).min(1).max(20),
});

const businessPlanUpdateSchema = planUpdateSchema.partial({ items: true })
  .extend({ businessLines: strictBusinessLinesSchema.optional() })
  .refine(patch => patch.items || patch.businessLines, "请提供研究问题或业务分类。");

const followupSchema = z.object({
  reason: z.string().min(2).max(400),
  newQuestions: z.array(z.string().min(2).max(240)).min(1).max(5),
});

const sourceSchema = z.object({
  title: z.string().min(1).max(200),
  sourceType: z.enum(["sec_filing", "financials", "transcript", "web", "operator"]),
  url: z.url().startsWith("https://").optional(),
});

type ResearchHostContext = {
  env: AnalysisEnv;
  skill: ResearchSkillConfig;
  ticker: string;
  runId: string;
  webState: WorkspaceWebState;
  referenceInputs?: ResearchReferenceInput[];
  localDocs?: SourceDocument[];
  onEvidence?: (entries: EvidenceEntry[]) => Promise<void>;
  onFilingRead?: (document: SourceDocument) => Promise<void>;
  secModule?: ResearchHostModules["sec"];
  researchCutoff?: string;
  getPlan: () => ResearchPlan;
  getFollowupRound: () => number;
  onUpdatePlan: (plan: ResearchPlan, summary: string) => Promise<void>;
  onStartFollowup: (round: number, reason: string, questions: string[]) => Promise<void>;
  onRecordSource: (source: ResearchSourceRead) => Promise<void>;
  onReportProgress: (summary: string) => Promise<void>;
  onWebSearchUsed: (used: number) => Promise<void>;
  workspaceWrite?: (path: string, content: string) => Promise<void>;
};

function createWebTools(ctx: ResearchHostContext, names: SkillTools["web"]): ResearchHostModules["web"] {
  const { env, skill, runId, ticker, webState } = ctx;
  if (!names.length) return undefined;

  const policy = {
    operationId: runId,
    asOf: ctx.researchCutoff,
    preservePublishedTime: skill.skillId === "news",
    ticker,
    // Live news must not inherit day-old search results or evict longer-lived research pages.
    cache: skill.skillId === "news" ? { scope: `news:${ticker}`, maxAgeMs: 10 * 60_000 } : undefined,
    ...researchWebLimits(skill),
  };

  return permittedMethods(names, {
    async search([query]) {
      if (typeof query !== "string") throw new Error("codemode:web.search(query) 需要字符串参数");
      const results = await executeWebSearch(env, policy, webState, query);
      await ctx.onWebSearchUsed(webState.used.searches);
      return results;
    },
    async read([target]) {
      if (typeof target !== "string") throw new Error("codemode:web.read(hitOrUrl) 需要字符串参数");
      const page = await executeWebRead(env, policy, webState, target);
      await ctx.onRecordSource({
        title: (page.title || page.url || target).slice(0, 200),
        sourceType: "web",
        url: page.url,
        readAt: new Date().toISOString(),
      });
      await ctx.onWebSearchUsed(webState.used.searches);
      return page;
    },
  });
}

function createSecTools(
  { secModule, ticker, onRecordSource, onFilingRead }: ResearchHostContext,
  names: SkillTools["sec"],
): ResearchHostModules["sec"] {
  if (!secModule || !names.length) return undefined;
  const methods = permittedMethods(names, secModule);
  const readFiling = methods.readFiling;
  if (!readFiling) return methods;

  return {
    ...methods,
    async readFiling(args, context) {
      const result = await readFiling(args, context);
      if (!result || typeof result !== "object") return result;
      const filing = result as Record<string, unknown>;
      if (filing.found !== true || typeof filing.text !== "string" || !filing.text.trim()) return result;

      const url = typeof filing.documentUrl === "string" && filing.documentUrl.startsWith("https://")
        ? filing.documentUrl : undefined;
      const filename = typeof filing.filename === "string" ? ` · ${filing.filename}` : "";
      const title = `${filing.form || "SEC"} ${filing.accessionNumber || ""}${filename}`.trim();
      if (typeof filing.sourceId === "string") {
        await onFilingRead?.({
          id: filing.sourceId, title, text: filing.text, url,
          date: typeof filing.filingDate === "string" ? filing.filingDate : null,
        });
      }
      await onRecordSource({
        title: `${ticker} ${title}`.slice(0, 200),
        sourceType: "sec_filing",
        ...(url ? { url } : {}),
        readAt: new Date().toISOString(),
      });
      return result;
    },
  };
}

export function describeResearchAccess(modules: ResearchHostModules): string {
  const secMethods = Object.keys(modules.sec ?? {});
  return [
    secMethods.length ? `本次 codemode:sec 仅可调用 ${secMethods.join("、")}。` : "本次没有 SEC 查询工具。",
    modules.web ? "可使用 codemode:web 搜索和阅读外部权威资料。" : "本次未启用联网工具，请使用已挂载的资料。",
  ].join("\n");
}

export function buildResearchHostModules(opts: ResearchHostContext): ResearchHostModules {
  const tools = skillTools(opts.skill);
  const webHost = createWebTools(opts, tools.web);
  const secHost = createSecTools(opts, tools.sec);
  return {
    ...(webHost ? { web: webHost } : {}),
    ...(tools.business.length ? {
      business: permittedMethods(tools.business, businessTools({
        ticker: opts.ticker,
        save: opts.onEvidence ?? (async () => { throw new Error("未配置证据存储"); }),
        documents: () => evidenceDocuments(opts.webState, opts.referenceInputs ?? [], opts.localDocs),
      })),
    } : {}),
    ...(secHost ? { sec: secHost } : {}),
    research: permittedMethods(tools.research, {
      getPlan: async () => opts.getPlan(),
      updatePlan: async ([rawArgs]: readonly unknown[]) => {
        const business = opts.skill.skillId === "business";
        const change = business ? businessPlanUpdateSchema.safeParse(rawArgs) : undefined;
        if (change && !change.success) {
          return { ok: false, message: "计划或业务分类无效，原计划未改变。", issue: change.error.issues[0]?.message };
        }
        const parsed = change?.data ?? planUpdateSchema.parse(rawArgs);
        const revised = change?.data.businessLines;
        const current = opts.getPlan();
        const nextPlan: ResearchPlan = {
          ...current,
          ...(revised ? { businessLines: revised } : {}),
          summary: parsed.summary ?? current.summary,
          items: parsed.items?.map((item) => {
            const previous = business ? current.items.find(p => p.id === item.id) : undefined;
            return {
              ...item,
              findings: item.findings ?? previous?.findings ?? [],
              openQuestions: item.openQuestions ?? previous?.openQuestions ?? [],
              sources: item.sources ?? previous?.sources ?? [],
              addedInRound: item.addedInRound ?? previous?.addedInRound ?? 0,
            };
          }) ?? current.items,
        };
        if (opts.workspaceWrite) {
          await opts.workspaceWrite("/workspace/plan.json", JSON.stringify(nextPlan, null, 2));
        }
        await opts.onUpdatePlan(nextPlan, `已更新研究计划（共 ${nextPlan.items.length} 项）`);
        return { ok: true, plan: nextPlan, ...(revised ? { method: businessGuide(revised) } : {}) };
      },
      startFollowupRound: async ([rawArgs]: readonly unknown[]) => {
        const parsed = followupSchema.parse(rawArgs);
        const currentRound = opts.getFollowupRound();
        if (currentRound >= opts.skill.maxFollowupRounds) {
          return {
            ok: false,
            remainingRounds: 0,
            message: `已达到最大补充研究轮数上限（${opts.skill.maxFollowupRounds} 轮），请停止补查并整理现有证据直接撰写中文 Markdown 报告（对未解问题明确说明局限）。`,
          };
        }
        const nextRound = currentRound + 1;
        await opts.onStartFollowup(nextRound, parsed.reason, parsed.newQuestions);
        return {
          ok: true,
          round: nextRound,
          remainingRounds: Math.max(0, opts.skill.maxFollowupRounds - nextRound),
          message: `已开启第 ${nextRound}/${opts.skill.maxFollowupRounds} 轮补充研究，新增 ${parsed.newQuestions.length} 条研究问题。`,
        };
      },
      recordSource: async ([rawArgs]: readonly unknown[]) => {
        const parsed = sourceSchema.parse(rawArgs);
        const rec: ResearchSourceRead = {
          title: parsed.title,
          sourceType: parsed.sourceType,
          ...(parsed.url ? { url: parsed.url } : {}),
          readAt: new Date().toISOString(),
        };
        await opts.onRecordSource(rec);
        return { ok: true };
      },
      reportProgress: async ([rawArgs]: readonly unknown[]) => {
        const parsed = z.object({ summary: z.string().min(1).max(500) }).parse(rawArgs);
        await opts.onReportProgress(parsed.summary);
        return { ok: true };
      },
    }),
  };
}

export { emptyWorkspaceWebState, writeWorkspaceFile };
