import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { SEC_DOMAIN } from "../../foundation/sec-archive/sec-sources.ts";
import { EXCLUDED_HOSTS } from "../web-search/read-page.ts";
import {
  buildProcessGroupCommand,
  createBashTool,
  formatSandboxMeter,
  spillOversizedOutput,
} from "./bash-tool.ts";
import type { SandboxBashToolState, SandboxExecutor, SandboxWebPolicy } from "./contract.ts";
import { verifySandboxComputations } from "./reexec.ts";
import { SpontraSandboxController, type SandboxContainerLike } from "./container.ts";
import { emptySandboxWebState, handleSandboxWebProxy, isSecHost } from "./web-proxy.ts";

const execFileAsync = promisify(execFile);

class MemorySandboxExecutor implements SandboxExecutor {
  readonly files = new Map<string, string | Uint8Array>();
  readonly dirs = new Set<string>();
  readonly commands: string[][] = [];
  execHandler?: (argv: string[], files: Map<string, string | Uint8Array>) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

  async exec(argv: string[]) {
    this.commands.push(argv);
    if (this.execHandler) {
      const res = await this.execHandler(argv, this.files);
      return { ...res, durationMs: 5 };
    }
    return { exitCode: 0, stdout: "", stderr: "", durationMs: 5 };
  }

  async writeFile(filePath: string, content: string | Uint8Array) {
    this.files.set(filePath, content);
  }

  async readFile(filePath: string): Promise<string> {
    const val = this.files.get(filePath);
    if (val === undefined) throw new Error(`ENOENT: ${filePath}`);
    return typeof val === "string" ? val : new TextDecoder().decode(val);
  }

  async mkdir(dirPath: string) {
    this.dirs.add(dirPath);
  }

  async exists(targetPath: string) {
    return this.files.has(targetPath) || this.dirs.has(targetPath);
  }

  async destroy() {}
}

test("web-proxy enforces SEC block, excluded hosts, allowedDomains, asOf cutoff, and quotas", async () => {
  const secUrl = `https://www.${SEC_DOMAIN}/Archives/edgar/data/9999999/000999999926000001/filing.htm`;
  assert.equal(isSecHost(secUrl), true);
  assert.equal(isSecHost("https://example.com/report"), false);

  const policy: SandboxWebPolicy = {
    operationId: "op-web-test",
    mode: "market",
    asOf: "2026-06-30",
    allowedDomains: ["reuters.com", "federalreserve.gov"],
    maxSearches: 1,
    maxWebReads: 1,
  };
  const state = emptySandboxWebState();
  const excludedHost = EXCLUDED_HOSTS[0]!;
  const env = { SEC_FILINGS: undefined } as unknown as Parameters<typeof handleSandboxWebProxy>[1];

  const deps = {
    searchProvider: async () => [
      { url: secUrl, title: "SEC", snippet: "Filing body", publishedAt: "2026-05-01" },
      { url: `https://${excludedHost}/article`, title: "Excluded", snippet: "Nope", publishedAt: "2026-05-01" },
      { url: "https://example.org/other", title: "Outside allowlist", snippet: "Nope", publishedAt: "2026-05-01" },
      { url: "https://www.reuters.com/future", title: "Future article", snippet: "Post cutoff", publishedAt: "2026-07-05" },
      { url: "https://www.reuters.com/rates", title: "Rates outlook", snippet: "Policy held steady.", publishedAt: "2026-06-15" },
    ],
    fetchPage: async (url: string) => ({
      title: `Fetched ${url}`,
      text: "Industrial demand expanded 4.2% in Q2.",
    }),
  };

  // 1. Search filters out SEC, excluded hosts, non-allowlisted domains, and post-cutoff dates
  const searchRes = await handleSandboxWebProxy(
    new Request("https://spontra.internal/web/search?q=rates"),
    env,
    policy,
    state,
    deps,
  );
  assert.equal(searchRes.status, 200);
  const searchJson = (await searchRes.json()) as { hits: Array<{ id: string; url: string }>; remainingSearches: number };
  assert.equal(searchJson.hits.length, 1);
  assert.equal(searchJson.hits[0]?.url, "https://www.reuters.com/rates");
  assert.equal(searchJson.remainingSearches, 0);

  // 2. Second search exceeds maxSearches quota
  const search2 = await handleSandboxWebProxy(
    new Request("https://spontra.internal/web/search?q=more"),
    env,
    policy,
    state,
    deps,
  );
  assert.equal(search2.status, 429);

  // 3. Direct SEC read and excluded/outside-allowlist read are rejected with 403
  const secRead = await handleSandboxWebProxy(
    new Request(`https://spontra.internal/web/read?url=${encodeURIComponent(secUrl)}`),
    env,
    policy,
    state,
    deps,
  );
  assert.equal(secRead.status, 403);

  const outsideRead = await handleSandboxWebProxy(
    new Request("https://spontra.internal/web/read?url=https%3A%2F%2Fexample.com%2Fx"),
    env,
    policy,
    state,
    deps,
  );
  assert.equal(outsideRead.status, 403);

  // 4. Allowed read succeeds and cached hit reuse does not consume additional quota
  const read1 = await handleSandboxWebProxy(
    new Request(`https://spontra.internal/web/read?hit=${searchJson.hits[0]!.id}`),
    env,
    policy,
    state,
    deps,
  );
  assert.equal(read1.status, 200);
  assert.equal(state.used.webReads, 1);

  const readCached = await handleSandboxWebProxy(
    new Request(`https://spontra.internal/web/read?hit=${searchJson.hits[0]!.id}`),
    env,
    policy,
    state,
    deps,
  );
  assert.equal(readCached.status, 200);
  const cachedPayload = (await readCached.json()) as { reused?: boolean };
  assert.equal(cachedPayload.reused, true);
  assert.equal(state.used.webReads, 1);
});

test("bash-tool formats single-line meter, spills oversized outputs, and syncs /workspace/out to R2", async () => {
  const meter = formatSandboxMeter({
    turn: 3,
    maxTurns: 20,
    contextChars: 42_500,
    contextWindowChars: 512_000,
    inputTokens: 12_000,
    cachedTokens: 8_000,
    outputTokens: 1_500,
    elapsedMs: 14_200,
    wallMs: 600_000,
  });
  assert.equal(
    meter,
    "[meter] turn=3/20 | ctx=42.5k/512k (8.3%) | cache=40% | tokens=20.0k_in/1.5k_out | elapsed=14s/600s",
  );

  const exec = new MemorySandboxExecutor();
  const large = "A".repeat(3_500) + "\nMIDDLE_LINE\n" + "Z".repeat(3_500);
  const spill = await spillOversizedOutput(exec, large, 4, "stdout", 6_000);
  assert.equal(spill.spilled, true);
  assert.equal(spill.logPath, "/workspace/.logs/turn_4.stdout.log");
  assert.equal(exec.files.get("/workspace/.logs/turn_4.stdout.log"), large);
  assert.match(spill.content, /spilled to \/workspace\/\.logs\/turn_4\.stdout\.log/);

  const cmd = buildProcessGroupCommand("echo hi", 45);
  assert.equal(cmd[0], "/bin/bash");
  assert.match(cmd[2]!, /timeout -k 5 45/);

  const putCalls: Array<{ key: string; bytes: number }> = [];
  exec.execHandler = async (argv) => {
    const joined = argv.join(" ");
    if (joined.includes("find ")) return { exitCode: 0, stdout: "/workspace/out/calc.py\n", stderr: "" };
    if (joined.includes("tar -czf")) return { exitCode: 0, stdout: Buffer.from("gzip-stub").toString("base64"), stderr: "" };
    return { exitCode: 0, stdout: large, stderr: "" };
  };

  type State = SandboxBashToolState & { ok: boolean };
  const state: State = { ok: true, operationId: "op-bash-1", sandboxId: "sb-1", turn: 4 };
  const tool = createBashTool<State>({
    env: {
      SEC_FILINGS: {
        put: async (key: string, body: ArrayBuffer | Uint8Array | string) => {
          const bytes = typeof body === "string" ? body.length : body instanceof Uint8Array ? body.byteLength : body.byteLength;
          putCalls.push({ key, bytes });
          return null;
        },
        get: async () => null,
      } as never,
    },
    getExecutor: () => exec,
    workspaceSpec: () => ({
      operationId: "op-bash-1",
      kind: "filing-report",
      contractMarkdown: "# Contract\nRead /workspace/in/.",
      files: [{ path: "/workspace/in/filing/facts.jsonl", content: "{}\n", readOnly: true }],
    }),
    stdoutSpillChars: 6_000,
  });

  const result = (await tool.execute({ command: "python3 -c 'print(1)'", timeoutSec: 30 }, { state } as never)) as {
    exitCode: number;
    stdout: string;
    outFiles: string[];
    spilledLogs: string[];
  };
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.outFiles, ["/workspace/out/calc.py"]);
  assert.deepEqual(result.spilledLogs, ["/workspace/.logs/turn_4.stdout.log"]);
  assert.equal(putCalls[0]?.key, "sandbox-workspaces/op-bash-1/out.tar.gz");
});

test("verifySandboxComputations re-executes calc.py cleanly and rejects tampered or invalid-ref outputs", async (t) => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "spontra-reexec-"));
  t.after(async () => {
    await execFileAsync("/bin/bash", ["-lc", `chmod -R u+w "${tmpRoot}"`]).catch(() => undefined);
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  const inDir = path.join(tmpRoot, "in", "filing");
  const outDir = path.join(tmpRoot, "out");
  await fs.mkdir(inDir, { recursive: true });
  await fs.mkdir(outDir, { recursive: true });

  const factsPath = path.join(inDir, "facts.json");
  await fs.writeFile(factsPath, JSON.stringify({ f1: 1200, f2: 300 }), "utf-8");

  const mapWorkspacePath = (p: string) =>
    p.startsWith("/workspace/") ? path.join(tmpRoot, p.slice("/workspace/".length)) : p;

  const fsExec: SandboxExecutor = {
    async exec(argv) {
      const rewritten = argv[2]!.replaceAll("/workspace/", `${tmpRoot}/`);
      try {
        const res = await execFileAsync("/bin/bash", ["-lc", rewritten]);
        return { exitCode: 0, stdout: res.stdout, stderr: res.stderr, durationMs: 10 };
      } catch (err: unknown) {
        const e = err as { code?: number; stdout?: string; stderr?: string };
        return { exitCode: e.code ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? "", durationMs: 10 };
      }
    },
    async writeFile(filePath, content) {
      const target = mapWorkspacePath(filePath);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, content);
    },
    async readFile(filePath) {
      return fs.readFile(mapWorkspacePath(filePath), "utf-8");
    },
    async mkdir(dirPath) {
      await fs.mkdir(mapWorkspacePath(dirPath), { recursive: true });
    },
    async destroy() {},
  };

  const validScript = `
import json, os, pathlib
facts = json.loads((pathlib.Path(os.environ["SPONTRA_IN_DIR"]) / "filing" / "facts.json").read_text())
gross_profit = facts["f1"]
revenue = facts["f1"] + facts["f2"]
margin = round((gross_profit / revenue) * 100, 2)
out = [
  {
    "id": "calc_gross_margin",
    "label": "Gross margin %",
    "codeSnippet": "margin = round((f1 / (f1 + f2)) * 100, 2)",
    "value": margin,
    "unit": "percent",
    "inputs": [{"ref": "f1"}, {"ref": "f2"}],
  }
]
out_path = pathlib.Path(os.environ["SPONTRA_OUT_DIR"]) / "computations.json"
out_path.write_text(json.dumps(out))
print("wrote 1 computations to", out_path)
`;

  await fsExec.writeFile("/workspace/out/calc.py", validScript);
  const validPayload = JSON.stringify([
    {
      id: "calc_gross_margin",
      label: "Gross margin %",
      codeSnippet: "margin = round((f1 / (f1 + f2)) * 100, 2)",
      value: 80.0,
      unit: "percent",
      inputs: [{ ref: "f1" }, { ref: "f2" }],
    },
  ]);
  await fsExec.writeFile("/workspace/out/computations.json", validPayload);

  const okRes = await verifySandboxComputations(fsExec, {
    requiredComputedIds: ["calc_gross_margin"],
    validSourceRefs: new Set(["f1", "f2"]),
  });
  assert.equal(okRes.ok, true, okRes.errors.join("; "));
  assert.equal(okRes.verified.calc_gross_margin?.value, 80.0);

  // Tamper computations.json value -> must fail deterministic re-execution
  const tamperedPayload = validPayload.replace("80", "92.5");
  await fsExec.writeFile("/workspace/out/computations.json", tamperedPayload);
  const tamperedRes = await verifySandboxComputations(fsExec, {
    requiredComputedIds: ["calc_gross_margin"],
    validSourceRefs: new Set(["f1", "f2"]),
  });
  assert.equal(tamperedRes.ok, false);
  assert.match(tamperedRes.errors[0] ?? "", /mismatch/i);

  // Unknown input ref -> must fail DAG check
  await fsExec.writeFile(
    "/workspace/out/computations.json",
    validPayload.replace('"f2"', '"f_missing"'),
  );
  const badRefRes = await verifySandboxComputations(fsExec, {
    requiredComputedIds: ["calc_gross_margin"],
    validSourceRefs: new Set(["f1", "f2"]),
  });
  assert.equal(badRefRes.ok, false);
  assert.match(badRefRes.errors[0] ?? "", /unknown or non-preceding input ref/i);
});

test("SpontraSandboxController uses entrypoint=['sleep','infinity'] and supports native exec batch writes and getWebReads", async () => {
  const startCalls: Array<{ entrypoint?: string[]; enableInternet?: boolean }> = [];
  const execCalls: string[][] = [];
  const writtenStdin: string[] = [];
  const meta = new Map<string, string>();
  meta.set("web_state", JSON.stringify({
    used: { searches: 1, webReads: 1 },
    hits: [],
    fetched: {
      w123: {
        id: "w123",
        url: "https://example.com/news",
        title: "Example News",
        publishedAt: "2026-11-01",
        text: "Supplier capacity expanded.",
        sha256: "abc",
      },
    },
  }));

  const fakeContainer: SandboxContainerLike = {
    running: false,
    start(opts) {
      startCalls.push(opts ?? {});
      (this as { running: boolean }).running = true;
    },
    async setInactivityTimeout() {},
    async interceptOutboundHttp() {},
    async exec(cmd, opts) {
      execCalls.push(cmd);
      let chunks: Uint8Array[] = [];
      const stdin = opts?.stdin === "pipe"
        ? new WritableStream<Uint8Array>({
            write(chunk) { chunks.push(chunk); },
            close() { writtenStdin.push(Buffer.concat(chunks).toString("utf8")); },
          })
        : null;
      return {
        stdin,
        async output() {
          if (cmd[0] === "test") return { exitCode: 0, stdout: new Uint8Array(), stderr: new Uint8Array() };
          if (cmd[0] === "python3" && cmd[1] === "-c" && cmd[2]?.includes("sys.stdout.buffer.write")) {
            return { exitCode: 0, stdout: Buffer.from("hello file"), stderr: new Uint8Array() };
          }
          return { exitCode: 0, stdout: new Uint8Array(), stderr: new Uint8Array() };
        },
      };
    },
    async destroy() {},
  };

  const controller = new SpontraSandboxController(
    {
      storage: {
        sql: {
          exec(query: string, ...args: unknown[]) {
            if (query.startsWith("INSERT")) meta.set(String(args[0]), String(args[1]));
            if (query.startsWith("SELECT")) {
              const v = meta.get(String(args[0]));
              return { toArray: () => (v ? [{ v }] : []) };
            }
            return { toArray: () => [] };
          },
        } as unknown as SqlStorage,
      },
      container: fakeContainer,
      exports: {},
    },
    {} as never,
  );

  await controller.writeSandboxFiles([
    { path: "/workspace/in/a.txt", content: "alpha" },
    { path: "/workspace/in/b.txt", content: "beta" },
  ]);
  assert.deepEqual(startCalls[0], { entrypoint: ["sleep", "infinity"], enableInternet: false });
  assert.equal(writtenStdin.length, 1);
  const decodedBatch = JSON.parse(writtenStdin[0]!) as Array<{ path: string; b64: string }>;
  assert.equal(decodedBatch.length, 2);
  assert.equal(Buffer.from(decodedBatch[0]!.b64, "base64").toString("utf8"), "alpha");

  assert.equal(await controller.readSandboxFile("/workspace/in/a.txt"), "hello file");
  assert.equal(await controller.existsSandbox("/workspace/in/a.txt"), true);
  assert.deepEqual(await controller.getWebReads(), { w123: "Supplier capacity expanded." });
  assert.ok(execCalls.some((c) => c[0] === "python3"));
});
