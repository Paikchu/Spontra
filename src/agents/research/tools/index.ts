import {
  Workspace,
  type DurableObjectStorageLike,
  type WorkspaceModuleFunctions,
  type WorkspaceRuntimeLoader,
} from "@cloudflare/computer";
import { CodemodeBackend } from "@cloudflare/computer/backends/codemode";
import { createPiTools } from "@cloudflare/computer/tools/pi-ai";
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { WORKSPACE_ROOT } from "../../../ai/computer/contract.ts";
import { UTILS_MODULE_SOURCE } from "../../../ai/computer/utils-source.ts";

export type ResearchHostModules = {
  web?: WorkspaceModuleFunctions;
  research?: WorkspaceModuleFunctions;
  sec?: WorkspaceModuleFunctions;
};

const READ_ONLY_TOOLS = new Set(["read", "ls", "find", "grep"]);
const COMPATIBILITY_DATE = "2026-12-08";

/**
 * Clean isolated `@cloudflare/computer` Workspace for ResearchAgent.
 * `globalOutbound: null` guarantees dynamic code can never make arbitrary network calls;
 * all external access flows strictly through code-scoped `codemode:web`, `codemode:research`, and `codemode:sec`.
 */
export function createResearchWorkspace(options: {
  storage: DurableObjectStorageLike;
  loader?: WorkspaceRuntimeLoader;
  sessionId: string;
  dispatch: () => ResearchHostModules | Promise<ResearchHostModules>;
}): Workspace {
  const { storage, loader, sessionId, dispatch } = options;

  const callHost =
    (ns: keyof ResearchHostModules, method: string): WorkspaceModuleFunctions[string] =>
    async (args, ctx) => {
      const modules = await dispatch();
      const fn = modules[ns]?.[method];
      if (!fn) {
        throw new Error(`工具模块 codemode:${String(ns)}.${method} 在当前研究 Skill 中未授权或不可用`);
      }
      return fn(args, ctx);
    };

  const backends = loader
    ? [
        new CodemodeBackend({
          id: "codemode",
          loader,
          root: WORKSPACE_ROOT,
          access: "read-write",
          globalOutbound: null,
          compatibilityDate: COMPATIBILITY_DATE,
          defaultTimeoutMs: 60_000,
          maxTimeoutMs: 180_000,
          modules: {
            "codemode:utils": {
              source: UTILS_MODULE_SOURCE,
              description:
                "CSV 与财务精度计算工具：parseCsvRows(text), parseCsv(text), round(n, d=2), safeDiv(a, b, d?), pctChange(cur, prior, d=2), bpsDiff(curPct, priorPct, d=1), cagr(start, end, periods, d=2)。",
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
              readAttachment: callHost("sec", "readAttachment"),
              readTranscript: callHost("sec", "readTranscript"),
              readPriorFiling: callHost("sec", "readPriorFiling"),
            },
          },
        }),
      ]
    : [];

  return new Workspace({ storage, sessionId, backends });
}

export function createResearchPiTools(workspace: Workspace): ToolRegistration[] {
  const { tools, execute } = createPiTools({
    workspace,
    read: { maxLines: 1000, maxBytes: 128 * 1024 },
    write: { maxBytes: 2 * 1024 * 1024 },
    edit: { maxBytes: 2 * 1024 * 1024 },
    exec: {
      backends: {
        codemode: {
          description:
            "在隔离 V8 动态沙箱中执行 async default export ESM JS 模块，可读写 /workspace 并调用已授权的 codemode:utils、codemode:web、codemode:research、codemode:sec 模块。",
        },
      },
    },
  });

  return tools.map((tool) =>
    defineTool({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      ...(tool.constrainedSampling ? { constrainedSampling: tool.constrainedSampling } : {}),
      replay: READ_ONLY_TOOLS.has(tool.name) ? "safe" : "unsafe",
      executionMode: READ_ONLY_TOOLS.has(tool.name) ? "parallel" : "sequential",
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
    }),
  );
}
