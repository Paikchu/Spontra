import type { AnalysisEnv } from "../../operations.ts";
import type { SandboxExecutor, SandboxWorkspaceSpec } from "./contract.ts";

export const WORKSPACE_ROOT = "/workspace";
export const WORKSPACE_IN = "/workspace/in";
export const WORKSPACE_OUT = "/workspace/out";
export const WORKSPACE_REVIEW = "/workspace/review";
export const WORKSPACE_LOGS = "/workspace/.logs";
const INITIALIZED_FLAG = "/workspace/.initialized";

export const DEFAULT_CHECK_SCRIPT = `#!/usr/bin/env python3
import html.parser
import json
import math
import pathlib
import sys

OUT = pathlib.Path("/workspace/out")
IN = pathlib.Path("/workspace/in")


class ArtifactCheckParser(html.parser.HTMLParser):
    def __init__(self, path):
        super().__init__(convert_charrefs=True)
        self.path = path
        self.errors = []
        self.stack = []
        self.void = {"br", "hr"}
        self.forbidden = {"script", "style", "iframe", "object", "embed"}
        self.data_nodes = []

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        if tag in self.forbidden:
            self.errors.append(f"{self.path}: forbidden tag <{tag}>")
        if "style" in attr_map:
            self.errors.append(f"{self.path}: inline style attribute is not allowed on <{tag}>")
        for k in attr_map:
            if k.startswith("on"):
                self.errors.append(f"{self.path}: event attribute {k} is not allowed on <{tag}>")
        if tag == "data":
            self.data_nodes.append(attr_map)
        if tag not in self.void:
            self.stack.append(tag)

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in self.void:
            return
        if not self.stack or self.stack[-1] != tag:
            top = self.stack[-1] if self.stack else "EOF"
            self.errors.append(f"{self.path}: mismatched closing </{tag}> (expected </{top}>)")
            return
        self.stack.pop()

    def finish(self):
        if self.stack:
            self.errors.append(f"{self.path}: unclosed tag <{self.stack[-1]}>")
        for attrs in self.data_nodes:
            raw_val = attrs.get("value", "")
            ref = attrs.get("data-ref", "").strip()
            origin = attrs.get("data-origin", "").strip()
            try:
                val = float(raw_val)
                if not math.isfinite(val):
                    raise ValueError("non-finite")
            except Exception:
                self.errors.append(f"{self.path}: <data> requires finite numeric value=..., got {raw_val!r}")
            if not ref:
                self.errors.append(f"{self.path}: <data> requires non-empty data-ref")
            if origin not in ("source", "computed"):
                self.errors.append(f"{self.path}: <data data-ref={ref!r}> requires data-origin='source' or 'computed'")


def main():
    errors = []
    if not OUT.exists():
        print("check.py: /workspace/out does not exist yet")
        return 1

    # 1. Validate all JSON files in /workspace/out
    computations = {}
    for p in sorted(OUT.rglob("*.json")):
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except Exception as exc:
            errors.append(f"{p}: invalid JSON ({exc})")
            continue
        if p.name == "computations.json":
            items = data if isinstance(data, list) else data.get("computations", []) if isinstance(data, dict) else []
            if not isinstance(items, list):
                errors.append(f"{p}: must be a JSON array or {{'computations': [...]}}")
                continue
            for idx, item in enumerate(items):
                if not isinstance(item, dict):
                    errors.append(f"{p}[{idx}]: entry must be an object")
                    continue
                cid = str(item.get("id", "")).strip()
                if not cid:
                    errors.append(f"{p}[{idx}]: missing id")
                if not str(item.get("label", "")).strip():
                    errors.append(f"{p}[{idx}] ({cid}): missing label")
                if not str(item.get("codeSnippet", "")).strip():
                    errors.append(f"{p}[{idx}] ({cid}): missing codeSnippet")
                val = item.get("value")
                if not isinstance(val, (int, float)) or isinstance(val, bool) or not math.isfinite(val):
                    errors.append(f"{p}[{idx}] ({cid}): value must be a finite number")
                if not str(item.get("unit", "")).strip():
                    errors.append(f"{p}[{idx}] ({cid}): missing unit")
                inputs = item.get("inputs")
                if not isinstance(inputs, list) or not inputs:
                    errors.append(f"{p}[{idx}] ({cid}): inputs must be a non-empty list of source refs")
                else:
                    for inp in inputs:
                        if not isinstance(inp, dict) or not str(inp.get("ref", "")).strip():
                            errors.append(f"{p}[{idx}] ({cid}): every input needs a non-empty ref")
                if cid:
                    computations[cid] = item

    # 2. Validate HTML blocks if present
    blocks_dir = OUT / "blocks"
    if blocks_dir.exists():
        for html_file in sorted(blocks_dir.glob("*.html")):
            parser = ArtifactCheckParser(str(html_file))
            parser.feed(html_file.read_text(encoding="utf-8"))
            parser.close()
            parser.finish()
            errors.extend(parser.errors)
            for attrs in parser.data_nodes:
                if attrs.get("data-origin") == "computed":
                    ref = attrs.get("data-ref", "").strip()
                    if ref and ref not in computations:
                        errors.append(f"{html_file}: computed <data data-ref={ref!r}> missing in out/computations.json")

    if errors:
        print("check.py FAILED:")
        for e in errors[:40]:
            print(f" - {e}")
        return 1
    print(f"check.py OK (json files validated; {len(computations)} computation(s) checked)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
`;

export function sandboxWorkspaceBackupKey(operationId: string): string {
  const safe = operationId.replace(/[^A-Za-z0-9._:-]/g, "_");
  return `sandbox-workspaces/${safe}/out.tar.gz`;
}

function parentDir(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx > 0 ? path.slice(0, idx) : "/";
}

function resolveWorkspacePath(relOrAbs: string): string {
  if (relOrAbs.startsWith("/")) return relOrAbs;
  return `${WORKSPACE_ROOT}/${relOrAbs.replace(/^\/+/, "")}`;
}

const MAX_BATCH_BYTES = 1_200_000;

export async function materializeWorkspace(exec: SandboxExecutor, spec: SandboxWorkspaceSpec): Promise<void> {
  await exec.exec([
    "/bin/bash",
    "-lc",
    `mkdir -p "${WORKSPACE_IN}" "${WORKSPACE_OUT}" "${WORKSPACE_REVIEW}" "${WORKSPACE_LOGS}"`,
  ]);

  const entries: Array<{ path: string; content: string }> = [
    ...spec.files.map((file) => ({ path: resolveWorkspacePath(file.path), content: file.content })),
    { path: `${WORKSPACE_ROOT}/CONTRACT.md`, content: spec.contractMarkdown },
    { path: `${WORKSPACE_ROOT}/check.py`, content: spec.checkScript ?? DEFAULT_CHECK_SCRIPT },
  ];

  if (exec.writeFiles) {
    let batch: Array<{ path: string; content: string }> = [];
    let batchBytes = 0;
    for (const entry of entries) {
      if (batch.length && batchBytes + entry.content.length > MAX_BATCH_BYTES) {
        await exec.writeFiles(batch);
        batch = [];
        batchBytes = 0;
      }
      batch.push(entry);
      batchBytes += entry.content.length;
    }
    if (batch.length) {
      await exec.writeFiles(batch);
    }
  } else {
    const dirs = new Set<string>();
    for (const file of entries) {
      dirs.add(parentDir(file.path));
    }
    for (const dir of dirs) {
      await exec.mkdir(dir, { recursive: true });
    }
    for (const file of entries) {
      await exec.writeFile(file.path, file.content);
    }
  }

  await exec.exec([
    "/bin/bash",
    "-lc",
    `chmod -R a-w "${WORKSPACE_IN}" "${WORKSPACE_ROOT}/CONTRACT.md" "${WORKSPACE_ROOT}/check.py" 2>/dev/null || true`,
  ]);
  await exec.writeFile(INITIALIZED_FLAG, JSON.stringify({ operationId: spec.operationId, kind: spec.kind }));
}

export async function syncOutToR2(
  exec: SandboxExecutor,
  env: Pick<AnalysisEnv, "SEC_FILINGS">,
  operationId: string,
): Promise<boolean> {
  if (!env.SEC_FILINGS) return false;
  if (exec.readBytes) {
    const res = await exec.exec([
      "/bin/bash",
      "-lc",
      `if [ -d "${WORKSPACE_OUT}" ]; then tar -czf /tmp/spontra-out.tar.gz -C "${WORKSPACE_ROOT}" out; else exit 3; fi`,
    ]);
    if (res.exitCode !== 0) return false;
    try {
      const binary = await exec.readBytes("/tmp/spontra-out.tar.gz");
      if (!binary.byteLength) return false;
      await env.SEC_FILINGS.put(sandboxWorkspaceBackupKey(operationId), binary, {
        httpMetadata: { contentType: "application/gzip" },
      });
      return true;
    } finally {
      await exec.exec(["/bin/bash", "-lc", "rm -f /tmp/spontra-out.tar.gz"]).catch(() => undefined);
    }
  }
  const res = await exec.exec([
    "/bin/bash",
    "-lc",
    `if [ -d "${WORKSPACE_OUT}" ]; then tar -czf /tmp/spontra-out.tar.gz -C "${WORKSPACE_ROOT}" out && base64 /tmp/spontra-out.tar.gz | tr -d '\\n' && rm -f /tmp/spontra-out.tar.gz; fi`,
  ]);
  if (res.exitCode !== 0 || !res.stdout.trim()) return false;
  const binary = Uint8Array.from(atob(res.stdout.trim()), (c) => c.charCodeAt(0));
  await env.SEC_FILINGS.put(sandboxWorkspaceBackupKey(operationId), binary, {
    httpMetadata: { contentType: "application/gzip" },
  });
  return true;
}

export async function restoreOutFromR2(
  exec: SandboxExecutor,
  env: Pick<AnalysisEnv, "SEC_FILINGS">,
  operationId: string,
): Promise<boolean> {
  if (!env.SEC_FILINGS) return false;
  const obj = await env.SEC_FILINGS.get(sandboxWorkspaceBackupKey(operationId)).catch(() => null);
  if (!obj) return false;
  const bytes = new Uint8Array(await obj.arrayBuffer());
  if (!bytes.byteLength) return false;
  await exec.writeFile("/tmp/spontra-out.tar.gz", bytes);
  const res = await exec.exec([
    "/bin/bash",
    "-lc",
    `tar -xzf /tmp/spontra-out.tar.gz -C "${WORKSPACE_ROOT}" && rm -f /tmp/spontra-out.tar.gz`,
  ]);
  return res.exitCode === 0;
}

export async function ensureWorkspaceReady(
  exec: SandboxExecutor,
  env: Pick<AnalysisEnv, "SEC_FILINGS">,
  spec: SandboxWorkspaceSpec,
): Promise<boolean> {
  const initialized = exec.exists
    ? await exec.exists(INITIALIZED_FLAG)
    : (await exec.exec(["test", "-f", INITIALIZED_FLAG])).exitCode === 0;
  if (initialized) return false;
  await materializeWorkspace(exec, spec);
  await restoreOutFromR2(exec, env, spec.operationId);
  return true;
}

export async function listOutFiles(exec: SandboxExecutor): Promise<string[]> {
  const res = await exec.exec([
    "/bin/bash",
    "-lc",
    `if [ -d "${WORKSPACE_OUT}" ]; then find "${WORKSPACE_OUT}" -type f | sort; fi`,
  ]);
  if (res.exitCode !== 0) return [];
  return res.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}
