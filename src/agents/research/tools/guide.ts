import { businessToolGuide } from "../skills/business/evidence.ts";
import { skillTools } from "../skills/registry.ts";
import { researchWebLimits, SEC_SIGNATURES, type ToolSettings } from "./policy.ts";

/** Show the runnable APIs separately from the administrator's writing instructions. */
export function researchToolGuide(skill: ToolSettings, webConfigured: boolean): string {
  const tools = skillTools(webConfigured ? skill : { ...skill, webSearchEnabled: false });
  const limits = researchWebLimits(skill);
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
