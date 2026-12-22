import type { UserRiskGuardrail } from "./contract.ts";

export type GuardrailRow = {
  rule_id: string;
  kind: UserRiskGuardrail["kind"];
  ticker: string | null;
  label: string;
  threshold: number;
  unit: UserRiskGuardrail["unit"];
  enabled: number;
  last_state: "ok" | "breached";
  last_observed_value: number | null;
  last_triggered_at: string | null;
  updated_at: string;
};

/**
 * SQLite persistence adapter for `UserAgent` guardrails and event cooldowns.
 * Reads existing `user_risk_guardrails` and `user_event_cooldowns` tables directly on cold boot.
 */
export class UserAgentStore {
  constructor(private readonly db: () => SqlStorage) {}

  listGuardrails(): UserRiskGuardrail[] {
    return this.db()
      .exec<GuardrailRow>("SELECT * FROM user_risk_guardrails ORDER BY updated_at DESC")
      .toArray()
      .map((row) => ({
        ruleId: row.rule_id,
        kind: row.kind,
        ticker: row.ticker ?? null,
        label: row.label,
        threshold: row.threshold,
        unit: row.unit,
        enabled: Boolean(row.enabled),
        lastState: row.last_state,
        lastObservedValue: row.last_observed_value ?? null,
        lastTriggeredAt: row.last_triggered_at ?? null,
        updatedAt: row.updated_at,
      }));
  }

  upsertGuardrail(rule: UserRiskGuardrail): void {
    this.db().exec(
      `INSERT INTO user_risk_guardrails (
        rule_id, kind, ticker, label, threshold, unit, enabled,
        last_state, last_observed_value, last_triggered_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(rule_id) DO UPDATE SET
        kind = excluded.kind,
        ticker = excluded.ticker,
        label = excluded.label,
        threshold = excluded.threshold,
        unit = excluded.unit,
        enabled = excluded.enabled,
        last_state = excluded.last_state,
        last_observed_value = excluded.last_observed_value,
        last_triggered_at = excluded.last_triggered_at,
        updated_at = excluded.updated_at`,
      rule.ruleId,
      rule.kind,
      rule.ticker,
      rule.label,
      rule.threshold,
      rule.unit,
      rule.enabled ? 1 : 0,
      rule.lastState,
      rule.lastObservedValue,
      rule.lastTriggeredAt,
      rule.updatedAt,
    );
  }

  deleteGuardrail(ruleId: string): boolean {
    const existing = this.db()
      .exec<{ rule_id: string }>("SELECT rule_id FROM user_risk_guardrails WHERE rule_id = ?", ruleId)
      .toArray()[0];
    if (!existing) return false;
    this.db().exec("DELETE FROM user_risk_guardrails WHERE rule_id = ?", ruleId);
    return true;
  }

  hasCooldownRecord(eventKey: string): boolean {
    const row = this.db()
      .exec<{ event_key: string }>(
        "SELECT event_key FROM user_event_cooldowns WHERE event_key = ?",
        eventKey,
      )
      .toArray()[0];
    return Boolean(row);
  }

  isOnCooldown(eventKey: string, cooldownMs: number, nowMs = Date.now()): boolean {
    const row = this.db()
      .exec<{ last_fired_at: string }>(
        "SELECT last_fired_at FROM user_event_cooldowns WHERE event_key = ?",
        eventKey,
      )
      .toArray()[0];
    if (!row) return false;
    const prevMs = Date.parse(row.last_fired_at);
    return Number.isFinite(prevMs) && nowMs - prevMs < cooldownMs;
  }

  markCooldown(eventKey: string, category: string, nowIso = new Date().toISOString()): void {
    this.db().exec(
      `INSERT INTO user_event_cooldowns (event_key, category, last_fired_at)
       VALUES (?, ?, ?)
       ON CONFLICT(event_key) DO UPDATE SET category = excluded.category, last_fired_at = excluded.last_fired_at`,
      eventKey,
      category,
      nowIso,
    );
  }
}
