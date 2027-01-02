import type { AssistantMessage, Context, Models } from "@earendil-works/pi-ai";
import { estimateContextTokens, estimateTextTokens } from "@earendil-works/pi-ai/utils/estimate";

const MIN_COMPLETION_TOKENS = 256;
const OUTPUT_HEADROOM_TOKENS = 512;

export type MeterBillingState = "known" | "unbilled_preflight" | "unknown_reserved";

export type ProviderRequestSettlement = Pick<AssistantMessage, "usage" | "stopReason"> & {
  billingState?: MeterBillingState;
};

type SettleRequest = ((message: ProviderRequestSettlement) => void) & {
  /** Scoped to one physical attempt. Never called on rejection or a transport failure. */
  onAccepted?: () => void;
};

export type ProviderRequestGate = (estimate: number, reserveAfter?: number) => Promise<SettleRequest>;

export type MeterStatus = {
  spent: number;
  calls: number;
  last: number;
  remainingCalls: number | null;
  ratio: number;
  unknownUsageCalls: number;
};

export function readMeterStatus(sql: SqlStorage, operation: string, limit: number): MeterStatus {
  let usage: { spent: number; calls: number; last: number | null; unknown_calls?: number } | undefined;
  try {
    usage = sql.exec<{ spent: number; calls: number; last: number | null; unknown_calls: number }>(
      `SELECT COALESCE(SUM(COALESCE(input+output,reserved)),0) AS spent, COUNT(*) AS calls,
         SUM(CASE WHEN billing_state = 'unknown_reserved' THEN 1 ELSE 0 END) AS unknown_calls,
         (SELECT reserved FROM pi_request_meter WHERE operation_id=? ORDER BY id DESC LIMIT 1) AS last
         FROM pi_request_meter WHERE operation_id=?`,
      operation,
      operation,
    ).toArray()[0];
  } catch {
    usage = sql.exec<{ spent: number; calls: number; last: number | null }>(
      `SELECT COALESCE(SUM(COALESCE(input+output,reserved)),0) AS spent, COUNT(*) AS calls,
         (SELECT reserved FROM pi_request_meter WHERE operation_id=? ORDER BY id DESC LIMIT 1) AS last
         FROM pi_request_meter WHERE operation_id=?`,
      operation,
      operation,
    ).toArray()[0];
  }
  const spent = Math.max(0, Number(usage?.spent ?? 0));
  const last = Math.max(0, Number(usage?.last ?? 0));
  const ratio = limit > 0 ? spent / limit : 0;
  const remainingCalls = last > 0 ? Math.floor((limit - spent) / last) : null;
  return {
    spent,
    calls: Math.max(0, Number(usage?.calls ?? 0)),
    last,
    remainingCalls,
    ratio,
    unknownUsageCalls: Math.max(0, Number(usage?.unknown_calls ?? 0)),
  };
}

export function estimateRequestInput(context: Context): number {
  const estimate = estimateContextTokens(context.messages);
  return Math.ceil(
    estimate.tokens + (estimate.lastUsageIndex === null
      ? estimateTextTokens(JSON.stringify([context.systemPrompt, context.tools]))
      : 0),
  );
}

export type RequestBudgetPolicy = {
  maxOutputTokens: number;
  reserveAfter?: number;
  toolChoice?: "none";
};

export function installProviderRequestGate(
  models: Models,
  resolve: (sessionId: string | undefined) => Promise<ProviderRequestGate>,
  maxOutputTokens: () => number = () => 16384,
  requestPolicy?: (input: number) => RequestBudgetPolicy | undefined,
) {
  const stream = models.streamSimple.bind(models);
  models.streamSimple = (model, context, options) => {
    const send = options?.fetch ?? globalThis.fetch;
    const input = estimateRequestInput(context);
    const policy = requestPolicy?.(input);
    const remainingWindow = model.contextWindow - input - OUTPUT_HEADROOM_TOKENS;
    const desiredMax = Math.min(options?.maxTokens ?? model.maxTokens, model.maxTokens, policy?.maxOutputTokens ?? maxOutputTokens());
    const available = Math.min(desiredMax, remainingWindow);
    const maxTokens = remainingWindow >= MIN_COMPLETION_TOKENS && (!policy || available >= MIN_COMPLETION_TOKENS)
      ? Math.max(MIN_COMPLETION_TOKENS, available) : 0;
    const settlements: Array<{ settle: (msg: ProviderRequestSettlement) => void; preflightRejected: boolean }> = [];
    const result = stream(model, context, {
      ...options,
      maxTokens: Math.max(MIN_COMPLETION_TOKENS, maxTokens),
      transport: "sse",
      ...(policy?.toolChoice ? { toolChoice: policy.toolChoice } : {}),
      fetch: async (request, init) => {
        if (policy && desiredMax < MIN_COMPLETION_TOKENS) {
          throw new Error("已无足够 Token 预算生成完整结论");
        }
        if (maxTokens < MIN_COMPLETION_TOKENS) {
          throw new Error(
            `Context window exhausted: estimated input (${input}) exceeds safe limit for ${model.id} (${model.contextWindow})`,
          );
        }
        const gate = await resolve(options?.sessionId);
        const settle = await gate(input + maxTokens, policy?.reserveAfter);
        const entry = { settle, preflightRejected: false };
        settlements.push(entry);
        const response = await send(request, init);
        if (response.ok) settle.onAccepted?.();
        // Explicit client-side / auth / validation 4xx rejections did not bill generation tokens.
        if ([400, 401, 403, 404, 422].includes(response.status)) {
          entry.preflightRejected = true;
        }
        return response;
      },
    });
    const zeroUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } as AssistantMessage["usage"];
    void result.result()
      .then((message) => {
        for (let i = 0; i < settlements.length - 1; i += 1) {
          settlements[i]?.settle({
            stopReason: "retry_superseded" as AssistantMessage["stopReason"],
            usage: zeroUsage,
            billingState: "unbilled_preflight",
          });
        }
        const last = settlements.at(-1);
        last?.settle({
          ...message,
          ...(last.preflightRejected ? { billingState: "unbilled_preflight" as const } : {}),
        });
      })
      .catch((error) => {
        const lastIdx = settlements.length - 1;
        for (let i = 0; i < lastIdx; i += 1) {
          settlements[i]?.settle({
            stopReason: "retry_superseded" as AssistantMessage["stopReason"],
            usage: zeroUsage,
            billingState: "unbilled_preflight",
          });
        }
        if (lastIdx >= 0) {
          const last = settlements[lastIdx]!;
          last.settle({
            stopReason: "error",
            usage: zeroUsage,
            billingState: last.preflightRejected ? "unbilled_preflight" : "unknown_reserved",
          });
        }
        console.warn("pi-meter", String(error));
      });
    return result;
  };
}

export function initializeRequestMeter(sql: SqlStorage) {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS pi_request_meter (id INTEGER PRIMARY KEY, operation_id TEXT, attempt TEXT, at INTEGER, reserved INTEGER, input INTEGER, cached INTEGER, output INTEGER, reason TEXT, billing_state TEXT DEFAULT 'known')",
  );
  try {
    sql.exec("ALTER TABLE pi_request_meter ADD COLUMN billing_state TEXT DEFAULT 'known'");
  } catch {
    // Column already exists on migrated Durable Objects.
  }
  sql.exec(
    "CREATE INDEX IF NOT EXISTS pi_request_meter_op_id_idx ON pi_request_meter(operation_id, id DESC, input, output, reserved)",
  );
  sql.exec("CREATE INDEX IF NOT EXISTS pi_request_meter_at_idx ON pi_request_meter(at)");
}

export function reserveRequest(sql: SqlStorage, op: string, attempt: string, estimate: number, limit: number, maxRequests?: number) {
  if (!Number.isSafeInteger(estimate) || estimate <= 0 || !Number.isSafeInteger(limit) || limit <= 0) return null;
  if (maxRequests !== undefined && (!Number.isSafeInteger(maxRequests) || maxRequests <= 0)) return null;
  // Count physical attempts in the same atomic reservation as tokens, even if a
  // provider SDK retries within one logical turn or a superseded attempt has no usage.
  const id = sql.exec<{id:number}>(
    "INSERT INTO pi_request_meter(operation_id,attempt,at,reserved) SELECT ?,?,?,? WHERE (SELECT COALESCE(SUM(COALESCE(input+output,reserved)),0)+?<=? AND (? IS NULL OR COUNT(*)<?) FROM pi_request_meter WHERE operation_id=?) RETURNING id",
    op, attempt, Date.now(), estimate, estimate, limit, maxRequests ?? null, maxRequests ?? null, op,
  ).toArray()[0]?.id;
  if (!id) return null;
  const updateRow = (
    input: number | null,
    cached: number,
    output: number | null,
    reason: string,
    billingState: MeterBillingState,
  ) => {
    try {
      sql.exec(
        "UPDATE pi_request_meter SET input=?,cached=?,output=?,reason=?,billing_state=? WHERE id=? AND reason IS NULL",
        input,
        cached,
        output,
        reason,
        billingState,
        id,
      );
    } catch {
      sql.exec(
        "UPDATE pi_request_meter SET input=?,cached=?,output=?,reason=? WHERE id=? AND reason IS NULL",
        input,
        cached,
        output,
        reason,
        id,
      );
    }
  };
  return (message: ProviderRequestSettlement) => {
    if (String(message.stopReason) === "retry_superseded") {
      updateRow(0, 0, 0, "retry_superseded", "unbilled_preflight");
      return;
    }
    const u = message.usage;
    const input = (u?.input ?? 0) + (u?.cacheRead ?? 0) + (u?.cacheWrite ?? 0);
    const output = u?.output ?? 0;
    if (input + output > 0) {
      updateRow(input, u?.cacheRead ?? 0, output, String(message.stopReason), "known");
      return;
    }
    if (message.billingState === "unbilled_preflight") {
      updateRow(0, 0, 0, String(message.stopReason), "unbilled_preflight");
      return;
    }
    // Unknown mid-stream error/abort: preserve conservative reserved estimate instead of zeroing out.
    updateRow(null, u?.cacheRead ?? 0, null, String(message.stopReason), "unknown_reserved");
  };
}
