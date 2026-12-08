import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import ts from "typescript";

if (process.argv.includes("--release") && (process.env.WORKERS_CI !== "1" || process.env.WORKERS_CI_BRANCH !== "main")) {
  throw new Error("Only the main Workers Build may migrate or deploy. Use npm run deploy:dry-run locally.");
}

const read = path => readFileSync(path, "utf8");
const config = ts.parseConfigFileTextToJson("wrangler.jsonc", read("wrangler.jsonc")).config;
const history = JSON.parse(read(new URL("./history.json", import.meta.url)));
const errors = [];
const sql = readdirSync("migrations").filter(name => name.endsWith(".sql")).sort();
const names = new Set(sql);
const db = config.d1_databases.find(d => d.binding === "DB");
if (db?.migrations_dir !== "migrations" || db.migrations_pattern) errors.push("DB must use the checked migrations/*.sql directory");
for (const [name, digest] of Object.entries(history.d1)) {
  if (!names.has(name) || createHash("sha256").update(readFileSync("migrations/" + name)).digest("hex") !== digest) {
    errors.push(`Restore migrations/${name} and append a new migration`);
  }
}
let previous = Math.max(...Object.keys(history.d1).map(name => parseInt(name, 10)));
for (const name of sql.filter(name => !Object.hasOwn(history.d1, name))) {
  if (!/^\d{4}_.+\.sql$/.test(name) || parseInt(name, 10) <= previous) {
    errors.push(`migrations/${name} needs a new four-digit prefix after ${previous}`);
  }
  previous = parseInt(name, 10);
}
if (!isDeepStrictEqual(config.migrations.slice(0, history.durableObjects.length), history.durableObjects)
  || new Set(config.migrations.map(m => m.tag)).size !== config.migrations.length) {
  errors.push("Restore Durable Object migration history and append a unique tag in wrangler.jsonc");
}

for (const path of ["contracts", "src/contracts"]) {
  if (existsSync(path)) errors.push(`${path}: keep contracts in their owning module`);
}
const secretName = /(?:^|_)(?:API_KEY|TOKEN|PASSWORD|SECRET|PRIVATE_KEY|REFRESH_KEY)$/;
for (const vars of [config.vars, ...Object.values(config.env ?? {}).map(env => env.vars)]) {
  for (const key of Object.keys(vars ?? {})) if (secretName.test(key)) errors.push(`Move ${key} from vars to a Worker secret`);
}
for (const line of read(".dev.vars.example").split("\n")) {
  const [key, ...value] = line.split("=");
  if (secretName.test(key) && value.join("=").trim()) errors.push(`Leave ${key} empty in .dev.vars.example`);
}
if (existsSync(".git")) {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const tracked = git("ls-files", "-z").split("\0").filter(Boolean);
  for (const path of tracked) {
    if (/(^|\/)\.(?:env|dev\.vars)(?:\.|$)/.test(path) && !path.endsWith(".example")) errors.push(`Untrack local credentials: ${path}`);
    if (/\.(?:[cm]?[jt]sx?|jsonc?|toml|pem|env)$/.test(path) && existsSync(path)
      && /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|\bsk-(?:proj-)?[\w-]{32,}/.test(read(path))) errors.push(`${path}: remove embedded credential and rotate it`);
  }
  // Compare later additions with the upstream branch as well as the portable baseline.
  const upstream = git("branch", "--list", "--remote", "origin/main").trim();
  const base = upstream ? git("merge-base", "HEAD", "origin/main").trim() : git("rev-parse", "--revs-only", "HEAD").trim();
  if (base) {
    const changed = git("diff", "--no-renames", "--name-only", "--diff-filter=MDT", base, "--", "migrations/*.sql").trim();
    if (changed) errors.push(`Restore the original migrations and append a new file: ${changed}`);
    const before = ts.parseConfigFileTextToJson("wrangler.jsonc", git("show", base + ":wrangler.jsonc")).config.migrations;
    if (!isDeepStrictEqual(config.migrations.slice(0, before.length), before)) errors.push("Restore the original Durable Object migrations");
    const dataset = "benchmarks/filing-analysis-benchmark.json";
    if (git("diff", "--name-only", base, "--", dataset).trim() && git("ls-tree", base, "--", dataset).trim()) {
      const original = JSON.parse(git("show", base + ":" + dataset));
      const current = JSON.parse(read(dataset));
      for (const entry of original.benchmarks) {
        const next = current.benchmarks.find(b => b.benchmarkKey === entry.benchmarkKey);
        for (const old of entry.versions) {
          const version = next?.versions.find(v => v.versionId === old.versionId);
          const preserved = version && Object.keys(old).every(key => key === "reviews" || isDeepStrictEqual(old[key], version[key]));
          if (!preserved) errors.push(`${old.versionId}: append an evaluation instead of replacing archived material`);
          for (const review of old.reviews ?? []) {
            const updated = version?.reviews?.find(r => r.reviewId === review.reviewId);
            if (!updated || !Object.keys(review).every(key => review[key] == null || isDeepStrictEqual(review[key], updated[key]))) {
              errors.push(`${old.versionId}: restore review ${review.reviewId}, append a judge or fill a missing track`);
            }
          }
        }
      }
    }
  }
}
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else console.log(`Checked ${sql.length} D1 migrations, ${config.migrations.length} Durable Object migrations and repository settings.`);
