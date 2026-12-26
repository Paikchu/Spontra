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

/**
 * Evaluates a batch of guardrail results, persists updated states, and returns only rules
 * that newly breached outside their cooldown window. Shared by both macro and portfolio paths.
 */
export function evaluateAndPersistGuardrails(
  store: UserAgentStore,
  guardrails: UserRiskGuardrail[],
  evaluations: GuardrailEvalResult[],
  cooldownMs: number,
  nowIso: string,
): Array<{ rule: UserRiskGuardrail; detail: string }> {
  const newlyBreached: Array<{ rule: UserRiskGuardrail; detail: string }> = [];
  for (const ev of evaluations) {
    const rule = guardrails.find((g) => g.ruleId === ev.ruleId);
    if (!rule) continue;
    rule.lastState = ev.nextState;
    rule.lastObservedValue = ev.observedValue;
    if (ev.newlyBreached) {
      rule.lastTriggeredAt = nowIso;
      const key = `guardrail:${rule.ruleId}`;
      if (!store.isOnCooldown(key, cooldownMs)) {
        newlyBreached.push({ rule, detail: ev.detail });
        store.markCooldown(key, "guardrail_breach", nowIso);
      }
    }
    rule.updatedAt = nowIso;
    store.upsertGuardrail(rule);
  }
  return newlyBreached;
}

/** Loads the latest macro snapshot and hydrates its valuation pack & signals for personalized responses. */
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
