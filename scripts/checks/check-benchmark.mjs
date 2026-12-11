import { readFileSync, statSync } from "node:fs";
import { normalize } from "node:path";
import { benchmarkTrackResult, getVersionReviews, hasArticleAttachment } from "../../web/admin/report-benchmark-model.ts";

const file = process.argv[2] ?? "benchmarks/filing-analysis-benchmark.json";
const data = JSON.parse(readFileSync(file, "utf8"));
const history = JSON.parse(readFileSync(new URL("./history.json", import.meta.url), "utf8"));
const errors = [];
const fail = (where, message) => errors.push(`${file}: ${where}: ${message}`);
const present = value => typeof value === "string" && value.trim().length > 0;

function unique(items, key, where) {
  const ids = new Set();
  for (const item of items) {
    if (!present(item[key]) || ids.has(item[key])) fail(where, `missing or duplicate ${key}: ${item[key]}`);
    ids.add(item[key]);
  }
  return ids;
}

function rubric(definition, name) {
  const { dimensions, subItems, vetoRules } = definition;
  const ids = unique(dimensions, "id", name);
  unique(subItems, "id", name);
  unique(vetoRules, "id", name);
  const max = items => items.reduce((n, item) => n + item.max, 0);
  if (max(dimensions) !== 100 || vetoRules.length !== 3) fail(name, "expected 100 points and three veto rules");
  for (const item of subItems) {
    if (!ids.has(item.dimension) || !(item.max > 0)) fail(name, `invalid definition for ${item.id}`);
  }
  for (const d of dimensions) {
    if (max(subItems.filter(item => item.dimension === d.id)) !== d.max) fail(name, `${d.id} weights do not add up`);
  }
  return { dimensions, vetoRules, items: new Map(subItems.map(item => [item.id, item])) };
}

function checkScore(track, rules, where, cause) {
  const seen = unique(track.subItems, "id", where);
  const sums = new Map();
  let total = 0;
  for (const { id, score, evidence } of track.subItems) {
    const item = rules.items.get(id);
    if (!item || !Number.isFinite(score) || score < 0 || score > item.max) {
      fail(where, `unknown item or out-of-range score: ${id}=${score}`);
      continue;
    }
    if (score < item.max && !present(evidence)) fail(where, `${id} deduction needs evidence`);
    sums.set(item.dimension, (sums.get(item.dimension) ?? 0) + score);
    total += score;
  }
  for (const id of rules.items.keys()) if (!seen.has(id)) fail(where, `missing item ${id}`);
  if (track.dimensions) for (const d of rules.dimensions) {
    const dim = track.dimensions[d.id];
    if (dim?.score !== sums.get(d.id) || dim?.max !== d.max) fail(where, `incorrect subtotal for ${d.id}`);
  }
  let veto = false;
  for (const { id } of rules.vetoRules) {
    const pass = track.veto?.[id.toLowerCase()]?.pass;
    if (typeof pass !== "boolean") fail(where, `missing veto decision ${id}`);
    if (pass === false) veto = true;
  }
  const { totalScore, grade } = benchmarkTrackResult(total, veto);
  if (track.veto?.triggered !== veto || track.totalScore !== totalScore || track.grade !== grade) {
    fail(where, `expected veto=${veto}, score=${totalScore}, grade=${grade}`);
  }
  const feedback = track.negativeFeedback ?? [];
  if (feedback.length > 3 || feedback.some(item => !cause.test(item.rootCause) || !present(item.suggestion))) {
    fail(where, "expected at most three actionable, track-specific feedback items");
  }
}

function checkScreenshots(shots, where) {
  if (!shots?.length) return fail(where, "visual review needs screenshots");
  const views = new Set();
  for (const { src, viewport, theme } of shots) {
    if (!present(src) || normalize(src) !== src || !/^benchmarks\/screenshots\/.+\.(png|jpe?g|webp)$/.test(src)
      || !statSync(src, { throwIfNoEntry: false })?.isFile()) fail(where, `missing screenshot asset: ${src}`);
    views.add(`${viewport} ${theme}`);
  }
  for (const view of ["1440x900 light", "1280x800 dark", "390x844 light", "390x844 dark"]) {
    if (!views.has(view)) fail(where, `missing screenshot for ${view}`);
  }
}

function checkVersions(entry) {
  const key = entry.benchmarkKey;
  if (![entry.ticker, entry.form, entry.periodEnd].every(present) || !entry.versions.length) fail(key, "missing filing identity or versions");
  unique(entry.versions, "versionId", key);
  if (entry.versions[0]?.versionNumber !== 0 || !entry.versions[0].isBaseline) fail(key, "start with a v0 baseline");
  const hashes = new Map();
  const rounds = new Map();
  let last = -1;
  for (const version of entry.versions) {
    const { versionNumber, versionId, artifactVersion, artifactHash, evalRound } = version;
    const where = `${key}/${versionId}`;
    if (!Number.isInteger(versionNumber) || versionNumber <= last) fail(where, "versionNumber must increase");
    last = versionNumber;
    if (!present(version.rawArticle?.content)) fail(where, "missing original article");
    const isFailedRun = version.runStatus === "failed";
    const legacy = data.schemaVersion === "filing-benchmark.v2" || history.unmounted.includes(versionId);
    if (isFailedRun) {
      if (!present(version.runId) || !present(version.failureReason)) {
        fail(where, "failed run evaluation requires runId and failureReason");
      }
    } else if (!legacy || [artifactVersion, artifactHash, evalRound].some(v => v != null)) {
      if (!hasArticleAttachment(version)) fail(where, "invalid article attachment");
      if (hashes.has(artifactVersion) && hashes.get(artifactVersion) !== artifactHash) fail(where, "article version has conflicting hashes");
      hashes.set(artifactVersion, artifactHash);
      const next = (rounds.get(artifactVersion) ?? 0) + 1;
      if (evalRound !== next) fail(where, `expected evalRound ${next} for article ${artifactVersion}`);
      rounds.set(artifactVersion, next);
    }
    if (data.schemaVersion === "filing-benchmark.v3" && !version.reviews?.length) fail(where, "missing reviews");
    const reviews = getVersionReviews(version);
    unique(reviews, "reviewId", where);
    const judges = new Set();
    let content = false, visual = false;
    for (const r of reviews) {
      const at = `${where}/${r.reviewId}`;
      if (![r.judgeModel, r.judgeName, r.evaluatedAt].every(present) || !Number.isFinite(Date.parse(r.evaluatedAt))) fail(at, "missing judge identity or date");
      const identity = JSON.stringify([r.judgeModel, r.judgeName, r.judgeRole]);
      if (judges.has(identity)) fail(at, "combine tracks from the same judge into one review");
      judges.add(identity);
      if (!r.contentReview && !r.visualReview) fail(at, "judge supplied no review");
      if (r.contentReview) {
        content = true;
        checkScore(r.contentReview, contentRules, at + "/content", /^RC-[1-5]$/);
      }
      if (r.visualReview) {
        visual = true;
        checkScore(r.visualReview, visualRules, at + "/visual", /^VRC-[1-5]$/);
        checkScreenshots(r.visualReview.screenshots, at);
      }
    }
    if (!content || (!visual && !history.contentOnly.includes(versionId))) fail(where, "review both content and visuals");
  }
}

const contentRules = rubric(data.rubric, "content");
const visualRules = rubric(data.visualRubric, "visual");
if (!data.benchmarks.length || !["filing-benchmark.v2", "filing-benchmark.v3"].includes(data.schemaVersion)) fail("dataset", "unknown or empty benchmark");
if (!process.argv[2] && data.schemaVersion !== "filing-benchmark.v3") fail("dataset", "new evaluations require filing-benchmark.v3");
unique(data.benchmarks, "benchmarkKey", "dataset");
for (const entry of data.benchmarks) checkVersions(entry);
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else console.log(`Verified ${data.benchmarks.flatMap(b => b.versions).length} filing evaluations and their evidence.`);
