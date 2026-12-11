import type { AnalysisEnv } from "../../operations.ts";
import type {
  SandboxExecOptions,
  SandboxExecResult,
  SandboxExecutor,
  SandboxWebPolicy,
  SandboxWebState,
} from "./contract.ts";
import { emptySandboxWebState, handleSandboxWebProxy } from "./web-proxy.ts";

const WEB_GATEWAY_HOST = "spontra.internal";
const DEFAULT_INACTIVITY_MS = 10 * 60_000;
const ARGV_CHUNK_BYTES = 40_000;

export type SandboxWebGatewayProps = {
  readonly sandboxName: string;
};

/** Optional shim file driver (not required on stock `python:3.12` images). */
export type SandboxFilesLike = {
  writeFile(path: string, content: string | ArrayBuffer | ArrayBufferView): Promise<void>;
  readFile(path: string): Promise<Response>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  stat(path: string): Promise<unknown>;
};

/**
 * Minimal structural type for Cloudflare's `Container` runtime object so `src/ai/sandbox/`
 * stays decoupled from `@cloudflare/workers-types` vs `workerd` global `AbortSignal`/`Request` overloads.
 */
export type SandboxContainerLike = {
  readonly running: boolean;
  start(options?: { entrypoint?: string[]; enableInternet?: boolean }): void;
  setInactivityTimeout(timeoutMs: number): Promise<void>;
  interceptOutboundHttp(hostname: string, service: unknown): Promise<void>;
  exec(
    cmd: string[],
    options?: {
      cwd?: string;
      env?: Record<string, string>;
      signal?: AbortSignal;
      stdin?: ReadableStream<Uint8Array> | "pipe";
      stdout?: "pipe" | "ignore";
      stderr?: "pipe" | "ignore" | "combined";
    },
  ): Promise<{
    readonly stdin?: WritableStream<Uint8Array> | null;
    output(): Promise<{ exitCode: number; stdout: ArrayBuffer | Uint8Array; stderr: ArrayBuffer | Uint8Array }>;
  }>;
  destroy(): Promise<void>;
};

export type SandboxRpcStub = {
  configureWebProxy(sandboxName: string, policy: SandboxWebPolicy): Promise<void>;
  execCommand(argv: string[], options?: SandboxExecOptions): Promise<SandboxExecResult>;
  writeSandboxFile(path: string, content: string | Uint8Array): Promise<void>;
  writeSandboxFiles?(files: ReadonlyArray<{ path: string; content: string | Uint8Array }>): Promise<void>;
  readSandboxFile(path: string): Promise<string>;
  readSandboxBytes(path: string): Promise<Uint8Array>;
  mkdirSandbox(path: string, options?: { recursive?: boolean }): Promise<void>;
  existsSandbox(path: string): Promise<boolean>;
  getWebReads?(): Promise<Record<string, string>>;
  destroySandbox(): Promise<void>;
  handleWebProxy(request: Request): Promise<Response>;
};

export type SandboxDoContext = {
  storage: { sql: SqlStorage };
  container?: SandboxContainerLike;
  exports: {
    SandboxWebGateway?: (opts: { props: SandboxWebGatewayProps }) => unknown;
  };
};

const decoder = new TextDecoder("utf-8");
const encoder = new TextEncoder();

function toBytes(content: string | Uint8Array): Uint8Array {
  return typeof content === "string" ? encoder.encode(content) : content;
}

function toBase64(bytes: Uint8Array): string {
  let out = "";
  const chunkSize = 0x2000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(out);
}

function decodeOutput(buf: ArrayBuffer | Uint8Array): string {
  return decoder.decode(buf instanceof Uint8Array ? buf : new Uint8Array(buf));
}

function toUint8Array(buf: ArrayBuffer | Uint8Array): Uint8Array {
  return buf instanceof Uint8Array ? buf : new Uint8Array(buf);
}

const PY_WRITE_BATCH_STDIN = `import base64, json, os, sys
items = json.loads(sys.stdin.read())
for it in items:
    p = it["path"]
    d = os.path.dirname(p)
    if d:
        os.makedirs(d, exist_ok=True)
    with open(p, "wb") as f:
        f.write(base64.b64decode(it["b64"]))
`;

const PY_WRITE_CHUNK_ARGV = `import base64, os, sys
p, mode, b64 = sys.argv[1], sys.argv[2], sys.argv[3]
d = os.path.dirname(p)
if d:
    os.makedirs(d, exist_ok=True)
with open(p, mode) as f:
    f.write(base64.b64decode(b64))
`;

/**
 * Pure controller logic for the `SpontraSandbox` Durable Object (exported and subclassed in `src/index.ts`).
 * Keeps `cloudflare:workers` and `@cloudflare/sandbox` runtime imports isolated to `src/index.ts`
 * so the rest of `src/ai/sandbox/` stays testable in Node.js without external shims.
 */
export class SpontraSandboxController {
  private tables = false;
  private webInterceptInstalled = false;
  private readonly ctx: SandboxDoContext;
  private readonly env: AnalysisEnv;
  private readonly createFiles?: (container: SandboxContainerLike) => SandboxFilesLike;

  constructor(
    ctx: SandboxDoContext,
    env: AnalysisEnv,
    createFiles?: (container: SandboxContainerLike) => SandboxFilesLike,
  ) {
    this.ctx = ctx;
    this.env = env;
    this.createFiles = createFiles;
  }

  private db(): SqlStorage {
    const sql = this.ctx.storage.sql;
    if (!this.tables) {
      sql.exec("CREATE TABLE IF NOT EXISTS sandbox_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
      this.tables = true;
    }
    return sql;
  }

  private getMeta<T>(key: string): T | null {
    const row = this.db().exec<{ v: string }>("SELECT v FROM sandbox_meta WHERE k = ?", key).toArray()[0];
    return row ? (JSON.parse(row.v) as T) : null;
  }

  private setMeta(key: string, value: unknown): void {
    this.db().exec("INSERT OR REPLACE INTO sandbox_meta (k, v) VALUES (?, ?)", key, JSON.stringify(value));
  }

  private async ensureContainer(sandboxName?: string): Promise<SandboxContainerLike> {
    const container = this.ctx.container;
    if (!container) throw new Error("SpontraSandbox: container binding is not configured");
    if (!container.running) {
      container.start({ entrypoint: ["sleep", "infinity"], enableInternet: false });
      await container.setInactivityTimeout(DEFAULT_INACTIVITY_MS).catch(() => undefined);
      this.webInterceptInstalled = false;
    }
    if (!this.webInterceptInstalled) {
      const name = sandboxName ?? this.getMeta<string>("sandbox_name");
      if (name && this.ctx.exports.SandboxWebGateway) {
        await container.interceptOutboundHttp(
          WEB_GATEWAY_HOST,
          this.ctx.exports.SandboxWebGateway({ props: { sandboxName: name } }),
        );
        this.webInterceptInstalled = true;
      }
    }
    return container;
  }

  async configureWebProxy(sandboxName: string, policy: SandboxWebPolicy): Promise<void> {
    this.setMeta("sandbox_name", sandboxName);
    this.setMeta("web_policy", policy);
    if (!this.getMeta<SandboxWebState>("web_state")) {
      this.setMeta("web_state", emptySandboxWebState());
    }
    if (this.ctx.container?.running) {
      await this.ensureContainer(sandboxName);
    }
  }

  async getWebReads(): Promise<Record<string, string>> {
    const state = this.getMeta<SandboxWebState>("web_state");
    if (!state?.fetched) return {};
    return Object.fromEntries(Object.values(state.fetched).map((p) => [p.id, p.text]));
  }

  async execCommand(argv: string[], options: SandboxExecOptions = {}): Promise<SandboxExecResult> {
    const container = await this.ensureContainer();
    const started = Date.now();
    const controller = options.timeoutMs ? new AbortController() : null;
    const timer = controller && options.timeoutMs
      ? setTimeout(() => controller.abort(), options.timeoutMs)
      : undefined;
    try {
      const proc = await container.exec(argv, {
        ...(options.cwd ? { cwd: options.cwd } : {}),
        ...(options.env ? { env: options.env } : {}),
        ...(controller ? { signal: controller.signal } : {}),
      });
      const out = await proc.output();
      return {
        exitCode: out.exitCode,
        stdout: decodeOutput(out.stdout),
        stderr: decodeOutput(out.stderr),
        timedOut: Boolean(controller?.signal.aborted),
        durationMs: Date.now() - started,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async writeSandboxFiles(files: ReadonlyArray<{ path: string; content: string | Uint8Array }>): Promise<void> {
    if (!files.length) return;
    const container = await this.ensureContainer();
    if (this.createFiles) {
      const driver = this.createFiles(container);
      for (const file of files) {
        await driver.writeFile(file.path, file.content);
      }
      return;
    }

    const payload = JSON.stringify(
      files.map((f) => ({ path: f.path, b64: toBase64(toBytes(f.content)) })),
    );
    const proc = await container.exec(["python3", "-c", PY_WRITE_BATCH_STDIN], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    if (proc.stdin) {
      const writer = proc.stdin.getWriter();
      await writer.write(encoder.encode(payload));
      await writer.close();
      const out = await proc.output();
      if (out.exitCode !== 0) {
        throw new Error(`writeSandboxFiles failed (exit ${out.exitCode}): ${decodeOutput(out.stderr).slice(0, 400)}`);
      }
      return;
    }

    // Fallback when container mock does not expose a WritableStream stdin.
    await proc.output().catch(() => undefined);
    for (const file of files) {
      const raw = toBytes(file.content);
      if (raw.byteLength === 0) {
        const res = await (await container.exec(["python3", "-c", PY_WRITE_CHUNK_ARGV, file.path, "wb", ""])).output();
        if (res.exitCode !== 0) {
          throw new Error(`writeSandboxFile(${file.path}) failed: ${decodeOutput(res.stderr).slice(0, 300)}`);
        }
        continue;
      }
      for (let offset = 0; offset < raw.byteLength; offset += ARGV_CHUNK_BYTES) {
        const slice = raw.subarray(offset, offset + ARGV_CHUNK_BYTES);
        const mode = offset === 0 ? "wb" : "ab";
        const res = await (
          await container.exec(["python3", "-c", PY_WRITE_CHUNK_ARGV, file.path, mode, toBase64(slice)])
        ).output();
        if (res.exitCode !== 0) {
          throw new Error(`writeSandboxFile(${file.path}) failed: ${decodeOutput(res.stderr).slice(0, 300)}`);
        }
      }
    }
  }

  async writeSandboxFile(path: string, content: string | Uint8Array): Promise<void> {
    await this.writeSandboxFiles([{ path, content }]);
  }

  async readSandboxBytes(path: string): Promise<Uint8Array> {
    const container = await this.ensureContainer();
    if (this.createFiles) {
      const resp = await this.createFiles(container).readFile(path);
      return new Uint8Array(await resp.arrayBuffer());
    }
    const proc = await container.exec([
      "python3",
      "-c",
      "import sys; sys.stdout.buffer.write(open(sys.argv[1],'rb').read())",
      path,
    ]);
    const out = await proc.output();
    if (out.exitCode !== 0) {
      throw new Error(`readSandboxBytes(${path}) failed (exit ${out.exitCode}): ${decodeOutput(out.stderr).slice(0, 300)}`);
    }
    return toUint8Array(out.stdout);
  }

  async readSandboxFile(path: string): Promise<string> {
    const bytes = await this.readSandboxBytes(path);
    return decoder.decode(bytes);
  }

  async mkdirSandbox(path: string, options?: { recursive?: boolean }): Promise<void> {
    const container = await this.ensureContainer();
    if (this.createFiles) {
      await this.createFiles(container).mkdir(path, options);
      return;
    }
    const argv = options?.recursive ? ["mkdir", "-p", path] : ["mkdir", path];
    const out = await (await container.exec(argv)).output();
    if (out.exitCode !== 0) {
      throw new Error(`mkdirSandbox(${path}) failed (exit ${out.exitCode}): ${decodeOutput(out.stderr).slice(0, 300)}`);
    }
  }

  async existsSandbox(path: string): Promise<boolean> {
    const container = await this.ensureContainer();
    if (this.createFiles) {
      try {
        await this.createFiles(container).stat(path);
        return true;
      } catch {
        return false;
      }
    }
    const out = await (await container.exec(["test", "-e", path])).output();
    return out.exitCode === 0;
  }

  async destroySandbox(): Promise<void> {
    if (this.ctx.container?.running) {
      await this.ctx.container.destroy().catch(() => undefined);
    }
    this.webInterceptInstalled = false;
  }

  async handleWebProxy(request: Request): Promise<Response> {
    const policy = this.getMeta<SandboxWebPolicy>("web_policy");
    if (!policy) {
      return Response.json({ error: "sandbox web proxy policy is not configured" }, { status: 403 });
    }
    const state = this.getMeta<SandboxWebState>("web_state") ?? emptySandboxWebState();
    const response = await handleSandboxWebProxy(request, this.env, policy, state);
    this.setMeta("web_state", state);
    return response;
  }
}

export function createDoSandboxExecutor(stub: SandboxRpcStub): SandboxExecutor {
  return {
    exec: (argv, options) => stub.execCommand(argv, options),
    writeFile: (path, content) => stub.writeSandboxFile(path, content),
    ...(stub.writeSandboxFiles ? { writeFiles: (files) => stub.writeSandboxFiles!(files) } : {}),
    readFile: (path) => stub.readSandboxFile(path),
    readBytes: (path) => stub.readSandboxBytes(path),
    mkdir: (path, options) => stub.mkdirSandbox(path, options),
    exists: (path) => stub.existsSandbox(path),
    ...(stub.getWebReads ? { getWebReads: () => stub.getWebReads!() } : {}),
    destroy: () => stub.destroySandbox(),
  };
}
