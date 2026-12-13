import {
  WORKSPACE_ROOT,
  type ComputerFsLike,
  type ComputerRuntimeExecResultLike,
  type ComputerWorkspaceLike,
  type WorkspaceFile,
} from "./contract.ts";

function parentDir(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx <= 0 ? "/" : path.slice(0, idx);
}

export async function resetWorkspacePaths(
  fs: ComputerFsLike,
  dirs: readonly string[],
): Promise<void> {
  await fs.mkdir(WORKSPACE_ROOT, { recursive: true });
  for (const dir of dirs) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    await fs.mkdir(dir, { recursive: true });
  }
}

export async function mountWorkspaceFiles(
  fs: ComputerFsLike,
  files: readonly WorkspaceFile[],
): Promise<void> {
  for (const file of files) {
    await fs.mkdir(parentDir(file.path), { recursive: true });
    await fs.writeFile(file.path, file.content);
  }
}

export async function readWorkspaceTextOptional(fs: ComputerFsLike, path: string): Promise<string | null> {
  try {
    return await fs.readFile(path, "utf8");
  } catch {
    return null;
  }
}

export async function writeWorkspaceFile(
  fs: ComputerFsLike,
  path: string,
  content: string | Uint8Array,
): Promise<void> {
  await fs.mkdir(parentDir(path), { recursive: true });
  await fs.writeFile(path, content);
}

export async function pathExists(fs: ComputerFsLike, path: string): Promise<boolean> {
  if (fs.exists) return fs.exists(path);
  try {
    await fs.stat(path);
    return true;
  } catch {
    return false;
  }
}

export async function listWorkspaceJsonFiles(fs: ComputerFsLike, dir: string): Promise<string[]> {
  if (!(await pathExists(fs, dir))) return [];
  const found = await fs.find(dir, "*.json");
  return found
    .filter((entry) => entry.type === "file")
    .map((entry) => (entry.path.startsWith("/") ? entry.path : `${dir}/${entry.path}`))
    .sort();
}

/** Lightweight in-memory `ComputerWorkspaceLike` implementation for Node unit tests. */
export function createInMemoryWorkspace(options?: {
  runModule?: (
    source: string,
    execOpts: { backend?: string; input?: unknown },
    fs: ComputerFsLike,
  ) => Promise<ComputerRuntimeExecResultLike>;
}): ComputerWorkspaceLike {
  const files = new Map<string, string | Uint8Array>();
  const dirs = new Set<string>(["/", WORKSPACE_ROOT]);

  const norm = (raw: string): string => {
    const cleaned = raw.replace(/\/+/g, "/");
    return cleaned.length > 1 && cleaned.endsWith("/") ? cleaned.slice(0, -1) : cleaned;
  };

  const ensureParents = (filePath: string) => {
    const parts = norm(filePath).split("/").filter(Boolean);
    let cur = "";
    for (let i = 0; i < parts.length - 1; i += 1) {
      cur += `/${parts[i]}`;
      dirs.add(cur);
    }
  };

  function readFile(path: string, encoding: "utf8"): Promise<string>;
  function readFile(path: string): Promise<ReadableStream<Uint8Array>>;
  async function readFile(path: string, encoding?: "utf8"): Promise<string | ReadableStream<Uint8Array>> {
    const val = files.get(norm(path));
    if (val === undefined) throw new Error(`ENOENT: ${path}`);
    if (encoding === "utf8") {
      return typeof val === "string" ? val : new TextDecoder().decode(val);
    }
    const bytes = typeof val === "string" ? new TextEncoder().encode(val) : val;
    return new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(bytes);
        ctrl.close();
      },
    });
  }

  const fs: ComputerFsLike = {
    readFile,
    async writeFile(path: string, content: string | Uint8Array) {
      const p = norm(path);
      ensureParents(p);
      files.set(p, typeof content === "string" ? content : new Uint8Array(content));
    },
    async mkdir(path: string) {
      const parts = norm(path).split("/").filter(Boolean);
      let cur = "";
      for (const part of parts) {
        cur += `/${part}`;
        dirs.add(cur);
      }
    },
    async rm(path: string, opts?: { recursive?: boolean }) {
      const p = norm(path);
      files.delete(p);
      if (opts?.recursive) {
        const prefix = p === "/" ? "/" : `${p}/`;
        for (const key of [...files.keys()]) {
          if (key.startsWith(prefix)) files.delete(key);
        }
        for (const d of [...dirs]) {
          if (d === p || d.startsWith(prefix)) dirs.delete(d);
        }
      }
    },
    async stat(path: string) {
      const p = norm(path);
      if (files.has(p)) {
        const val = files.get(p)!;
        const size = typeof val === "string" ? new TextEncoder().encode(val).byteLength : val.byteLength;
        return { name: p.split("/").pop() || "", inode: 1, mode: 0o644, mtime: 0, size, isFile: true, isDirectory: false, isSymbolicLink: false };
      }
      if (dirs.has(p)) {
        return { name: p.split("/").pop() || "/", inode: 1, mode: 0o755, mtime: 0, size: 0, isFile: false, isDirectory: true, isSymbolicLink: false };
      }
      throw new Error(`ENOENT: ${path}`);
    },
    async exists(path: string) {
      const p = norm(path);
      return files.has(p) || dirs.has(p);
    },
    async find(directory: string, pattern?: string) {
      const dir = norm(directory);
      const prefix = dir === "/" ? "/" : `${dir}/`;
      const regex = pattern
        ? new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`)
        : null;
      const out: Array<{ path: string; type: "file" | "dir" }> = [];
      for (const path of [...files.keys()].sort()) {
        if (!path.startsWith(prefix)) continue;
        const name = path.slice(prefix.length);
        if (!regex || regex.test(name)) {
          out.push({ path, type: "file" });
        }
      }
      return out;
    },
  };

  const runtime: ComputerWorkspaceLike["runtime"] = {
    async exec(source, execOpts) {
      return {
        async result() {
          if (options?.runModule) {
            return options.runModule(source, execOpts, fs);
          }
          const normalized = source.replace(/export\s+default\s+/, "return ");
          const fn = new Function("input", "fs", `${normalized}`) as (
            input: unknown,
            fs: ComputerFsLike,
          ) => unknown;
          const exported = await fn(execOpts.input, fs);
          const value = typeof exported === "function" ? await exported(execOpts.input) : exported;
          return {
            status: "completed",
            exitCode: 0,
            stdout: "",
            stderr: "",
            value,
          };
        },
      };
    },
  };

  return { fs, runtime };
}
