import {
  Workspace,
  type DurableObjectStorageLike,
  type PassthroughMount,
  type WorkspaceRuntimeLoader,
} from "@cloudflare/computer";
import { CodemodeBackend } from "@cloudflare/computer/backends/codemode";
import { createCloudflareObserver } from "@cloudflare/computer/observe/cloudflare";
import { WORKSPACE_IN, WORKSPACE_ROOT } from "../../../ai/computer/contract.ts";
import {
  createUtilsOnlyResearchModules,
  READ_ONLY_UTILS_CODEMODE_BACKEND_ID,
  UTILS_CODEMODE_BACKEND_ID,
} from "./registry.ts";

export {
  createResearchPiTools,
  createUtilsOnlyResearchModules,
  READ_ONLY_UTILS_CODEMODE_BACKEND_ID,
  UTILS_CODEMODE_BACKEND_ID,
} from "./registry.ts";

export function createResearchWorkspace(options: {
  storage: DurableObjectStorageLike;
  loader?: WorkspaceRuntimeLoader;
  sessionId: string;
  inputMount?: PassthroughMount;
  tracing?: Parameters<typeof createCloudflareObserver>[0]["tracing"];
}): Workspace {
  const { storage, loader, sessionId, inputMount, tracing } = options;
  const observer = createCloudflareObserver({ tracing });
  const mounts = inputMount ? { [WORKSPACE_IN]: inputMount } : undefined;
  if (!loader) return new Workspace({ storage, sessionId, observer, mounts, backends: [] });

  const utilsBackend = new CodemodeBackend({
    id: UTILS_CODEMODE_BACKEND_ID,
    loader,
    root: WORKSPACE_ROOT,
    access: "read-write",
    globalOutbound: null,
    compatibilityDate: "2026-12-08",
    defaultTimeoutMs: 60_000,
    maxTimeoutMs: 180_000,
    onInterrupt: "replay",
    modules: createUtilsOnlyResearchModules(),
  });
  const readOnlyUtilsBackend = new CodemodeBackend({
    id: READ_ONLY_UTILS_CODEMODE_BACKEND_ID,
    loader,
    root: WORKSPACE_ROOT,
    access: "read",
    globalOutbound: null,
    compatibilityDate: "2026-12-08",
    defaultTimeoutMs: 60_000,
    maxTimeoutMs: 180_000,
    onInterrupt: "replay",
    modules: createUtilsOnlyResearchModules(),
  });
  return new Workspace({
    storage,
    sessionId,
    observer,
    mounts,
    backends: [utilsBackend, readOnlyUtilsBackend],
  });
}
