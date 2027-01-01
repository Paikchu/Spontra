import assert from "node:assert/strict";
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

function buildWatchPaths() {
  const { production_settings: paths } = JSON.parse(readFileSync("docs/cloudflare-build-paths.json", "utf8"));
  assert.deepEqual(paths.path_includes, ["*"], "New source directories must trigger builds by default");
  // Workers Builds matches * across directories, at either end of a rule.
  const excluded = paths.path_excludes.map(rule => {
    assert.match(rule, /^(?:\*[^*]+|[^*]+\*?)$/, "Use an exact path or a single leading or trailing wildcard");
    if (rule.startsWith("*")) return path => path.endsWith(rule.slice(1));
    if (rule.endsWith("*")) return path => path.startsWith(rule.slice(0, -1));
    return path => path === rule;
  });
  const builds = files => files.some(path => !excluded.some(matches => matches(path)));
  const docs = ["README.md", "docs/architecture/overview.excalidraw.svg", "scripts/checks/check-architecture.ts"];
  assert.equal(builds(docs), false);
  for (const path of [
    "AGENTS.md", ".agents/environment.json", "ios/SpontraApp/App/SpontraApp.swift", "benchmarks/filing-analysis-benchmark.json",
    "scripts/acceptance/ci-guards.mjs", "scripts/business-benchmark/check.mjs", "src/agents/research/research.test.ts",
  ]) assert.equal(builds([path]), false, path);
  for (const path of [
    "src/worker.ts", "src/agents/user/chat/macro-owner-test.ts", "src/agents/research/prompts/system.md",
    "src/agents/research/skills/news/SKILL.md", "web/admin.html", "web/public/spontra-ios/index.html",
    "migrations/0105_sec_briefs.sql", "package.json", "package-lock.json", "wrangler.jsonc", "vite.config.ts",
    "scripts/checks/prepare-analysis-assets.mjs", "scripts/checks/check-repository.mjs", "scripts/checks/check-migrations.ts",
  ]) assert.equal(builds([...docs, path]), true, path);
}

try {
  buildWatchPaths();
  imports();
  console.log("CI acceptance passed for build watch paths, 2-Agent boundaries, archive isolation and EDGAR gateway guards.");
} finally {
  rmSync(root, { recursive: true, force: true });
}
