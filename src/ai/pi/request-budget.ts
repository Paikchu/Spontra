import type { AssistantMessage, Models } from "@earendil-works/pi-ai";
import { estimateContextTokens, estimateTextTokens } from "@earendil-works/pi-ai/utils/estimate";

export type ProviderRequestGate = (estimate: number) => Promise<(message: AssistantMessage) => void>;

// Reserve at the HTTP boundary, including SDK retries and background compaction.
// A request with no reported usage keeps its reservation rather than becoming free.
export function installProviderRequestGate(models: Models, resolve: (sessionId: string | undefined) => Promise<ProviderRequestGate>) {
  const stream = models.streamSimple.bind(models);
  models.streamSimple = (model, context, options) => {
    const send = options?.fetch ?? globalThis.fetch;
    const estimate = estimateContextTokens(context.messages);
    const input = estimate.tokens + (estimate.lastUsageIndex === null
      ? estimateTextTokens(JSON.stringify([context.systemPrompt, context.tools])) : 0);
    const maxTokens = Math.max(1, Math.min(options?.maxTokens ?? model.maxTokens, model.maxTokens, 16384, model.contextWindow - input - 2048));
    let settle: ((msg: AssistantMessage) => void) | undefined;
    const result = stream(model, context, {
      ...options,
      maxTokens,
      transport: "sse",
      fetch: async (request, init) => {
        const gate = await resolve(options?.sessionId);
        settle = await gate(Math.ceil(input) + maxTokens);
        return send(request, init);
      },
    });
    void result.result().then(message => settle?.(message)).catch(error => console.warn("pi-meter", String(error)));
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
    const u = message.usage;
    const input = (u?.input ?? 0) + (u?.cacheRead ?? 0) + (u?.cacheWrite ?? 0);
    const output = u?.output ?? 0;
    sql.exec("UPDATE pi_request_meter SET input=?,cached=?,output=?,reason=? WHERE id=? AND reason IS NULL",
      input+output ? input : null, u?.cacheRead ?? 0, input+output ? output : null, message.stopReason, id);
  };
}
