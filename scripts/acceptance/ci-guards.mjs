import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const root = mkdtempSync(join(tmpdir(), "spontra-ci-"));
const put = (path, body) => {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, body);
};

function check(command, cwd, args, expected = []) {
  const result = spawnSync(process.execPath, ["--experimental-strip-types", resolve("scripts/checks", command), ...args], { cwd, encoding: "utf8" });
  const output = result.stdout + result.stderr;
  if (result.status !== (expected.length ? 1 : 0) || expected.some((message) => !output.includes(message))) {
    throw new Error(`${command} expected ${expected.join(", ") || "success"}\n${output}`);
  }
}

function imports() {
  put("web/public/_headers", readFileSync("web/public/_headers"));
  copyFileSync("wrangler.jsonc", join(root, "wrangler.jsonc"));
  put("web/reader.ts", 'import type O = require("@/src/operations"); import "@/src/lib/../lib/locale.ts"');
  put("src/agents/user/valid.ts", 'import "@/src/agents/research/index.ts"');
  check("check-analysis-boundary.ts", root, []);

  const forbidden = {
    "web/alias.ts": 'import "@/web/../src/operations"',
    "web/require.cts": 'import O = require("@/src/operations")',
    "src/agents/research/leak.ts": 'import "@/src/agents/user/chat/index.ts"',
    "src/agents/user/deep.ts": 'import "@/src/agents/research/store/runs.ts"',
    "src/interface/archived.ts": 'import "@/archive/paused-modules/valuation/index.ts"',
    "src/foundation/gateway-leak.ts": 'import "@/src/foundation/sec-archive/gateway.ts?raw"',
  };
  for (const [file, code] of Object.entries(forbidden)) put(file, code);
  check("check-analysis-boundary.ts", root, [], Object.keys(forbidden));
}

try {
  imports();
  console.log("CI acceptance passed for 2-Agent boundaries, archive isolation and EDGAR gateway guards.");
} finally {
  rmSync(root, { recursive: true, force: true });
}
