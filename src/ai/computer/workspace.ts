import {
  Workspace,
  type DurableObjectStorageLike,
  type WorkspaceModuleFunctions,
  type WorkspaceRuntimeLoader,
} from "@cloudflare/computer";
import { CodemodeBackend } from "@cloudflare/computer/backends/codemode";
import { createPiTools } from "@cloudflare/computer/tools/pi-ai";
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { WORKSPACE_ROOT } from "./contract.ts";
import { UTILS_MODULE_SOURCE } from "./utils-source.ts";

export type HostModuleDispatch = {
  web?: WorkspaceModuleFunctions;
  spontra?: WorkspaceModuleFunctions;
  valuation?: WorkspaceModuleFunctions;
};

const READ_ONLY_TOOLS = new Set(["read", "ls", "find", "grep"]);
const COMPATIBILITY_DATE = "2026-12-08";

/**
 * Builds the task's `@cloudflare/computer` Workspace over Durable Object SQLite,
 * with a writable `"codemode"` backend for the model and a hidden read-only `"reexec"`
 * backend for isolated verification of `/workspace/out/calc.mjs`.
 */
export function createTaskWorkspace(options: {
  storage: DurableObjectStorageLike;
  loader?: WorkspaceRuntimeLoader;
  sessionId: string;
  dispatch: (operationId?: string) => HostModuleDispatch | Promise<HostModuleDispatch>;
}): Workspace {
  const { storage, loader, sessionId, dispatch } = options;
  const callHost =
    (namespace: keyof HostModuleDispatch, method: string): WorkspaceModuleFunctions[string] =>
    async (args, ctx) => {
      const opId = ctx.execution.metadata?.operationId;
      const hostModules = await dispatch(typeof opId === "string" ? opId : undefined);
      const mod = hostModules[namespace];
      const fn = mod?.[method];
      if (!fn) {
        throw new Error(`Host module codemode:${String(namespace)}.${method} is not available for this task`);
      }
      return fn(args, ctx);
    };

  const utilsModule = {
    source: UTILS_MODULE_SOURCE,
    description:
      "RFC-4180 CSV parser & precision financial helpers: parseCsvRows(text), parseCsv(text), round(n, decimals=2), safeDiv(a, b, decimals?), pctChange(cur, prior, decimals=2), bpsDiff(curPct, priorPct, decimals=1), cagr(start, end, periods, decimals=2).",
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
            "codemode:utils": utilsModule,
            "codemode:web": {
              search: callHost("web", "search"),
              read: callHost("web", "read"),
            },
            "codemode:spontra": {
              facts: callHost("spontra", "facts"),
              metrics: callHost("spontra", "metrics"),
              challenge: callHost("spontra", "challenge"),
              review: callHost("spontra", "review"),
              original: callHost("spontra", "original"),
              attachment: callHost("spontra", "attachment"),
              verify: callHost("spontra", "verify"),
              previewStage: callHost("spontra", "previewStage"),
              preview: callHost("spontra", "preview"),
            },
            "codemode:valuation": {
              readFilingPassage: callHost("valuation", "readFilingPassage"),
              readTranscript: callHost("valuation", "readTranscript"),
              readBusinessGuide: callHost("valuation", "readBusinessGuide"),
              calculate: callHost("valuation", "calculate"),
            },
          },
        }),
        new CodemodeBackend({
          id: "reexec",
          loader,
          root: WORKSPACE_ROOT,
          access: "read",
          globalOutbound: null,
          compatibilityDate: COMPATIBILITY_DATE,
          defaultTimeoutMs: 30_000,
          maxTimeoutMs: 30_000,
          modules: {
            "codemode:utils": utilsModule,
          },
        }),
      ]
    : [];

  return new Workspace({
    storage,
    sessionId,
    backends,
  });
}

/**
 * Registers `@cloudflare/computer`'s Pi tools (`read`, `ls`, `find`, `grep`, `write`, `edit`, `delete`,
 * plus optional `exec` bound only to `"codemode"`) as `@earendil-works/pi-durable` `ToolRegistration`s.
 */
export function createComputerPiTools(
  workspace: Workspace,
  options?: {
    enableExec?: boolean;
    metadataForConversation?: (conversationId: string) => Record<string, string> | undefined;
  },
): ToolRegistration[] {
  const { tools, execute } = createPiTools({
    workspace,
    read: { maxLines: 1000, maxBytes: 128 * 1024 },
    write: { maxBytes: 2 * 1024 * 1024 },
    edit: { maxBytes: 2 * 1024 * 1024 },
    exec:
      options?.enableExec === false
        ? { backends: {} }
        : {
            backends: {
              codemode: {
                description:
                  "Execute an async default-exported ESM JavaScript module inside an isolated Dynamic Worker with node:fs/promises access to /workspace and task-scoped host modules (see /workspace/CONTRACT.md for the exact codemode:* modules available in this session).",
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
        const metadata = options?.metadataForConversation?.(String(api.conversationId));
        const result = await execute(
          {
            id: api.callId,
            name: tool.name,
            arguments: args,
          },
          { abortSignal: context.abortSignal, ...(metadata ? { metadata } : {}) },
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
