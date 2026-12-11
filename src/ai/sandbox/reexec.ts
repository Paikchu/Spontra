import type {
  SandboxComputationInput,
  SandboxComputationRecord,
  SandboxComputationVerification,
  SandboxExecutor,
} from "./contract.ts";
import { WORKSPACE_IN, WORKSPACE_OUT } from "./workspace.ts";

const REEXEC_TIMEOUT_SEC = 30;

function numbersMatch(a: number, b: number): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  const scale = Math.max(1, Math.abs(a), Math.abs(b));
  return Math.abs(a - b) <= Math.max(1e-12, scale * 1e-9);
}

function parseComputationsPayload(rawText: string): { items: SandboxComputationRecord[]; errors: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    return { items: [], errors: [`out/computations.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`] };
  }
  const rawList = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { computations?: unknown }).computations)
      ? (parsed as { computations: unknown[] }).computations
      : null;
  if (!rawList) {
    return { items: [], errors: ["out/computations.json must be an array or { computations: [...] }"] };
  }
  const items: SandboxComputationRecord[] = [];
  const errors: string[] = [];
  for (const [idx, entry] of rawList.entries()) {
    if (!entry || typeof entry !== "object") {
      errors.push(`computations[${idx}] must be an object`);
      continue;
    }
    const rec = entry as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    const label = typeof rec.label === "string" ? rec.label.trim() : "";
    const codeSnippet = typeof rec.codeSnippet === "string" ? rec.codeSnippet.trim() : "";
    const unit = typeof rec.unit === "string" ? rec.unit.trim() : "";
    const value = typeof rec.value === "number" ? rec.value : Number.NaN;
    const rawInputs = Array.isArray(rec.inputs) ? rec.inputs : [];
    if (!id) errors.push(`computations[${idx}]: missing id`);
    if (!label) errors.push(`computations[${idx}] (${id || "?"}): missing label`);
    if (!codeSnippet) errors.push(`computations[${idx}] (${id || "?"}): missing codeSnippet`);
    if (!unit) errors.push(`computations[${idx}] (${id || "?"}): missing unit`);
    if (!Number.isFinite(value)) errors.push(`computations[${idx}] (${id || "?"}): value must be a finite number`);
    if (!rawInputs.length) errors.push(`computations[${idx}] (${id || "?"}): inputs must list at least one referenced source`);

    const inputs: SandboxComputationInput[] = [];
    for (const [inIdx, rawIn] of rawInputs.entries()) {
      if (!rawIn || typeof rawIn !== "object") {
        errors.push(`computations[${idx}] (${id || "?"}).inputs[${inIdx}]: must be an object`);
        continue;
      }
      const inObj = rawIn as Record<string, unknown>;
      const ref = typeof inObj.ref === "string" ? inObj.ref.trim() : "";
      if (!ref) {
        errors.push(`computations[${idx}] (${id || "?"}).inputs[${inIdx}]: missing ref`);
        continue;
      }
      inputs.push({
        ref,
        ...(typeof inObj.label === "string" ? { label: inObj.label } : {}),
        ...(typeof inObj.shown === "string" ? { shown: inObj.shown } : {}),
        ...(typeof inObj.statement === "string" || inObj.statement === null ? { statement: inObj.statement } : {}),
        ...(typeof inObj.period === "string" || inObj.period === null ? { period: inObj.period } : {}),
        ...(typeof inObj.url === "string" || inObj.url === null ? { url: inObj.url } : {}),
        ...(typeof inObj.valueBase === "number" || inObj.valueBase === null ? { valueBase: inObj.valueBase } : {}),
        ...(typeof inObj.unit === "string" || inObj.unit === null ? { unit: inObj.unit } : {}),
      });
    }

    if (id && label && codeSnippet && unit && Number.isFinite(value) && inputs.length) {
      items.push({
        id,
        label,
        scriptPath: typeof rec.scriptPath === "string" && rec.scriptPath.trim() ? rec.scriptPath.trim() : "out/calc.py",
        codeSnippet,
        value,
        unit,
        inputs,
      });
    }
  }
  return { items, errors };
}

/**
 * Re-executes `/workspace/out/calc.py` in an isolated clean temporary directory with read-only `/workspace/in/`
 * and verifies that every computed value and dependency matches `/workspace/out/computations.json`.
 */
export async function verifySandboxComputations(
  exec: SandboxExecutor,
  options: {
    requiredComputedIds?: readonly string[];
    validSourceRefs: ReadonlySet<string>;
    scriptPath?: string;
    computationsPath?: string;
  },
): Promise<SandboxComputationVerification> {
  const scriptPath = options.scriptPath ?? `${WORKSPACE_OUT}/calc.py`;
  const computationsPath = options.computationsPath ?? `${WORKSPACE_OUT}/computations.json`;
  const required = [...new Set(options.requiredComputedIds ?? [])];

  let submittedText: string | null = null;
  try {
    submittedText = await exec.readFile(computationsPath);
  } catch {
    submittedText = null;
  }

  let scriptSource = "";
  try {
    scriptSource = await exec.readFile(scriptPath);
  } catch {
    scriptSource = "";
  }

  if (submittedText === null) {
    if (!required.length) {
      return { ok: true, verified: {}, scriptSource, errors: [] };
    }
    return {
      ok: false,
      verified: {},
      scriptSource,
      errors: [`Missing ${computationsPath} for computed <data> refs: ${required.join(", ")}`],
    };
  }

  if (!scriptSource.trim()) {
    return {
      ok: false,
      verified: {},
      scriptSource: "",
      errors: [`${computationsPath} exists but ${scriptPath} is missing or empty; every computed figure must be produced by code.`],
    };
  }

  const submittedParsed = parseComputationsPayload(submittedText);
  if (submittedParsed.errors.length) {
    return { ok: false, verified: {}, scriptSource, errors: submittedParsed.errors };
  }

  const submittedMap = new Map<string, SandboxComputationRecord>();
  for (const item of submittedParsed.items) {
    if (submittedMap.has(item.id)) {
      return { ok: false, verified: {}, scriptSource, errors: [`Duplicate computation id "${item.id}" in ${computationsPath}`] };
    }
    submittedMap.set(item.id, item);
  }

  for (const id of required) {
    if (!submittedMap.has(id)) {
      return {
        ok: false,
        verified: {},
        scriptSource,
        errors: [`HTML references computed data-ref="${id}", which is missing from ${computationsPath}`],
      };
    }
  }

  // Validate provenance DAG: every input ref must exist in immutable source refs or an earlier declared computation.
  const declaredSoFar = new Set<string>();
  const refErrors: string[] = [];
  for (const item of submittedParsed.items) {
    for (const input of item.inputs) {
      if (!options.validSourceRefs.has(input.ref) && !declaredSoFar.has(input.ref)) {
        refErrors.push(`Computation "${item.id}" references unknown or non-preceding input ref "${input.ref}"`);
      }
    }
    declaredSoFar.add(item.id);
  }
  if (refErrors.length) {
    return { ok: false, verified: {}, scriptSource, errors: refErrors };
  }

  // Re-execute `calc.py` in a clean temp directory without pre-existing computations output,
  // supporting scripts that write to either `$SPONTRA_OUT_DIR/computations.json`, `./out/computations.json`,
  // or `/workspace/out/computations.json` (restoring the workspace file afterwards).
  const nonce = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tmpDir = `/tmp/spontra-reexec-${nonce}`;
  const reexecCmd = [
    `set -euo pipefail`,
    `mkdir -p "${tmpDir}/out"`,
    `ln -s "${WORKSPACE_IN}" "${tmpDir}/in"`,
    `cp "${scriptPath}" "${tmpDir}/calc.py"`,
    `chmod -R a-w "${WORKSPACE_IN}" 2>/dev/null || true`,
    `rm -f "${computationsPath}"`,
    `cd "${tmpDir}"`,
    `export HOME="${tmpDir}" PYTHONDONTWRITEBYTECODE=1 SPONTRA_IN_DIR="${WORKSPACE_IN}" SPONTRA_OUT_DIR="${tmpDir}/out"`,
    `if command -v timeout >/dev/null 2>&1; then`,
    `  timeout -k 3 ${REEXEC_TIMEOUT_SEC} python3 -I "${tmpDir}/calc.py" >&2`,
    `else`,
    `  python3 -I "${tmpDir}/calc.py" >&2`,
    `fi`,
    `if [ -f "${tmpDir}/out/computations.json" ]; then`,
    `  cat "${tmpDir}/out/computations.json"`,
    `elif [ -f "${computationsPath}" ]; then`,
    `  cat "${computationsPath}"`,
    `else`,
    `  echo "__REEXEC_MISSING_OUTPUT__" >&2`,
    `  exit 2`,
    `fi`,
  ].join("\n");

  let reexecRes;
  try {
    reexecRes = await exec.exec(["/bin/bash", "-lc", reexecCmd], {
      timeoutMs: (REEXEC_TIMEOUT_SEC + 10) * 1000,
    });
  } finally {
    // Restore original submitted computations.json and clean up temp dir.
    await exec.writeFile(computationsPath, submittedText).catch(() => undefined);
    await exec.exec(["/bin/bash", "-lc", `rm -rf "${tmpDir}"`]).catch(() => undefined);
  }

  if (reexecRes.exitCode !== 0) {
    return {
      ok: false,
      verified: {},
      scriptSource,
      errors: [
        `Re-executing ${scriptPath} failed (exitCode=${reexecRes.exitCode}): ${reexecRes.stderr.slice(0, 1000) || reexecRes.stdout.slice(0, 500)}`,
      ],
    };
  }

  const reexecParsed = parseComputationsPayload(reexecRes.stdout);
  if (reexecParsed.errors.length) {
    return {
      ok: false,
      verified: {},
      scriptSource,
      errors: [`Re-executed output invalid: ${reexecParsed.errors.join("; ")}`],
    };
  }

  const reexecMap = new Map<string, SandboxComputationRecord>();
  for (const item of reexecParsed.items) reexecMap.set(item.id, item);

  const errors: string[] = [];
  const verified: Record<string, SandboxComputationRecord> = {};
  for (const [id, submitted] of submittedMap.entries()) {
    const rerun = reexecMap.get(id);
    if (!rerun) {
      errors.push(`Re-execution of ${scriptPath} did not produce computation "${id}"`);
      continue;
    }
    if (!numbersMatch(submitted.value, rerun.value)) {
      errors.push(`Computation "${id}" mismatch: submitted ${submitted.value} ${submitted.unit}, re-execution produced ${rerun.value} ${rerun.unit}`);
      continue;
    }
    if (submitted.unit !== rerun.unit) {
      errors.push(`Computation "${id}" unit mismatch: submitted "${submitted.unit}", re-execution produced "${rerun.unit}"`);
      continue;
    }
    verified[id] = submitted;
  }

  return { ok: errors.length === 0, verified, scriptSource, errors };
}
