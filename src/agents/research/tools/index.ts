import { unsafeToRepeat, Workspace, type DurableObjectStorageLike, type WorkspaceRuntimeLoader } from "@cloudflare/computer";
import { CodemodeBackend } from "@cloudflare/computer/backends/codemode";
import { createCloudflareObserver } from "@cloudflare/computer/observe/cloudflare";
import { WORKSPACE_ROOT } from "../../../ai/computer/contract.ts";
import {
  createReadOnlyResearchModules,
  createResearchModules,
  READ_ONLY_CODEMODE_BACKEND_ID,
  type ResearchModuleResolver,
} from "./registry.ts";

export { createResearchPiTools, READ_ONLY_CODEMODE_BACKEND_ID, type ResearchHostModules } from "./registry.ts";

export function createResearchWorkspace(options: {
  storage: DurableObjectStorageLike;
  loader?: WorkspaceRuntimeLoader;
  sessionId: string;
  dispatch: ResearchModuleResolver;
  tracing?: Parameters<typeof createCloudflareObserver>[0]["tracing"];
}): Workspace {
  const { storage, loader, sessionId, dispatch, tracing } = options;
  const observer = createCloudflareObserver({ tracing });
  if (!loader) return new Workspace({ storage, sessionId, observer, backends: [] });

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
  return new Workspace({ storage, sessionId, observer, backends: [codemode, readOnlyCodemode] });
}
