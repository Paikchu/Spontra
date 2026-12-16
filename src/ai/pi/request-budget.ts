import type { AssistantMessage, Models } from "@earendil-works/pi-ai";
import { estimateContextTokens, estimateTextTokens } from "@earendil-works/pi-ai/utils/estimate";

const MIN_COMPLETION_TOKENS = 256;
const OUTPUT_HEADROOM_TOKENS = 512;

export type ProviderRequestGate = (estimate: number) => Promise<(message: Pick<AssistantMessage, "usage" | "stopReason">) => void>;
export const DEFAULT_REQUEST_TOKEN_LIMIT = 16_000_000;

/** Same accounting as reserveRequest, including cached input and unsettled
 * reservations. The latest request size is an estimate, never an authorization. */
export function filingBudgetNotice(sql: SqlStorage, operation: string, limit: number): string | undefined {
  const usage = sql.exec<{spent:number; last:number|null}>(
    `SELECT COALESCE(SUM(COALESCE(input+output,reserved)),0) AS spent,
       (SELECT reserved FROM pi_request_meter WHERE operation_id=? ORDER BY id DESC LIMIT 1) AS last
       FROM pi_request_meter WHERE operation_id=?`, operation, operation,
  ).toArray()[0];
  if (!usage?.last || usage.last <= 0) return;
  const remaining = Math.floor((limit - usage.spent) / usage.last);
  // Long inputs can exhaust the budget well before the turn cap. Keep room
  // for verification, mobile preview and independent revision.
  if (remaining > 12) {
    if (remaining > 45 || usage.spent < limit * 0.35) return;
    const step = remaining <= 24 ? "Complete and verify the draft now. Resolve any concrete review objections." :
      "Move from broad research to writing out/metrics.json, blocks and meta now. Use short targeted checks only.";
    return "At the latest request size about " + remaining + " calls remain. " + step;
  }
  if (remaining <= 3) return "The token budget is nearly exhausted. If verification, preview and visual review are clean, finish immediately. Avoid further file reads or cosmetic edits. Do not skip required checks.";
  return `The current context leaves about ${remaining} model requests in the token budget. Stop exploring. Complete the report, verify, preview, inspect the screenshots and finish. Fix blocking issues only.`;
}

// Reserve at the HTTP boundary, including SDK retries and background compaction.
// A request with no reported usage keeps its reservation rather than becoming free,
// while internal SDK retries release earlier unsettled attempts before applying final usage.
export function installProviderRequestGate(models: Models, resolve: (sessionId: string | undefined) => Promise<ProviderRequestGate>) {
  const stream = models.streamSimple.bind(models);
  models.streamSimple = (model, context, options) => {
    const send = options?.fetch ?? globalThis.fetch;
    const estimate = estimateContextTokens(context.messages);
    const input = Math.ceil(
      estimate.tokens + (estimate.lastUsageIndex === null
        ? estimateTextTokens(JSON.stringify([context.systemPrompt, context.tools]))
        : 0),
    );
    const remainingWindow = model.contextWindow - input - OUTPUT_HEADROOM_TOKENS;
    const desiredMax = Math.min(options?.maxTokens ?? model.maxTokens, model.maxTokens, 16384);
    const maxTokens = remainingWindow >= MIN_COMPLETION_TOKENS
      ? Math.max(MIN_COMPLETION_TOKENS, Math.min(desiredMax, remainingWindow))
      : 0;
    const settlements: Array<(msg: Pick<AssistantMessage, "usage" | "stopReason">) => void> = [];
    const result = stream(model, context, {
      ...options,
      maxTokens: Math.max(MIN_COMPLETION_TOKENS, maxTokens),
      transport: "sse",
      fetch: async (request, init) => {
        if (maxTokens < MIN_COMPLETION_TOKENS) {
          throw new Error(
            `Context window exhausted: estimated input (${input}) exceeds safe limit for ${model.id} (${model.contextWindow})`,
          );
        }
        const gate = await resolve(options?.sessionId);
        const settle = await gate(input + maxTokens);
        settlements.push(settle);
        return send(request, init);
      },
    });
    const zeroUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } as AssistantMessage["usage"];
    void result.result()
      .then((message) => {
        for (let i = 0; i < settlements.length - 1; i += 1) {
          settlements[i]?.({ stopReason: "retry_superseded" as AssistantMessage["stopReason"], usage: zeroUsage });
        }
        settlements.at(-1)?.(message);
      })
      .catch((error) => {
        const lastIdx = settlements.length - 1;
        for (let i = 0; i < lastIdx; i += 1) {
          settlements[i]?.({ stopReason: "retry_superseded" as AssistantMessage["stopReason"], usage: zeroUsage });
        }
        if (lastIdx >= 0) {
          settlements[lastIdx]?.({ stopReason: "error", usage: zeroUsage });
        }
        console.warn("pi-meter", String(error));
      });
    return result;
  };
}

export function initializeRequestMeter(sql: SqlStorage) {
  sql.exec("CREATE TABLE IF NOT EXISTS pi_request_meter (id INTEGER PRIMARY KEY, operation_id TEXT, attempt TEXT, at INTEGER, reserved INTEGER, input INTEGER, cached INTEGER, output INTEGER, reason TEXT)");
}

export function reserveRequest(sql: SqlStorage, op: string, attempt: string, estimate: number, limit: number) {
  if (!Number.isSafeInteger(estimate) || estimate <= 0 || !Number.isSafeInteger(limit) || limit <= 0) return null;
  const id = sql.exec<{id:number}>(
    "INSERT INTO pi_request_meter(operation_id,attempt,at,reserved) SELECT ?,?,?,? WHERE (SELECT COALESCE(SUM(COALESCE(input+output,reserved)),0) FROM pi_request_meter WHERE operation_id=?)+?<=? RETURNING id",
    op, attempt, Date.now(), estimate, op, estimate, limit,
  ).toArray()[0]?.id;
  if (!id) return null;
  return (message: Pick<AssistantMessage,"usage"|"stopReason">) => {
    if (String(message.stopReason) === "retry_superseded") {
      sql.exec(
        "UPDATE pi_request_meter SET input=0,cached=0,output=0,reason='retry_superseded' WHERE id=? AND reason IS NULL",
        id,
      );
      return;
    }
    const u = message.usage;
    const input = (u?.input ?? 0) + (u?.cacheRead ?? 0) + (u?.cacheWrite ?? 0);
    const output = u?.output ?? 0;
    sql.exec("UPDATE pi_request_meter SET input=?,cached=?,output=?,reason=? WHERE id=? AND reason IS NULL",
      input+output ? input : null, u?.cacheRead ?? 0, input+output ? output : null, message.stopReason, id);
  };
}
