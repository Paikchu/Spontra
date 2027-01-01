export const WORKSPACE_ROOT = "/workspace";
export const WORKSPACE_IN = "/workspace/in";
export const WORKSPACE_OUT = "/workspace/out";

export type WorkspaceFile = {
  path: string;
  content: string | Uint8Array;
  readOnly?: boolean;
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
  backends(): Array<{ id: string }>;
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

export type ComputerWorkspaceLike = {
  readonly fs: ComputerFsLike;
  readonly runtime: ComputerRuntimeLike;
};
