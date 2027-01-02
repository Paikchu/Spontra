import type { Workspace } from "@cloudflare/computer";
import { createPiTools } from "@cloudflare/computer/tools/pi-ai";
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { WORKSPACE_IN } from "../../../ai/computer/contract.ts";
import { UTILS_MODULE_SOURCE } from "../../../ai/computer/utils-source.ts";

export const UTILS_CODEMODE_BACKEND_ID = "codemode-utils";
export const READ_ONLY_UTILS_CODEMODE_BACKEND_ID = "codemode-utils-readonly";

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

const UTILS_CODEMODE_DESCRIPTION =
  "在隔离的 V8 工作区执行 JavaScript ESM 计算模块（支持 node:fs/promises 与 codemode:utils 做 CSV 解析、财务精度计算和草稿组装，无网络权限，/workspace/in 只读）。";
const READ_ONLY_UTILS_CODEMODE_DESCRIPTION =
  "在只读 V8 工作区执行 JavaScript ESM 计算模块（仅支持 codemode:utils 与只读读取 /workspace，禁止写入任何文件，无网络权限）。";
const CODEMODE_EXAMPLE =
  'import { parseCsv, pctChange } from "codemode:utils"; export default async function () { return pctChange(120, 100); }';

export type ResearchPiToolsOptions = {
  isReadOnlyConversation?: (conversationId: number) => boolean;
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

function stripBackendArg(args: unknown): unknown {
  if (!args || typeof args !== "object" || Array.isArray(args)) return args;
  return Object.fromEntries(
    Object.entries(args as Record<string, unknown>).filter(([key]) => key !== "backend"),
  );
}

export function createResearchPiTools(
  workspace: Workspace,
  options?: ResearchPiToolsOptions,
): ToolRegistration[] {
  const toolWorkspace = withExistingDirSafeMkdir(workspace);
  const backends = toolWorkspace.runtime.backends();
  const hasUtils = backends.some((backend) => backend.id === UTILS_CODEMODE_BACKEND_ID);
  const hasReadOnlyUtils = backends.some((backend) => backend.id === READ_ONLY_UTILS_CODEMODE_BACKEND_ID);
  const { tools, execute } = createPiTools({
    workspace: toolWorkspace,
    read: { maxLines: 1000, maxBytes: 128 * 1024 },
    write: { maxBytes: 2 * 1024 * 1024 },
    edit: { maxBytes: 2 * 1024 * 1024 },
    exec: { backends: hasUtils ? { [UTILS_CODEMODE_BACKEND_ID]: { description: UTILS_CODEMODE_DESCRIPTION } } : {} },
  });
  const readOnlyPi = hasReadOnlyUtils
    ? createPiTools({
        workspace: toolWorkspace,
        exec: {
          backends: { [READ_ONLY_UTILS_CODEMODE_BACKEND_ID]: { description: READ_ONLY_UTILS_CODEMODE_DESCRIPTION } },
        },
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
    const parameters = runsCode
      ? {
          ...tool.parameters,
          properties: {
            ...tool.parameters.properties,
            command: { type: "string", description: CODEMODE_EXAMPLE },
          },
        }
      : tool.parameters;

    return defineTool({
      name: tool.name,
      description: runsCode ? UTILS_CODEMODE_DESCRIPTION : tool.description,
      parameters,
      ...(tool.constrainedSampling ? { constrainedSampling: tool.constrainedSampling } : {}),
      ...(outputLimits ? { outputLimits } : {}),
      replay: readOnly ? "safe" : "unsafe",
      executionMode: readOnly ? "parallel" : "sequential",
      execute: async (args, api, context) => {
        const readOnlyConv = options?.isReadOnlyConversation?.(api.conversationId) ?? false;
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
          callArgs = stripBackendArg(args);
        } else if (runsCode) {
          callArgs = stripBackendArg(args);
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
