import { getSkillAdapter } from "../runtime/skill-adapters.ts";
import { businessToolGuide } from "../skills/business/evidence.ts";
import { skillTools } from "../skills/registry.ts";
import { researchWebLimits, SEC_SIGNATURES, type ToolSettings } from "./policy.ts";

/** Show the runnable APIs separately from the administrator's writing instructions. */
export function researchToolGuide(skill: ToolSettings, webConfigured: boolean): string {
  const adapter = getSkillAdapter(skill.skillId);
  const limits = researchWebLimits(skill);
  if (adapter.sdkNativeTools) {
    const webAllowed = webConfigured && limits.maxSearches > 0;
    return [
      "## 本次任务的工具清单（纯 SDK 原生工具）",
      "- 文件读取：`read`、`ls`、`find`、`grep`。所有输入资料（含本期申报 `/workspace/in/filing/`、历史财务 `/workspace/in/financials-history.csv`、电话会 `/workspace/in/transcript.md` 与往期申报 `/workspace/in/prior-filings/`）均为只读挂载。",
      "- 笔记与写作：`write`、`edit`、`delete`。过程笔记写 `/workspace/`，最终完整中文 Markdown 报告必须写入 `/workspace/out/report.md`。",
      "- 精确计算：`exec`（ESM JS 沙箱，仅需 `import { parseCsv, round, safeDiv, pctChange, bpsDiff, cagr } from \"codemode:utils\";` 做财务与表格计算）。",
      webAllowed
        ? `- 联网调研：直接调用原生 \`web_search\` 与 \`web_fetch\` 工具（最多搜索 ${limits.maxSearches} 次，阅读 ${limits.maxWebReads} 个网页；搜索摘要仅作线索，需用 \`web_fetch\` 核实正文，SEC 原文直接从 \`/workspace/in/\` 读取）。`
        : "- 联网调研：本次未启用联网。请仅使用 `/workspace/in/` 中已挂载的权威资料，并如实说明数据局限。",
    ].join("\n");
  }
  const tools = skillTools(webConfigured ? skill : { ...skill, webSearchEnabled: false });
  return [
    "## 本次任务的工具清单",
    tools.research.length && `codemode:research 支持 ${tools.research.join("、")}。`,
    tools.sec.length &&
      `从 codemode:sec 导入 ${tools.sec.map((name) => SEC_SIGNATURES[name]).join("、")}，尽量按关键词定位原文。`,
    tools.web.length
      ? `从 codemode:web 导入 ${tools.web.join("、")}。最多搜索 ${limits.maxSearches} 次，读取 ${limits.maxWebReads} 个网页。`
      : "本次无法联网。仅使用可核实的挂载资料，说明资料局限。",
    tools.web.includes("search") && '用 const { hits } = await search("关键词") 查找线索，摘要不作证。',
    tools.web.includes("read") && "用 const { id, url, text } = await read(网址或命中 ID) 读取材料，先核实正文与问题相关。",
    businessToolGuide(tools.business),
  ]
    .filter(Boolean)
    .join("\n");
}
