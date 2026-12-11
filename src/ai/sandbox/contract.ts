/**
 * Shared contracts for Spontra's single-tool bash sandbox runtime, isolated web proxy,
 * workspace synchronization, and deterministic recomputation verification.
 */

export type SandboxExecOptions = {
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
};

export type SandboxExecResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  durationMs: number;
};

/** Minimal container/sandbox filesystem and command execution abstraction. */
export type SandboxExecutor = {
  exec(argv: string[], options?: SandboxExecOptions): Promise<SandboxExecResult>;
  writeFile(path: string, content: string | Uint8Array): Promise<void>;
  writeFiles?(files: ReadonlyArray<{ path: string; content: string | Uint8Array }>): Promise<void>;
  readFile(path: string): Promise<string>;
  readBytes?(path: string): Promise<Uint8Array>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  exists?(path: string): Promise<boolean>;
  getWebReads?(): Promise<Record<string, string>>;
  destroy(): Promise<void>;
};

export type SandboxWebPolicy = {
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

export type SandboxWebHit = {
  id: string;
  url: string;
  title: string;
  snippet: string;
  publishedAt: string | null;
};

export type SandboxWebFetchedPage = {
  id: string;
  url: string;
  title: string;
  publishedAt: string | null;
  text: string;
  sha256: string;
  r2Key?: string;
};

export type SandboxWebState = {
  used: { searches: number; webReads: number };
  hits: SandboxWebHit[];
  fetched: Record<string, SandboxWebFetchedPage>;
};

export type SandboxWorkspaceFile = {
  path: string;
  content: string;
  readOnly?: boolean;
};

export type SandboxWorkspaceSpec = {
  operationId: string;
  kind: string;
  contractMarkdown: string;
  files: SandboxWorkspaceFile[];
  checkScript?: string;
};

export type SandboxComputationInput = {
  ref: string;
  label?: string;
  shown?: string;
  statement?: string | null;
  period?: string | null;
  url?: string | null;
  valueBase?: number | null;
  unit?: string | null;
};

export type SandboxComputationRecord = {
  id: string;
  label: string;
  scriptPath?: string;
  codeSnippet: string;
  value: number;
  unit: string;
  inputs: SandboxComputationInput[];
};

export type SandboxComputationVerification = {
  ok: boolean;
  verified: Record<string, SandboxComputationRecord>;
  scriptSource: string;
  errors: string[];
};

export type SandboxMeterSnapshot = {
  turn: number;
  maxTurns: number;
  contextChars: number;
  contextWindowChars: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  elapsedMs: number;
  wallMs: number;
};

export type SandboxBashToolState = {
  operationId: string;
  sandboxId: string;
  turn?: number;
  workspaceReady?: boolean;
  webPolicy?: SandboxWebPolicy;
  webState?: SandboxWebState;
  changedOutFiles?: string[];
  lastLogs?: string[];
};
