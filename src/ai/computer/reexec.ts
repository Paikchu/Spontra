import {
  WORKSPACE_IN,
  WORKSPACE_OUT,
  type ComputerWorkspaceLike,
  type WorkspaceComputationInput,
  type WorkspaceComputationRecord,
  type WorkspaceComputationVerification,
} from "./contract.ts";
import { pathExists, readWorkspaceTextOptional, writeWorkspaceFile } from "./fs-helpers.ts";

const REEXEC_TIMEOUT_MS = 30_000;

function numbersMatch(a: number, b: number): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  const scale = Math.max(1, Math.abs(a), Math.abs(b));
  return Math.abs(a - b) <= Math.max(1e-12, scale * 1e-9);
}

function parseComputationsValue(
  rawValue: unknown,
  originLabel: string,
  defaultScriptPath = "out/calc.js",
): { items: WorkspaceComputationRecord[]; errors: string[] } {
  const rawList = Array.isArray(rawValue)
    ? rawValue
    : rawValue && typeof rawValue === "object" && Array.isArray((rawValue as { computations?: unknown }).computations)
      ? (rawValue as { computations: unknown[] }).computations
      : null;
  if (!rawList) {
    return { items: [], errors: [`${originLabel} must be an array or { computations: [...] }`] };
  }

  const items: WorkspaceComputationRecord[] = [];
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

    const inputs: WorkspaceComputationInput[] = [];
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
        scriptPath: typeof rec.scriptPath === "string" && rec.scriptPath.trim() ? rec.scriptPath.trim() : defaultScriptPath,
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
 * Re-executes `/workspace/out/calc.js` (or `/workspace/out/calc.mjs` legacy fallback) on the hidden
 * read-only, network-disabled `"reexec"` CodemodeBackend and verifies every computed metric deterministically.
 */
export async function verifyWorkspaceComputations(
  workspace: ComputerWorkspaceLike,
  options: {
    requiredComputedIds?: readonly string[];
    validSourceRefs: ReadonlySet<string>;
    scriptPath?: string;
    computationsPath?: string;
    persistVerified?: boolean;
  },
): Promise<WorkspaceComputationVerification> {
  const hasCalcJs = await pathExists(workspace.fs, `${WORKSPACE_OUT}/calc.js`);
  const hasCalcMjs = !hasCalcJs && (await pathExists(workspace.fs, `${WORKSPACE_OUT}/calc.mjs`));
  const scriptPath = options.scriptPath ?? (hasCalcMjs ? `${WORKSPACE_OUT}/calc.mjs` : `${WORKSPACE_OUT}/calc.js`);
  const defaultScriptRel = scriptPath.startsWith("/workspace/") ? scriptPath.slice("/workspace/".length) : scriptPath;
  const computationsPath = options.computationsPath ?? `${WORKSPACE_OUT}/computations.json`;
  const required = [...new Set(options.requiredComputedIds ?? [])];

  const [scriptSource, submittedText] = await Promise.all([
    readWorkspaceTextOptional(workspace.fs, scriptPath),
    readWorkspaceTextOptional(workspace.fs, computationsPath),
  ]);

  if (scriptSource === null && submittedText === null && required.length === 0) {
    return { ok: true, verified: {}, scriptSource: "", errors: [] };
  }

  const errors: string[] = [];
  if (!scriptSource || !scriptSource.trim()) {
    errors.push(
      `Missing ${scriptPath}. Write an async default-exported ESM module at ${scriptPath} for all derived/computed values.`,
    );
    return { ok: false, verified: {}, scriptSource: scriptSource ?? "", errors };
  }

  let submittedItems: WorkspaceComputationRecord[] = [];
  if (submittedText !== null) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(submittedText);
    } catch (err) {
      errors.push(`out/computations.json is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, verified: {}, scriptSource, errors };
    }
    const parsedSub = parseComputationsValue(parsedJson, "out/computations.json", defaultScriptRel);
    errors.push(...parsedSub.errors);
    submittedItems = parsedSub.items;
    if (errors.length) {
      return { ok: false, verified: {}, scriptSource, errors };
    }
  }

  const execHandle = await workspace.runtime.exec(scriptSource, {
    backend: "reexec",
    encoding: "utf8",
    input: { inDir: WORKSPACE_IN, outDir: WORKSPACE_OUT },
    timeoutMs: REEXEC_TIMEOUT_MS,
  });
  const execRes = await execHandle.result();
  const stdoutText = typeof execRes.stdout === "string" ? execRes.stdout : new TextDecoder().decode(execRes.stdout);
  const stderrText = typeof execRes.stderr === "string" ? execRes.stderr : new TextDecoder().decode(execRes.stderr);
  if (execRes.status !== "completed" || execRes.exitCode !== 0) {
    const detail = stderrText.trim() || stdoutText.trim() || `status=${execRes.status}, exit=${execRes.exitCode}`;
    return {
      ok: false,
      verified: {},
      scriptSource,
      errors: [`Deterministic re-execution of ${scriptPath} failed: ${detail.slice(0, 800)}`],
    };
  }

  const parsedExec = parseComputationsValue(execRes.value, `${scriptPath} return value`, defaultScriptRel);
  errors.push(...parsedExec.errors);
  if (errors.length) {
    return { ok: false, verified: {}, scriptSource, errors };
  }

  const verified: Record<string, WorkspaceComputationRecord> = {};
  for (const item of parsedExec.items) {
    if (verified[item.id]) {
      errors.push(`Duplicate computation id "${item.id}" returned by ${scriptPath}`);
      continue;
    }
    verified[item.id] = item;
  }

  for (const item of Object.values(verified)) {
    for (const inp of item.inputs) {
      if (!options.validSourceRefs.has(inp.ref) && !verified[inp.ref]) {
        errors.push(`Computation "${item.id}" references unknown input ref "${inp.ref}" (not in sources.json or verified computations)`);
      }
    }
  }

  // Detect circular computation dependencies (A -> B -> A or self-cycles).
  const visitState = new Map<string, "visiting" | "visited">();
  const detectCycle = (id: string, trail: string[]): boolean => {
    const state = visitState.get(id);
    if (state === "visiting") {
      errors.push(`Circular dependency detected among computations: ${[...trail, id].join(" -> ")}`);
      return true;
    }
    if (state === "visited") return false;
    visitState.set(id, "visiting");
    for (const inp of verified[id]?.inputs ?? []) {
      if (verified[inp.ref] && detectCycle(inp.ref, [...trail, id])) {
        visitState.set(id, "visited");
        return true;
      }
    }
    visitState.set(id, "visited");
    return false;
  };
  for (const id of Object.keys(verified)) {
    if (!visitState.has(id)) detectCycle(id, []);
  }

  if (submittedText !== null) {
    const submittedById = new Map<string, WorkspaceComputationRecord>();
    for (const item of submittedItems) {
      if (submittedById.has(item.id)) {
        errors.push(`Duplicate computation id "${item.id}" in out/computations.json`);
      } else {
        submittedById.set(item.id, item);
      }
    }
    const execIds = new Set(Object.keys(verified));
    for (const id of execIds) {
      const sub = submittedById.get(id);
      if (!sub) {
        errors.push(`Submitted out/computations.json is missing computation "${id}" produced by ${scriptPath}`);
        continue;
      }
      const ex = verified[id]!;
      if (!numbersMatch(sub.value, ex.value)) {
        errors.push(`Re-execution mismatch for "${id}": submitted ${sub.value} vs ${scriptPath} result ${ex.value}`);
      }
      if (sub.unit !== ex.unit) {
        errors.push(`Re-execution unit mismatch for "${id}": submitted "${sub.unit}" vs ${scriptPath} result "${ex.unit}"`);
      }
      const subRefs = [...new Set(sub.inputs.map((i) => i.ref))].sort().join(",");
      const exRefs = [...new Set(ex.inputs.map((i) => i.ref))].sort().join(",");
      if (subRefs !== exRefs) {
        errors.push(`Re-execution input refs mismatch for "${id}": submitted [${subRefs}] vs ${scriptPath} [${exRefs}]`);
      }
    }
    for (const id of submittedById.keys()) {
      if (!execIds.has(id)) {
        errors.push(`Submitted out/computations.json contains "${id}" which was not produced by ${scriptPath}`);
      }
    }
  } else if (options.persistVerified && errors.length === 0) {
    await writeWorkspaceFile(
      workspace.fs,
      computationsPath,
      JSON.stringify(parsedExec.items, null, 2),
    );
  }

  for (const id of required) {
    if (!verified[id]) {
      errors.push(`Report cites <data data-origin="computed" data-ref="${id}"> which is missing from verified ${scriptPath} computations`);
    }
  }

  return {
    ok: errors.length === 0,
    verified,
    scriptSource,
    errors,
  };
}
