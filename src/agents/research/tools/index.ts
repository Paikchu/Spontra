import { unsafeToRepeat, Workspace, type DurableObjectStorageLike, type PassthroughMount, type WorkspaceRuntimeLoader } from "@cloudflare/computer";
import { CodemodeBackend } from "@cloudflare/computer/backends/codemode";
import { createCloudflareObserver } from "@cloudflare/computer/observe/cloudflare";
import { WORKSPACE_IN, WORKSPACE_ROOT } from "../../../ai/computer/contract.ts";
import {
  createReadOnlyResearchModules,
  createResearchModules,
  createUtilsOnlyResearchModules,
  READ_ONLY_CODEMODE_BACKEND_ID,
  UTILS_ONLY_CODEMODE_BACKEND_ID,
  type ResearchModuleResolver,
} from "./registry.ts";

export {
  createResearchPiTools,
  READ_ONLY_CODEMODE_BACKEND_ID,
  UTILS_ONLY_CODEMODE_BACKEND_ID,
  type ResearchHostModules,
} from "./registry.ts";

export function createResearchWorkspace(options: {
  storage: DurableObjectStorageLike;
  loader?: WorkspaceRuntimeLoader;
  sessionId: string;
  dispatch: ResearchModuleResolver;
  inputMount?: PassthroughMount;
  tracing?: Parameters<typeof createCloudflareObserver>[0]["tracing"];
}): Workspace {
  const { storage, loader, sessionId, dispatch, inputMount, tracing } = options;
  const observer = createCloudflareObserver({ tracing });
  const mounts = inputMount ? { [WORKSPACE_IN]: inputMount } : undefined;
  if (!loader) return new Workspace({ storage, sessionId, observer, mounts, backends: [] });

  const codemode = new CodemodeBackend({
    id: "codemode",
    loader,
    root: WORKSPACE_ROOT,
    access: "read-write",
    globalOutbound: null,
    compatibilityDate: "2026-12-08",
    defaultTimeoutMs: 60_000,
    maxTimeoutMs: 180_000,
    onInterrupt: "replay",
    modules: createResearchModules(dispatch, unsafeToRepeat),
  });
  const readOnlyCodemode = new CodemodeBackend({
    id: READ_ONLY_CODEMODE_BACKEND_ID,
    loader,
    root: WORKSPACE_ROOT,
    access: "read",
    globalOutbound: null,
    compatibilityDate: "2026-12-08",
    defaultTimeoutMs: 60_000,
    maxTimeoutMs: 180_000,
    onInterrupt: "replay",
    modules: createReadOnlyResearchModules(dispatch),
  });
  const utilsOnlyCodemode = new CodemodeBackend({
    id: UTILS_ONLY_CODEMODE_BACKEND_ID,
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
  return new Workspace({ storage, sessionId, observer, mounts, backends: [codemode, readOnlyCodemode, utilsOnlyCodemode] });
}
