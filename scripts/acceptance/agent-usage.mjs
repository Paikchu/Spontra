// Compare complete runs using a single source of usage. Never compare transcript length with request count.
// Input files contain the ai_usage rows for one run, ordered by timestamp (or the short aliases below).
import { readFileSync } from "node:fs";

function summarize(path) {
  const rows = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(rows) || !rows.length) throw new Error("Expected a nonempty array of request usage");
  const identity = new Set(rows.map(row => row.run_id));
  if (identity.size !== 1) throw new Error("Select one run per file");
  const stats = { calls: rows.length, errors: 0, missingUsage: 0, input: 0, cached: 0, output: 0, peak: 0, modelMs: 0 };
  for (const row of rows) {
    const input = row.input_tokens ?? row.i;
    const cached = row.cached_tokens ?? row.c;
    const output = row.output_tokens ?? row.o;
    const duration = row.duration_ms ?? row.ms;
    if (![input,cached,output,duration].every(n => Number.isSafeInteger(n) && n >= 0) || cached > input) {
      throw new Error("Usage missing or inconsistent in "+path);
    }
    if (row.outcome !== "ok") stats.errors++;
    if (!input && !output) stats.missingUsage++;
    stats.input += input;
    stats.cached += cached;
    stats.output += output;
    stats.peak = Math.max(stats.peak,input);
    stats.modelMs += duration;
  }
  return {...stats,uncachedInput:stats.input-stats.cached,uncachedPlusOutput:stats.input-stats.cached+stats.output};
}

const [baselinePath,trialPath] = process.argv.slice(2);
if (!baselinePath || !trialPath) throw new Error("Usage: node scripts/acceptance/agent-usage.mjs baseline.json trial.json");
const baseline = summarize(baselinePath);
const trial = summarize(trialPath);
const deltaPct = {};
for (const key of ["calls","input","uncachedInput","output","uncachedPlusOutput","peak","modelMs"]) {
  deltaPct[key] = baseline[key] ? Number((100*(trial[key]/baseline[key]-1)).toFixed(2)) : null;
}
console.log(JSON.stringify({baseline,trial,deltaPct}, null, 2));
