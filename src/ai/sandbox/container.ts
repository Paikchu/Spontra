import type { Files } from "@cloudflare/sandbox";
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

export type SandboxWebGatewayProps = {
  readonly sandboxName: string;
};

/**
 * Minimal structural type for Cloudflare's `Container` runtime object so `src/ai/sandbox/`
 * stays decoupled from `@cloudflare/workers-types` vs `workerd` global `AbortSignal`/`Request` overloads.
 */
export type SandboxContainerLike = {
  readonly running: boolean;
  start(options?: { enableInternet?: boolean }): void;
  setInactivityTimeout(timeoutMs: number): Promise<void>;
  interceptOutboundHttp(hostname: string, service: unknown): Promise<void>;
  exec(
    cmd: string[],
    options?: { cwd?: string; env?: Record<string, string>; signal?: AbortSignal },
  ): Promise<{ output(): Promise<{ exitCode: number; stdout: Uint8Array; stderr: Uint8Array }> }>;
  destroy(): Promise<void>;
};

export type SandboxRpcStub = {
  configureWebProxy(sandboxName: string, policy: SandboxWebPolicy): Promise<void>;
  execCommand(argv: string[], options?: SandboxExecOptions): Promise<SandboxExecResult>;
  writeSandboxFile(path: string, content: string | Uint8Array): Promise<void>;
  readSandboxFile(path: string): Promise<string>;
  readSandboxBytes(path: string): Promise<Uint8Array>;
  mkdirSandbox(path: string, options?: { recursive?: boolean }): Promise<void>;
  existsSandbox(path: string): Promise<boolean>;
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

/**
 * Pure controller logic for the `SpontraSandbox` Durable Object (exported and subclassed in `src/index.ts`).
 * Keeps `cloudflare:workers` and `@cloudflare/sandbox` runtime imports isolated to `src/index.ts`
 * so the rest of `src/ai/sandbox/` stays testable in Node.js.
 */
export class SpontraSandboxController {
  private tables = false;
  private webInterceptInstalled = false;

  constructor(
    private readonly ctx: SandboxDoContext,
    private readonly env: AnalysisEnv,
    private readonly createFiles: (container: SandboxContainerLike) => Files,
  ) {}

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
      container.start({ enableInternet: false });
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
        stdout: decoder.decode(out.stdout),
        stderr: decoder.decode(out.stderr),
        timedOut: Boolean(controller?.signal.aborted),
        durationMs: Date.now() - started,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async writeSandboxFile(path: string, content: string | Uint8Array): Promise<void> {
    const container = await this.ensureContainer();
    const files = this.createFiles(container);
    await files.writeFile(path, content);
  }

  async readSandboxFile(path: string): Promise<string> {
    const container = await this.ensureContainer();
    const files = this.createFiles(container);
    const resp = await files.readFile(path);
    return resp.text();
  }

  async readSandboxBytes(path: string): Promise<Uint8Array> {
    const container = await this.ensureContainer();
    const files = this.createFiles(container);
    const resp = await files.readFile(path);
    return new Uint8Array(await resp.arrayBuffer());
  }

  async mkdirSandbox(path: string, options?: { recursive?: boolean }): Promise<void> {
    const container = await this.ensureContainer();
    const files = this.createFiles(container);
    await files.mkdir(path, options);
  }

  async existsSandbox(path: string): Promise<boolean> {
    const container = await this.ensureContainer();
    const files = this.createFiles(container);
    try {
      await files.stat(path);
      return true;
    } catch {
      return false;
    }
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
    readFile: (path) => stub.readSandboxFile(path),
    readBytes: (path) => stub.readSandboxBytes(path),
    mkdir: (path, options) => stub.mkdirSandbox(path, options),
    exists: (path) => stub.existsSandbox(path),
    destroy: () => stub.destroySandbox(),
  };
}
