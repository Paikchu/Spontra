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

function privacyParity() {
  const baselineFiles = [
    "ios/SpontraApp/PrivacyInfo.xcprivacy",
    "web/public/spontra-ios/index.html",
    "ios/SpontraApp/Services/SpontraAPIClient.swift",
    "ios/SpontraApp/Services/SpontraProfileClient.swift",
    "ios/SpontraApp/Services/TickerIconCache.swift",
    "src/foundation/auth/session.ts",
    "src/interface/types.ts",
    "src/interface/services/company/logo.ts",
  ];
  const privacyRoot = join(root, "privacy");
  const reset = () => {
    for (const file of baselineFiles) {
      const target = join(privacyRoot, file);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(file, target);
    }
  };

  reset();
  check("check-privacy-parity.ts", privacyRoot, []);

  // Synthetic regression 1: missing OtherFinancialInfo
  const manifest = readFileSync("ios/SpontraApp/PrivacyInfo.xcprivacy", "utf8");
  writeFileSync(
    join(privacyRoot, "ios/SpontraApp/PrivacyInfo.xcprivacy"),
    manifest.replace("NSPrivacyCollectedDataTypeOtherFinancialInfo", "NSPrivacyCollectedDataTypeRemoved"),
  );
  check("check-privacy-parity.ts", privacyRoot, [], ["NSPrivacyCollectedDataTypeOtherFinancialInfo"]);

  // Synthetic regression 2: ProductInteraction Linked set back to false
  reset();
  writeFileSync(
    join(privacyRoot, "ios/SpontraApp/PrivacyInfo.xcprivacy"),
    manifest.replace(
      "<string>NSPrivacyCollectedDataTypeProductInteraction</string>\n\t\t\t<key>NSPrivacyCollectedDataTypeLinked</key>\n\t\t\t<true/>",
      "<string>NSPrivacyCollectedDataTypeProductInteraction</string>\n\t\t\t<key>NSPrivacyCollectedDataTypeLinked</key>\n\t\t\t<false/>",
    ),
  );
  check("check-privacy-parity.ts", privacyRoot, [], ["NSPrivacyCollectedDataTypeProductInteraction"]);

  // Synthetic regression 3: missing Terms of Service + contradictory search denial + single-provider logo claim
  reset();
  const policy = readFileSync("web/public/spontra-ios/index.html", "utf8");
  writeFileSync(
    join(privacyRoot, "web/public/spontra-ios/index.html"),
    policy
      .replace('<h2 id="terms">使用条款</h2>', '<h2 id="terms">说明</h2>')
      .replace("https://businessview.info/api/business/v1/catalog/search", "App 不上传搜索词")
      .replace("DeepSeek、OpenRouter 和 OpenAI", "第三方模型")
      .replace("Parqet、Elbstream 和 Google favicons", "图片服务")
      .replace("iOS 客户端通过", "公司标志从 Financial Modeling Prep 的图片服务加载。iOS 客户端通过"),
  );
  check("check-privacy-parity.ts", privacyRoot, [], [
    "使用条款",
    "contradictory search claim",
    "single-provider Financial Modeling Prep logo claim",
    "DeepSeek",
    "Parqet",
  ]);
}

try {
  buildWatchPaths();
  imports();
  privacyParity();
  console.log("CI acceptance passed for build watch paths, 2-Agent boundaries, archive isolation, EDGAR gateway and privacy parity guards.");
} finally {
  rmSync(root, { recursive: true, force: true });
}
