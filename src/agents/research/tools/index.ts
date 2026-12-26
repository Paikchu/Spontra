import { Workspace, type DurableObjectStorageLike, type WorkspaceRuntimeLoader } from "@cloudflare/computer";
import { CodemodeBackend } from "@cloudflare/computer/backends/codemode";
import { WORKSPACE_ROOT } from "../../../ai/computer/contract.ts";
import { createResearchModules, type ResearchModuleResolver } from "./registry.ts";

export { createResearchPiTools, type ResearchHostModules } from "./registry.ts";

export function createResearchWorkspace(options: {
  storage: DurableObjectStorageLike;
  loader?: WorkspaceRuntimeLoader;
  sessionId: string;
  dispatch: ResearchModuleResolver;
}): Workspace {
  const { storage, loader, sessionId, dispatch } = options;
  if (!loader) return new Workspace({ storage, sessionId, backends: [] });

  const codemode = new CodemodeBackend({
    id: "codemode",
    loader,
    root: WORKSPACE_ROOT,
    access: "read-write",
    globalOutbound: null,
    compatibilityDate: "2026-12-08",
    defaultTimeoutMs: 60_000,
    maxTimeoutMs: 180_000,
    modules: createResearchModules(dispatch),
  });
  return new Workspace({ storage, sessionId, backends: [codemode] });
}
