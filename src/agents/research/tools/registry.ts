import type { Workspace, WorkspaceModuleFunctions } from "@cloudflare/computer";
import { createPiTools } from "@cloudflare/computer/tools/pi-ai";
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { UTILS_MODULE_SOURCE } from "../../../ai/computer/utils-source.ts";
import { BUSINESS_TOOLS } from "../skills/business/evidence.ts";
import { PLAN_TOOLS, SEC_SIGNATURES, WEB_TOOLS } from "./policy.ts";

export type ResearchHostModules = {
  business?: WorkspaceModuleFunctions;
  web?: WorkspaceModuleFunctions;
  research?: WorkspaceModuleFunctions;
  sec?: WorkspaceModuleFunctions;
};

export type ResearchModuleResolver = () => ResearchHostModules | Promise<ResearchHostModules>;

export function createResearchModules(
  dispatch: ResearchModuleResolver,
  markUnsafeToRepeat: <F extends WorkspaceModuleFunctions[string]>(fn: F) => F = (fn) => fn,
) {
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

  // A workspace can be created before its Skill is known. Resolve permissions on every call.
  const bind = (namespace: keyof ResearchHostModules, names: readonly string[]) =>
    Object.fromEntries(names.map(name => [
      name,
      namespace === "research" && name === "startFollowupRound"
        ? markUnsafeToRepeat(callHost(namespace, name))
        : callHost(namespace, name),
    ]));

  return {
    "codemode:utils": {
      source: UTILS_MODULE_SOURCE,
      description:
        "CSV 与财务精度计算工具：parseCsvRows(text), parseCsv(text), round(n, d=2), safeDiv(a, b, d?), pctChange(cur, prior, d=2), bpsDiff(curPct, priorPct, d=1), cagr(start, end, periods, d=2), reverseMultiple(input)。",
    },
    "codemode:web": bind("web", WEB_TOOLS),
    "codemode:research": bind("research", PLAN_TOOLS),
    "codemode:sec": bind("sec", Object.keys(SEC_SIGNATURES)),
    "codemode:business": bind("business", BUSINESS_TOOLS),
  };
}

const READ_ONLY_TOOLS = new Set(["read", "ls", "find", "grep"]);
const MUTATING_TOOLS = new Set(["write", "edit", "delete"]);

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
    const mutating = MUTATING_TOOLS.has(tool.name);
    const outputLimits = readOnly
      ? { maxBytes: 48 * 1024, maxLines: 600, retain: "head" as const }
      : runsCode
        ? { maxBytes: 48 * 1024, maxLines: 500, retain: "tail" as const }
        : mutating
          ? { maxBytes: 16 * 1024, maxLines: 200, retain: "tail" as const }
          : undefined;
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
      ...(outputLimits ? { outputLimits } : {}),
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
