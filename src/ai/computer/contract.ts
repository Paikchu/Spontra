/**
 * Contracts for Spontra's `@cloudflare/computer` Workspace, host modules,
 * controlled web access, and deterministic computation re-execution.
 */

export const WORKSPACE_ROOT = "/workspace";
export const WORKSPACE_IN = "/workspace/in";
export const WORKSPACE_OUT = "/workspace/out";
export const WORKSPACE_REVIEW = "/workspace/review";

export type WorkspaceFile = {
  path: string;
  content: string | Uint8Array;
  readOnly?: boolean;
};

export type WorkspaceComputationInput = {
  ref: string;
  label?: string;
  shown?: string;
  statement?: string | null;
  period?: string | null;
  url?: string | null;
  valueBase?: number | null;
  unit?: string | null;
};

export type WorkspaceComputationRecord = {
  id: string;
  label: string;
  scriptPath?: string;
  codeSnippet: string;
  value: number;
  unit: string;
  inputs: WorkspaceComputationInput[];
};

export type WorkspaceComputationVerification = {
  ok: boolean;
  verified: Record<string, WorkspaceComputationRecord>;
  scriptSource: string;
  errors: string[];
};

export type WorkspaceWebPolicy = {
  operationId: string;
  ticker?: string;
  mode: "company" | "market";
  /** ISO timestamp or YYYY-MM-DD cutoff; fetched pages published after this date are rejected. */
  asOf?: string;
  /** Optional allowlist of primary domains (required for market research). */
  allowedDomains?: readonly string[];
  maxSearches: number;
  maxWebReads: number;
};

export type WorkspaceWebHit = {
  id: string;
  url: string;
  title: string;
  snippet: string;
  publishedAt: string | null;
};

export type WorkspaceWebFetchedPage = {
  id: string;
  url: string;
  title: string;
  publishedAt: string | null;
  text: string;
  sha256: string;
  r2Key?: string;
};

export type WorkspaceWebState = {
  used: { searches: number; webReads: number };
  hits: WorkspaceWebHit[];
  fetched: Record<string, WorkspaceWebFetchedPage>;
};

export type ComputerFsLike = {
  readFile(path: string, encoding: "utf8"): Promise<string>;
  readFile(path: string): Promise<ReadableStream<Uint8Array>>;
  writeFile(path: string, content: string | Uint8Array): Promise<void>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
  stat(path: string): Promise<unknown>;
  exists?(path: string): Promise<boolean>;
  find(directory: string, pattern?: string): Promise<Array<{ path: string; type: "file" | "dir" }>>;
};

export type ComputerRuntimeExecResultLike = {
  status: "completed" | "failed" | "cancelled";
  exitCode: number | null;
  stdout: string | Uint8Array;
  stderr: string | Uint8Array;
  value?: unknown;
};

export type ComputerRuntimeLike = {
  exec(
    source: string,
    options: {
      encoding: "utf8";
      backend?: string;
      input?: unknown;
      timeoutMs?: number;
    },
  ): Promise<{
    result(): Promise<ComputerRuntimeExecResultLike>;
  }>;
};

/** Structural subset of `@cloudflare/computer` `Workspace` for deterministic testing. */
export type ComputerWorkspaceLike = {
  readonly fs: ComputerFsLike;
  readonly runtime: ComputerRuntimeLike;
};
