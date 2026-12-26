import { z } from "zod";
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

/** Per-run input snapshot retained across Durable Object restarts. */
export type ResearchJournal = {
  get(key: string): string | null;
  putOnce(key: string, json: string): string;
};

export type PreparedSkillContext = {
  researchCutoff?: string;
  workspaceFiles: WorkspaceFile[];
  contextSummary: string;
  dataAsOf: string;
  readingPass?: ReadingPass;
  secHostModule?: ResearchHostModules["sec"];
  initialSources: ResearchSourceRead[];
};

export type ResearchSkillDefinition = {
  id: ResearchSkillId;
  displayName: string;
  subjectKey(params: { ticker: string; accessionNumber?: string | null }): string;
  prepareWorkspace(
    env: AnalysisEnv,
    input: {
      ticker: string;
      accessionNumber?: string | null;
      objective: string;
      referenceInputs: ResearchReferenceInput[];
      runId: string;
      journal?: ResearchJournal;
      restoring?: boolean;
    },
  ): Promise<PreparedSkillContext>;
};

export function renderObjectiveTemplate(
  template: string,
  vars: Record<string, string | null | undefined>,
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => {
    const val = vars[key];
    return typeof val === "string" && val.trim() ? val.trim() : "";
  });
}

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

const followupSchema = z.object({
  reason: z.string().min(2).max(400),
  newQuestions: z.array(z.string().min(2).max(240)).min(1).max(5),
});

const sourceSchema = z.object({
  title: z.string().min(1).max(200),
  sourceType: z.enum(["sec_filing", "financials", "transcript", "web", "operator"]),
  url: z.string().url().startsWith("https://").optional(),
});

type ResearchHostContext = {
  env: AnalysisEnv;
  skill: ResearchSkillConfig;
  ticker: string;
  runId: string;
  webState: WorkspaceWebState;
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

function createWebTools(ctx: ResearchHostContext): ResearchHostModules["web"] {
  const { env, skill, runId, ticker, webState } = ctx;
  if (!skill.webSearchEnabled || skill.maxSearches <= 0) return undefined;

  const policy = {
    operationId: runId,
    asOf: ctx.researchCutoff,
    ticker,
    maxSearches: skill.maxSearches,
    maxWebReads: Math.max(skill.maxSearches, 12),
  };

  return {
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
  };
}

function createSecTools({ secModule, ticker, onRecordSource }: ResearchHostContext): ResearchHostModules["sec"] {
  const readFiling = secModule?.readFiling;
  if (!readFiling) return secModule;

  return {
    ...secModule,
    async readFiling(args, context) {
      const result = await readFiling(args, context);
      if (!result || typeof result !== "object") return result;
      const filing = result as Record<string, unknown>;
      if (filing.found !== true || typeof filing.text !== "string" || !filing.text.trim()) return result;

      const url = typeof filing.documentUrl === "string" ? filing.documentUrl : "";
      await onRecordSource({
        title: `${ticker} ${filing.form || "SEC"} (${filing.accessionNumber || ""})`.trim(),
        sourceType: "sec_filing",
        ...(url.startsWith("https://") ? { url } : {}),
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
  const webHost = createWebTools(opts);
  const secHost = createSecTools(opts);
  return {
    ...(webHost ? { web: webHost } : {}),
    ...(secHost ? { sec: secHost } : {}),
    research: {
      getPlan: async () => opts.getPlan(),
      updatePlan: async ([rawArgs]: readonly unknown[]) => {
        const parsed = planUpdateSchema.parse(rawArgs);
        const current = opts.getPlan();
        const nextPlan: ResearchPlan = {
          summary: parsed.summary ?? current.summary,
          items: parsed.items.map((item) => ({
            id: item.id,
            goal: item.goal,
            status: item.status,
            findings: item.findings ?? [],
            openQuestions: item.openQuestions ?? [],
            sources: item.sources ?? [],
            addedInRound: item.addedInRound ?? 0,
          })),
        };
        if (opts.workspaceWrite) {
          await opts.workspaceWrite("/workspace/plan.json", JSON.stringify(nextPlan, null, 2));
        }
        await opts.onUpdatePlan(nextPlan, `已更新研究计划（共 ${nextPlan.items.length} 项）`);
        return { ok: true, plan: nextPlan };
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
    },
  };
}

export { emptyWorkspaceWebState, writeWorkspaceFile };
