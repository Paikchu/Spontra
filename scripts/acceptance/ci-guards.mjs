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
  if (result.status !== (expected.length ? 1 : 0) || expected.some(message => !output.includes(message))) {
    throw new Error(`${command} expected ${expected.join(", ") || "success"}\n${output}`);
  }
}

function imports() {
  const agent = "src/agents/company/business";
  put("web/public/_headers", readFileSync("web/public/_headers"));
  copyFileSync("wrangler.jsonc", join(root, "wrangler.jsonc"));
  put("web/reader.ts", 'import type O = require("@/src/operations"); import "@/src/lib/../lib/locale.ts"');
  put(`${agent}/valid.ts`, 'import(`../valuation/reader.ts`); export * from "../valuation/price-guide-contract"');
  check("check-analysis-boundary.ts", root, []);
  const forbidden = {
    "web/alias.ts": 'import "@/web/../src/operations"',
    "web/require.cts": 'import O = require("@/src/operations")',
    "src/interface/nested.ts": 'export * from "@/src/agents/company/valuation/internal/foo-contract.ts"',
    "src/agents/market/capital-flow/private.ts": 'import "../shared/store.ts"',
    [`${agent}/gateway.ts`]: 'import "@/src/foundation/sec-archive/gateway.ts?raw"',
    [`${agent}/indirect.ts`]: 'export * from "@/web/../src/agents/company/valuation/nested/foo-contract.ts?url"',
    "web/preview/frame.tsx": '<iframe sandbox="allow-scripts allow-same-origin" />',
  };
  for (const [file, code] of Object.entries(forbidden)) put(file, code);
  check("check-analysis-boundary.ts", root, [], Object.keys(forbidden));
}

function savedDeltas({ benchmarkKey, versions }) {
  let previous = [];
  for (const version of versions) {
    for (const review of version.reviews) {
      for (const key of ["contentReview", "visualReview"]) {
        const track = review[key];
        if (!track) continue;
        const panel = previous.filter(judge => judge[key]);
        const sameModel = panel.filter(judge => judge.judgeModel === review.judgeModel);
        const baseline = sameModel.length ? sameModel : panel;
        function compare(name, delta, score, getScore) {
          if (delta == null) return;
          const prior = baseline.reduce((sum, judge) => sum + getScore(judge[key]), 0) / baseline.length;
          if (!Number.isFinite(prior) || Math.abs(score - prior - delta) > 1e-9) {
            throw new Error(`${benchmarkKey}/${version.versionId}/${review.reviewId}: inconsistent ${key} delta for ${name}`);
          }
        }
        compare("total", track.deltaFromPrev, track.totalScore, old => old.totalScore);
        for (const item of track.subItems) {
          compare(item.id, item.delta, item.score, old => old.subItems.find(s => s.id === item.id)?.score);
        }
      }
    }
    previous = version.reviews;
  }
}

function benchmark() {
  const data = JSON.parse(readFileSync("benchmarks/filing-analysis-benchmark.json", "utf8"));
  for (const entry of data.benchmarks) savedDeltas(entry);
  const dual = v => v.reviews?.some(r => r.visualReview) && v.reviews.some(r => r.contentReview);
  const entry = data.benchmarks.find(b => b.versions.some(dual));
  const base = entry.versions.findLast(dual);
  const sample = join(root, "filing.json");
  function probe(edit, error) {
    const copy = structuredClone(data);
    const versions = copy.benchmarks.find(b => b.benchmarkKey === entry.benchmarkKey).versions;
    const v = versions.find(row => row.versionId === base.versionId);
    edit(v, v.reviews.find(r => r.contentReview).contentReview, v.reviews.find(r => r.visualReview).visualReview, versions);
    put("filing.json", JSON.stringify(copy));
    check("check-benchmark.mjs", process.cwd(), [sample], error ? [error] : []);
  }
  probe((v, c, t) => { v.screenshots = t.screenshots ?? v.screenshots; delete t.screenshots; v.reviews.reverse(); });
  probe((v, c) => { c.veto.v1.pass = false; c.veto.triggered = true; c.grade = "C"; c.totalScore = 59; });
  probe((v, c, t) => { t.veto.vv1.pass = false; t.veto.triggered = true; t.grade = "C"; t.totalScore = 59; });
  probe((v, c, t) => { t.veto.vv1.pass = false; t.veto.triggered = true; t.grade = "C"; t.totalScore = 95; }, "expected veto=true");
  probe((v, c) => { c.subItems[1].id = c.subItems[0].id; }, "duplicate id");
  probe((v, c, t) => { t.subItems.pop(); }, "missing item");
  probe((v, c, t) => { delete t.screenshots; delete v.screenshots; }, "needs screenshots");
  probe(v => { delete v.artifactHash; }, "invalid article attachment");
  probe(v => { v.reviews.push(v.reviews[0]); }, "duplicate reviewId");
  // A second review of the same bytes can reuse the same screenshot files.
  for (const advance of [true, false]) {
    probe((v, c, t, versions) => {
      versions.push({ ...v, versionId: v.versionId + "-repeat", versionNumber: versions.at(-1).versionNumber + 1,
        evalRound: v.evalRound + Number(advance), reviews: v.reviews.map(r => ({ ...r, reviewId: r.reviewId + "-repeat" })) });
    }, advance ? undefined : "expected evalRound");
  }
}

try {
  imports();
  benchmark();
  console.log("CI acceptance passed for module imports, preview sandbox and filing evaluations.");
} finally {
  rmSync(root, { recursive: true, force: true });
}
