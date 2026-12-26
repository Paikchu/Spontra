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
import type { ResearchHostModules } from "./index.ts";

export type PreparedSkillContext = {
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

/** Builds runtime host modules with strict code-enforced web search & follow-up round budgets. */
export function buildResearchHostModules(opts: {
  env: AnalysisEnv;
  skill: ResearchSkillConfig;
  ticker: string;
  runId: string;
  webState: WorkspaceWebState;
  secModule?: ResearchHostModules["sec"];
  getPlan: () => ResearchPlan;
  getFollowupRound: () => number;
  onUpdatePlan: (plan: ResearchPlan, summary: string) => Promise<void>;
  onStartFollowup: (round: number, reason: string, questions: string[]) => Promise<void>;
  onRecordSource: (source: ResearchSourceRead) => Promise<void>;
  onReportProgress: (summary: string) => Promise<void>;
  onWebSearchUsed: (used: number) => Promise<void>;
  workspaceWrite?: (path: string, content: string) => Promise<void>;
}): ResearchHostModules {
  const webPolicy = {
    operationId: opts.runId,
    mode: "company" as const,
    ticker: opts.ticker,
    maxSearches: opts.skill.maxSearches,
    maxWebReads: Math.max(opts.skill.maxSearches, 12),
  };

  const webHost: ResearchHostModules["web"] | undefined =
    opts.skill.webSearchEnabled && opts.skill.maxSearches > 0
      ? {
          search: async ([rawQuery]: readonly unknown[]) => {
            if (typeof rawQuery !== "string") throw new Error("codemode:web.search(query) 需要字符串参数");
            const res = await executeWebSearch(opts.env, webPolicy, opts.webState, rawQuery);
            await opts.onWebSearchUsed(opts.webState.used.searches);
            return res;
          },
          read: async ([rawTarget]: readonly unknown[]) => {
            if (typeof rawTarget !== "string") throw new Error("codemode:web.read(hitOrUrl) 需要字符串参数");
            const res = await executeWebRead(opts.env, webPolicy, opts.webState, rawTarget);
            await opts.onRecordSource({
              title: String((res as { title?: string }).title || (res as { url?: string }).url || rawTarget).slice(0, 200),
              sourceType: "web",
              url: typeof (res as { url?: string }).url === "string" ? (res as { url: string }).url : undefined,
              readAt: new Date().toISOString(),
            });
            await opts.onWebSearchUsed(opts.webState.used.searches);
            return res;
          },
        }
      : undefined;

  const secHost: ResearchHostModules["sec"] | undefined = opts.secModule
    ? {
        ...opts.secModule,
        ...(opts.secModule.readFiling
          ? {
              readFiling: async (
                args: Parameters<NonNullable<ResearchHostModules["sec"]>["readFiling"]>[0],
                ctx: Parameters<NonNullable<ResearchHostModules["sec"]>["readFiling"]>[1],
              ) => {
                const res = await opts.secModule!.readFiling!(args, ctx);
                const rec = res && typeof res === "object" ? (res as Record<string, unknown>) : null;
                if (rec?.found === true && typeof rec.text === "string" && rec.text.trim().length > 0) {
                  const docUrl = typeof rec.documentUrl === "string" && rec.documentUrl.startsWith("https://")
                    ? rec.documentUrl
                    : undefined;
                  await opts.onRecordSource({
                    title: `${opts.ticker} ${String(rec.form || "SEC")} (${String(rec.accessionNumber || "")})`.trim(),
                    sourceType: "sec_filing",
                    ...(docUrl ? { url: docUrl } : {}),
                    readAt: new Date().toISOString(),
                  });
                }
                return res;
              },
            }
          : {}),
      }
    : undefined;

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
