import { z } from "zod";
import { callWorkerSecModel, type AnalysisEnv } from "../../operations.ts";
import type {
  ResearchPlan,
  ResearchPlanItem,
  ResearchReferenceInput,
  ResearchSkillConfig,
  ResearchSkillId,
} from "./contract.ts";

const planItemInputSchema = z.object({
  id: z.string().trim().min(1).max(64).optional(),
  goal: z.string().trim().min(2).max(240),
  status: z.enum(["pending", "in_progress", "done", "skipped"]).optional(),
  findings: z.array(z.string().trim().min(1).max(500)).max(20).optional().default([]),
  openQuestions: z.array(z.string().trim().min(1).max(300)).max(20).optional().default([]),
  sources: z.array(z.string().trim().min(1).max(500)).max(20).optional().default([]),
  addedInRound: z.number().int().min(0).max(10).optional(),
});

const generatedPlanSchema = z.object({
  summary: z.string().trim().min(4).max(500),
  items: z.array(planItemInputSchema).min(3).max(10),
});

export const planPatchSchema = z.object({
  summary: z.string().trim().min(2).max(500).optional(),
  items: z.array(planItemInputSchema).min(1).max(15),
});

const plannerSystem = (skill: ResearchSkillId) => `你是 Spontra 的资深金融研究总监，负责在深度研究开始前制定清晰、可执行、聚焦核心矛盾的中文研究计划。
要求：
1. 仅输出一个合法 JSON 对象：{ "summary": "总体研究策略（1-2 句）", "items": [{ "id": "q1", "goal": "具体研究问题" }] }。
2. 生成 4 至 8 条具体的中文研究问题，${skill === "expectations"
  ? "第一项从每股价格推到适合公司的估值口径，随后选一个可反推的经营变量和独立参照，安排假设变化、经营可行性、相反解释与披露分界点的研究问题。不要先拟公司概况，也不要在计划中预设结论"
  : "覆盖核心数据验证、经营/竞争驱动、风险与不确定性"}，避免空泛套话。
3. 每条 goal 控制在 40 字以内，便于研究员逐项执行并在管理后台展示进度。`;

export async function generateInitialPlan(
  env: AnalysisEnv,
  skill: ResearchSkillConfig,
  input: {
    ticker: string;
    accessionNumber?: string | null;
    objective: string;
    contextSummary: string;
    referenceInputs: ResearchReferenceInput[];
    runId: string;
  },
): Promise<ResearchPlan> {
  const payload = {
    skill: skill.displayName,
    ticker: input.ticker,
    ...(input.accessionNumber ? { accessionNumber: input.accessionNumber } : {}),
    objective: input.objective,
    availableMaterials: input.contextSummary.slice(0, 6000),
    references: input.referenceInputs.slice(0, 12).map((r) => ({
      kind: r.kind,
      label: r.label,
      content: r.content.slice(0, 1500),
    })),
  };

  try {
    const raw = await callWorkerSecModel(
      env,
      fetch,
      `research-plan-${skill.skillId}`,
      `${plannerSystem(skill.skillId)}\n\n研究方法概要：\n${skill.instructionsMd.slice(0, 2000)}`,
      payload,
      skill.modelId,
      90_000,
      {
        providerId: skill.providerId ?? undefined,
        reasoning: skill.reasoningEffort as "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max",
        maxTokens: 2048,
        ticker: input.ticker,
        runId: input.runId,
        kind: `research-${skill.skillId}-plan`,
      },
    );
    const parsed = generatedPlanSchema.parse(raw);
    return {
      summary: parsed.summary,
      items: parsed.items.map((item, idx) => ({
        id: item.id || `q${idx + 1}`,
        goal: item.goal,
        status: "pending",
        findings: [],
        openQuestions: [],
        sources: [],
        addedInRound: 0,
      })),
    };
  } catch {
    return buildFallbackPlan(skill.skillId, input.ticker, input.objective);
  }
}

export function buildFallbackPlan(
  skillId: ResearchSkillId,
  ticker: string,
  objective: string,
): ResearchPlan {
  if (skillId === "expectations") {
    const goals = [
      "从最近收盘价出发，当前价格对应多少股权价值或企业价值？",
      "选择适合本公司的经营变量和独立于现价的参照",
      "在不同假设下，现价要求哪个期间兑现多少经营成果？",
      "与公开基准差多少，什么假设会让结论翻转？",
      "哪些业务进展能满足门槛，还有哪些其他解释？",
      "哪项新披露及什么具体结果会带来预期差？",
    ];
    return {
      summary: `从 ${ticker} 股价反推未来经营门槛。研究重点为${objective.slice(0, 100)}`,
      items: goals.map((goal, i) => ({
        id: `q${i + 1}`, goal, status: "pending", findings: [], openQuestions: [], sources: [], addedInRound: 0,
      })),
    };
  }
  if (skillId === "earnings") {
    return {
      summary: `围绕 ${ticker} 本期财报开展核心业绩拆解、盈利质量核查与指引评估。`,
      items: [
        { id: "q1", goal: "梳理本期核心财务指标并与历史同期/上期对比", status: "pending", findings: [], openQuestions: [], sources: [], addedInRound: 0 },
        { id: "q2", goal: "拆解收入增长来源、分部表现与领先指标变化", status: "pending", findings: [], openQuestions: [], sources: [], addedInRound: 0 },
        { id: "q3", goal: "评估毛利率、营业利润率与自由现金流质量", status: "pending", findings: [], openQuestions: [], sources: [], addedInRound: 0 },
        { id: "q4", goal: "提炼管理层指引、电话会关键问答与口径变化", status: "pending", findings: [], openQuestions: [], sources: [], addedInRound: 0 },
        { id: "q5", goal: "识别主要经营风险、未解疑问并撰写中文结论", status: "pending", findings: [], openQuestions: [], sources: [], addedInRound: 0 },
      ],
    };
  }
  return {
    summary: `围绕目标「${objective.slice(0, 60)}」系统研究 ${ticker} 的商业模式与长期壁垒。`,
    items: [
      { id: "q1", goal: "梳理核心业务线、收费模式与收入利润结构", status: "pending", findings: [], openQuestions: [], sources: [], addedInRound: 0 },
      { id: "q2", goal: "结合多期财务数据验证盈利能力与现金流特征", status: "pending", findings: [], openQuestions: [], sources: [], addedInRound: 0 },
      { id: "q3", goal: "评估核心护城河、客户黏性与竞争对手格局", status: "pending", findings: [], openQuestions: [], sources: [], addedInRound: 0 },
      { id: "q4", goal: "调查技术变革、政策监管等重大外部变量影响", status: "pending", findings: [], openQuestions: [], sources: [], addedInRound: 0 },
      { id: "q5", goal: "整理核心结论、潜在风险与后续跟踪指标", status: "pending", findings: [], openQuestions: [], sources: [], addedInRound: 0 },
    ],
  };
}

export function validatePlanPatch(
  existing: ResearchPlan,
  rawPatch: unknown,
): { ok: true; plan: ResearchPlan } | { ok: false; error: string } {
  const parsed = planPatchSchema.safeParse(rawPatch);
  if (!parsed.success) {
    return { ok: false, error: "研究计划格式无效，至少需要保留 1 条研究问题。" };
  }
  const existingById = new Map(existing.items.map((item) => [item.id, item]));
  const seenIds = new Set<string>();
  const items: ResearchPlanItem[] = parsed.data.items.map((item, idx) => {
    let id = item.id && !seenIds.has(item.id) ? item.id : `q${idx + 1}`;
    while (seenIds.has(id)) id = `${id}_${idx + 1}`;
    seenIds.add(id);
    const prev = existingById.get(id);
    return {
      id,
      goal: item.goal,
      status: item.status ?? prev?.status ?? "pending",
      findings: item.findings?.length ? item.findings : (prev?.findings ?? []),
      openQuestions: item.openQuestions?.length ? item.openQuestions : (prev?.openQuestions ?? []),
      sources: item.sources?.length ? item.sources : (prev?.sources ?? []),
      addedInRound: item.addedInRound ?? prev?.addedInRound ?? 0,
    };
  });
  return {
    ok: true,
    plan: {
      summary: parsed.data.summary ?? existing.summary,
      items,
    },
  };
}
