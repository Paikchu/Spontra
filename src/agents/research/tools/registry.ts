import type { Workspace, WorkspaceModuleFunctions } from "@cloudflare/computer";
import { createPiTools } from "@cloudflare/computer/tools/pi-ai";
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { WORKSPACE_IN } from "../../../ai/computer/contract.ts";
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

export const READ_ONLY_CODEMODE_BACKEND_ID = "codemode-readonly";
export const UTILS_ONLY_CODEMODE_BACKEND_ID = "codemode-utils";
const READ_ONLY_RESEARCH_TOOLS = ["getPlan"] as const;

function isMutatingHostMethod(namespace: keyof ResearchHostModules, method: string): boolean {
  return namespace === "business" || (namespace === "research" && method !== "getPlan");
}

function buildHostCaller(dispatch: ResearchModuleResolver) {
  return (namespace: keyof ResearchHostModules, method: string): WorkspaceModuleFunctions[string] =>
    async (args, ctx) => {
      if (ctx?.access === "read" && isMutatingHostMethod(namespace, method)) {
        throw new Error(`只读子研究会话禁止调用写操作 codemode:${namespace}.${method}`);
      }
      const modules = await dispatch();
      const handler = modules[namespace]?.[method];
      if (!handler) {
        throw new Error(`工具模块 codemode:${namespace}.${method} 在当前研究 Skill 中未授权或不可用`);
      }
      return handler(args, ctx);
    };
}

export function createResearchModules(
  dispatch: ResearchModuleResolver,
  markUnsafeToRepeat: <F extends WorkspaceModuleFunctions[string]>(fn: F) => F = (fn) => fn,
) {
  const callHost = buildHostCaller(dispatch);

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

export function createReadOnlyResearchModules(dispatch: ResearchModuleResolver) {
  const callHost = buildHostCaller(dispatch);
  const bind = (namespace: keyof ResearchHostModules, names: readonly string[]) =>
    Object.fromEntries(names.map(name => [name, callHost(namespace, name)]));

  return {
    "codemode:utils": {
      source: UTILS_MODULE_SOURCE,
      description:
        "CSV 与财务精度计算工具：parseCsvRows(text), parseCsv(text), round(n, d=2), safeDiv(a, b, d?), pctChange(cur, prior, d=2), bpsDiff(curPct, priorPct, d=1), cagr(start, end, periods, d=2), reverseMultiple(input)。",
    },
    "codemode:web": bind("web", WEB_TOOLS),
    "codemode:research": bind("research", READ_ONLY_RESEARCH_TOOLS),
    "codemode:sec": bind("sec", Object.keys(SEC_SIGNATURES)),
  };
}

export function createUtilsOnlyResearchModules() {
  return {
    "codemode:utils": {
      source: UTILS_MODULE_SOURCE,
      description:
        "CSV 与财务精度计算工具：parseCsvRows(text), parseCsv(text), round(n, d=2), safeDiv(a, b, d?), pctChange(cur, prior, d=2), bpsDiff(curPct, priorPct, d=1), cagr(start, end, periods, d=2), reverseMultiple(input)。",
    },
  };
}

function normalizePosixPath(raw: string): string {
  const parts: string[] = [];
  for (const part of raw.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return "/" + parts.join("/");
}

function targetsReadOnlyInput(args: unknown): boolean {
  if (!args || typeof args !== "object" || Array.isArray(args)) return false;
  const candidate = (args as Record<string, unknown>).path;
  if (typeof candidate !== "string" || !candidate.trim()) return false;
  const resolved = normalizePosixPath(candidate.startsWith("/") ? candidate : `/workspace/${candidate}`);
  return resolved === WORKSPACE_IN || resolved.startsWith(`${WORKSPACE_IN}/`);
}

const READ_ONLY_TOOLS = new Set(["read", "ls", "find", "grep"]);
const MUTATING_TOOLS = new Set(["write", "edit", "delete"]);

const CODEMODE_DESCRIPTION = "在隔离的 V8 工作区执行 JavaScript 模块。只支持 ESM 源码，不能执行终端命令。可读写 /workspace，并导入本次研究授权的 codemode 模块。";
const READ_ONLY_CODEMODE_DESCRIPTION = "在只读 V8 工作区执行 JavaScript 模块（只支持 ESM 源码）。禁止修改 /workspace，仅可导入只读 codemode 模块（utils、web、sec 以及 research.getPlan）。";
const UTILS_ONLY_CODEMODE_DESCRIPTION = "在隔离的 V8 工作区执行 JavaScript ESM 计算模块（仅支持 codemode:utils 做 CSV 解析与财务精度计算，无网络权限，/workspace/in 只读）。";
const CODEMODE_EXAMPLE = 'import { parseCsv, pctChange } from "codemode:utils"; export default async function () { return pctChange(120, 100); }';

export type ResearchPiToolsOptions = {
  isReadOnlyConversation?: (conversationId: number) => boolean;
  isUtilsOnlyConversation?: (conversationId: number) => boolean;
};

function withExistingDirSafeMkdir(workspace: Workspace): Workspace {
  const fsProxy = new Proxy(workspace.fs, {
    get(target, prop) {
      if (prop === "mkdir") {
        return async (dir: string, opts?: { recursive?: boolean }) => {
          if (opts?.recursive) {
            const st = await target.stat(dir).catch(() => null);
            if (st?.isDirectory) return;
          }
          return target.mkdir(dir, opts);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return new Proxy(workspace, {
    get(target, prop) {
      if (prop === "fs") return fsProxy;
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export function createResearchPiTools(
  workspace: Workspace,
  options?: ResearchPiToolsOptions,
): ToolRegistration[] {
  const toolWorkspace = withExistingDirSafeMkdir(workspace);
  const backends = toolWorkspace.runtime.backends();
  const hasCodemode = backends.some(backend => backend.id === "codemode");
  const hasReadOnlyCodemode = backends.some(backend => backend.id === READ_ONLY_CODEMODE_BACKEND_ID);
  const hasUtilsOnlyCodemode = backends.some(backend => backend.id === UTILS_ONLY_CODEMODE_BACKEND_ID);
  const { tools, execute } = createPiTools({
    workspace: toolWorkspace,
    read: { maxLines: 1000, maxBytes: 128 * 1024 },
    write: { maxBytes: 2 * 1024 * 1024 },
    edit: { maxBytes: 2 * 1024 * 1024 },
    exec: { backends: hasCodemode ? { codemode: { description: CODEMODE_DESCRIPTION } } : {} },
  });
  const readOnlyPi = hasReadOnlyCodemode
    ? createPiTools({
        workspace: toolWorkspace,
        exec: { backends: { [READ_ONLY_CODEMODE_BACKEND_ID]: { description: READ_ONLY_CODEMODE_DESCRIPTION } } },
      })
    : null;
  const utilsOnlyPi = hasUtilsOnlyCodemode
    ? createPiTools({
        workspace: toolWorkspace,
        exec: { backends: { [UTILS_ONLY_CODEMODE_BACKEND_ID]: { description: UTILS_ONLY_CODEMODE_DESCRIPTION } } },
      })
    : null;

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
        const readOnlyConv = options?.isReadOnlyConversation?.(api.conversationId) ?? false;
        const utilsOnlyConv = options?.isUtilsOnlyConversation?.(api.conversationId) ?? false;
        if (mutating && readOnlyConv) {
          return {
            output: [{ type: "text" as const, text: "只读子研究会话禁止修改工作区文件。" }],
            isError: true,
          };
        }
        if (mutating && targetsReadOnlyInput(args)) {
          return {
            output: [{ type: "text" as const, text: "输入目录 /workspace/in 为只读挂载，禁止修改或删除原始输入文件。" }],
            isError: true,
          };
        }
        let targetExecute = execute;
        let callArgs: unknown = args;
        if (runsCode && readOnlyConv) {
          if (!readOnlyPi) {
            return {
              output: [{ type: "text" as const, text: "只读子研究会话未配置只读沙箱后端，已拒绝执行。" }],
              isError: true,
            };
          }
          targetExecute = readOnlyPi.execute;
          if (args && typeof args === "object" && !Array.isArray(args)) {
            callArgs = Object.fromEntries(
              Object.entries(args as Record<string, unknown>).filter(([key]) => key !== "backend"),
            );
          }
        } else if (runsCode && utilsOnlyConv && utilsOnlyPi) {
          targetExecute = utilsOnlyPi.execute;
          if (args && typeof args === "object" && !Array.isArray(args)) {
            callArgs = Object.fromEntries(
              Object.entries(args as Record<string, unknown>).filter(([key]) => key !== "backend"),
            );
          }
        }
        const result = await targetExecute(
          { id: api.callId, name: tool.name, arguments: callArgs },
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
