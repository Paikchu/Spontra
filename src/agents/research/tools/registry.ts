import type { Workspace, WorkspaceModuleFunctions } from "@cloudflare/computer";
import { createPiTools } from "@cloudflare/computer/tools/pi-ai";
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { UTILS_MODULE_SOURCE } from "../../../ai/computer/utils-source.ts";

export type ResearchHostModules = {
  web?: WorkspaceModuleFunctions;
  research?: WorkspaceModuleFunctions;
  sec?: WorkspaceModuleFunctions;
};

export type ResearchModuleResolver = () => ResearchHostModules | Promise<ResearchHostModules>;

export function createResearchModules(dispatch: ResearchModuleResolver) {
  const callHost =
    (namespace: keyof ResearchHostModules, method: string): WorkspaceModuleFunctions[string] =>
    async (args, ctx) => {
      const modules = await dispatch();
      const handler = modules[namespace]?.[method];
      if (!handler) {
        throw new Error(`工具模块 codemode:${namespace}.${method} 在当前研究 Skill 中未授权或不可用`);
      }
      return handler(args, ctx);
    };

  return {
    "codemode:utils": {
      source: UTILS_MODULE_SOURCE,
      description:
        "CSV 与财务精度计算工具：parseCsvRows(text), parseCsv(text), round(n, d=2), safeDiv(a, b, d?), pctChange(cur, prior, d=2), bpsDiff(curPct, priorPct, d=1), cagr(start, end, periods, d=2), reverseMultiple(input)。",
    },
    "codemode:web": {
      search: callHost("web", "search"),
      read: callHost("web", "read"),
    },
    "codemode:research": {
      getPlan: callHost("research", "getPlan"),
      updatePlan: callHost("research", "updatePlan"),
      startFollowupRound: callHost("research", "startFollowupRound"),
      recordSource: callHost("research", "recordSource"),
      reportProgress: callHost("research", "reportProgress"),
    },
    "codemode:sec": {
      readFiling: callHost("sec", "readFiling"),
      readOriginal: callHost("sec", "readOriginal"),
      readTranscript: callHost("sec", "readTranscript"),
      readPriorFiling: callHost("sec", "readPriorFiling"),
    },
  };
}

const READ_ONLY_TOOLS = new Set(["read", "ls", "find", "grep"]);

const CODEMODE_DESCRIPTION = "在隔离的 V8 工作区执行 JavaScript 模块。只支持 ESM 源码，不能执行终端命令。可读写 /workspace，并导入本次研究授权的 codemode 模块。";
const CODEMODE_EXAMPLE = 'import { getPlan } from "codemode:research"; export default async function () { return await getPlan(); }';

export function createResearchPiTools(workspace: Workspace): ToolRegistration[] {
  const hasCodemode = workspace.runtime.backends().some(backend => backend.id === "codemode");
  const { tools, execute } = createPiTools({
    workspace,
    read: { maxLines: 1000, maxBytes: 128 * 1024 },
    write: { maxBytes: 2 * 1024 * 1024 },
    edit: { maxBytes: 2 * 1024 * 1024 },
    exec: { backends: hasCodemode ? { codemode: { description: CODEMODE_DESCRIPTION } } : {} },
  });

  return tools.map((tool) => {
    const readOnly = READ_ONLY_TOOLS.has(tool.name);
    const runsCode = tool.name === "exec";
    const parameters = runsCode ? {
      ...tool.parameters,
      properties: {
        ...tool.parameters.properties,
        command: { type: "string", description: CODEMODE_EXAMPLE },
      },
    } : tool.parameters;
    return defineTool({
      name: tool.name,
      description: runsCode ? CODEMODE_DESCRIPTION : tool.description,
      parameters,
      ...(tool.constrainedSampling ? { constrainedSampling: tool.constrainedSampling } : {}),
      replay: readOnly ? "safe" : "unsafe",
      executionMode: readOnly ? "parallel" : "sequential",
      execute: async (args, api, context) => {
        const result = await execute(
          { id: api.callId, name: tool.name, arguments: args },
          { abortSignal: context.abortSignal },
        );
        return {
          output: result.content.map((part) =>
            part.type === "text"
              ? { type: "text" as const, text: part.text }
              : { type: "image" as const, data: part.data, mimeType: part.mimeType },
          ),
          isError: result.isError,
        };
      },
    });
  });
}
