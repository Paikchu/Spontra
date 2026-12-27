import type { ResearchSkillId } from "@/src/agents/research/contract";

export const skillLabels: Record<ResearchSkillId, { name: string; short: string }> = {
  business: { name: "公司业务分析", short: "业务" },
  earnings: { name: "财报分析", short: "财报" },
  valuation: { name: "公司估值", short: "估值" },
  expectations: { name: "市场预期", short: "市场预期" },
  news: { name: "新闻调研", short: "新闻" },
};

export function ResearchSkillOptions({ showId = false, reportsOnly = false }: { showId?: boolean; reportsOnly?: boolean }) {
  return Object.entries(skillLabels).filter(([id]) => !reportsOnly || id !== "news").map(([id, label]) => (
    <option key={id} value={id}>{label.name}{showId && `（${id}）`}</option>
  ));
}
