import { researchWebLimits, type ToolSettings } from "../skills/types.ts";

/** Show the runnable SDK tools separately from the administrator's writing instructions. */
export function researchToolGuide(skill: ToolSettings, webConfigured: boolean): string {
  const limits = researchWebLimits(skill);
  const webAllowed = webConfigured && limits.maxSearches > 0;

  if (skill.skillId === "news") {
    return [
      "## 本次任务的工具清单",
      "- 只读查档：`read`、`grep`、`ls`、`find`。历史 SEC 申报按需挂载在 `/workspace/in/prior-filings/`（路径见 `secIndex`），优先用 `grep` 按关键词检索。",
      webAllowed
        ? `- 联网核查：直接调用 \`web_search\` 与 \`web_fetch\`（最多搜索 ${limits.maxSearches} 次，读取 ${limits.maxWebReads} 个网页；搜索摘要仅作导航，需用 \`web_fetch\` 核实正文，SEC 原文从 \`/workspace/in/prior-filings/\` 读取）。`
        : "- 联网核查：本次未启用联网。仅使用已有线索与挂载资料作答。",
    ].join("\n");
  }

  const inputSummary =
    skill.skillId === "earnings"
      ? "本期申报 `/workspace/in/filing/`、历史财务 `/workspace/in/financials-history.csv`、电话会 `/workspace/in/transcript.md` 与往期申报 `/workspace/in/prior-filings/`"
      : skill.skillId === "valuation"
        ? "`/workspace/in/basis.json`、`format.md`、`template.json`、`business.json`、`financials.csv`、`capital.md`、`earnings.md`、`filings-index.json` 与 `/workspace/in/prior-filings/`"
        : skill.skillId === "expectations"
          ? "`/workspace/in/market.json`、`research-context.md`、`financials.csv`、`capital.md`、`filings-index.json` 与 `/workspace/in/prior-filings/`"
          : "`/workspace/in/company.json`、`references.md`、`financials.csv`、`transcripts/`、`filings-index.json` 与 `/workspace/in/prior-filings/`";

  const outputLine =
    skill.skillId === "valuation"
      ? "- 写入草稿：`write`、`edit`、`delete`。仅提交 `/workspace/out/valuation.json`（资料不足时写 `/workspace/out/missing.txt`），不写 Markdown 正文。"
      : "- 笔记与写作：`write`、`edit`、`delete`。过程笔记写 `/workspace/`，最终完整中文 Markdown 报告必须写入 `/workspace/out/report.md`。";

  return [
    "## 本次任务的工具清单（纯 SDK 原生工具）",
    `- 文件读取：\`read\`、\`ls\`、\`find\`、\`grep\`。所有输入资料（${inputSummary}）均为只读挂载。`,
    outputLine,
    "- 精确计算：`exec`（ESM JS 沙箱，支持 `node:fs/promises` 与 `import { parseCsvRows, parseCsv, round, safeDiv, pctChange, bpsDiff, cagr, reverseMultiple } from \"codemode:utils\";`，无网络权限）。",
    webAllowed
      ? `- 联网调研：直接调用原生 \`web_search\` 与 \`web_fetch\` 工具（最多搜索 ${limits.maxSearches} 次，阅读 ${limits.maxWebReads} 个网页；搜索摘要仅作线索，需用 \`web_fetch\` 核实正文，SEC 原文直接从 \`/workspace/in/\` 读取）。`
      : "- 联网调研：本次未启用联网。请仅使用 `/workspace/in/` 中已挂载的权威资料，并如实说明数据局限。",
  ].join("\n");
}
