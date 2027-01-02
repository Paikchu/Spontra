import type { MacroValuationPack } from "../../../foundation/macro/index.ts";
import type { UserRiskGuardrail } from "./contract.ts";
import type { UserAgentStore } from "./store.ts";

export type GuardrailEvalResult = {
  ruleId: string;
  nextState: "ok" | "breached";
  observedValue: number | null;
  newlyBreached: boolean;
  detail: string;
};

export type GuardrailUpdatePlan = {
  updatedRules: UserRiskGuardrail[];
  newlyBreached: Array<{ rule: UserRiskGuardrail; detail: string }>;
  cooldownKeys: string[];
};

/** Pure read-only guardrail planner: never mutates SQLite or caller objects. */
export function planGuardrailUpdates(
  store: UserAgentStore,
  guardrails: UserRiskGuardrail[],
  evaluations: GuardrailEvalResult[],
  cooldownMs: number,
  nowIso: string,
): GuardrailUpdatePlan {
  const updatedRules: UserRiskGuardrail[] = [];
  const newlyBreached: Array<{ rule: UserRiskGuardrail; detail: string }> = [];
  const cooldownKeys: string[] = [];
  const seenCooldown = new Set<string>();
  for (const ev of evaluations) {
    const source = guardrails.find((g) => g.ruleId === ev.ruleId);
    if (!source) continue;
    const rule: UserRiskGuardrail = { ...source };
    rule.lastState = ev.nextState;
    rule.lastObservedValue = ev.observedValue;
    if (ev.newlyBreached) {
      rule.lastTriggeredAt = nowIso;
      const key = `guardrail:${rule.ruleId}`;
      if (!seenCooldown.has(key) && !store.isOnCooldown(key, cooldownMs)) {
        seenCooldown.add(key);
        newlyBreached.push({ rule, detail: ev.detail });
        cooldownKeys.push(key);
      }
    }
    rule.updatedAt = nowIso;
    updatedRules.push(rule);
  }
  return { updatedRules, newlyBreached, cooldownKeys };
}

/** Commit planned guardrail updates and cooldowns (call inside a SQLite transaction). */
export function commitGuardrailUpdates(
  store: UserAgentStore,
  plan: GuardrailUpdatePlan,
  nowIso: string,
): void {
  for (const key of plan.cooldownKeys) {
    store.markCooldown(key, "guardrail_breach", nowIso);
  }
  for (const rule of plan.updatedRules) {
    store.upsertGuardrail(rule);
  }
}

export function evaluateAndPersistGuardrails(
  store: UserAgentStore,
  guardrails: UserRiskGuardrail[],
  evaluations: GuardrailEvalResult[],
  cooldownMs: number,
  nowIso: string,
): Array<{ rule: UserRiskGuardrail; detail: string }> {
  const plan = planGuardrailUpdates(store, guardrails, evaluations, cooldownMs, nowIso);
  commitGuardrailUpdates(store, plan, nowIso);
  return plan.newlyBreached;
}

export async function loadPersonalizedMacroContext(
  db: D1Database | undefined,
): Promise<{
  snapshotId: string;
  asOf: string;
  valuationPack: MacroValuationPack;
  yieldCurveAnalysis: ReturnType<typeof import("../../../foundation/macro/index.ts").hydrateMacroSignalsFromSnapshot>["yieldCurveAnalysis"];
  signals: ReturnType<typeof import("../../../foundation/macro/index.ts").hydrateMacroSignalsFromSnapshot>["signals"];
} | null> {
  if (!db) return null;
  const {
    hydrateMacroSignalsFromSnapshot,
    hydrateMacroValuationPack,
    readLatestMacroSnapshotRecord,
  } = await import("../../../foundation/macro/index.ts");
  const macroSnap = await readLatestMacroSnapshotRecord(db).catch(() => null);
  if (!macroSnap) return null;
  const valuationPack = hydrateMacroValuationPack({
    pack: macroSnap.valuationPack,
    summary: macroSnap.summary,
    asOf: macroSnap.asOf,
  });
  const hydrated = hydrateMacroSignalsFromSnapshot({
    asOf: macroSnap.asOf,
    summary: macroSnap.summary,
    valuationPack,
  });
  return {
    snapshotId: macroSnap.snapshotId,
    asOf: macroSnap.asOf,
    valuationPack,
    yieldCurveAnalysis: hydrated.yieldCurveAnalysis,
    signals: hydrated.signals,
  };
}
