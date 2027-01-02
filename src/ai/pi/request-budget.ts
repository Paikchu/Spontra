import type { AssistantMessage, Context, Models } from "@earendil-works/pi-ai";
import { estimateContextTokens, estimateTextTokens } from "@earendil-works/pi-ai/utils/estimate";

const MIN_COMPLETION_TOKENS = 256;
const OUTPUT_HEADROOM_TOKENS = 512;

type RequestSettlement = ((message: Pick<AssistantMessage, "usage" | "stopReason">) => void) & {
  /** Scoped to one physical attempt. Never called on rejection or a transport failure. */
  onAccepted?: () => void;
};
export type ProviderRequestGate = (estimate: number, reserveAfter?: number) => Promise<RequestSettlement>;

export type MeterStatus = {
  spent: number;
  calls: number;
  last: number;
  remainingCalls: number | null;
  ratio: number;
};

export function readMeterStatus(sql: SqlStorage, operation: string, limit: number): MeterStatus {
  const usage = sql.exec<{ spent: number; calls: number; last: number | null }>(
    `SELECT COALESCE(SUM(COALESCE(input+output,reserved)),0) AS spent, COUNT(*) AS calls,
       (SELECT reserved FROM pi_request_meter WHERE operation_id=? ORDER BY id DESC LIMIT 1) AS last
       FROM pi_request_meter WHERE operation_id=?`,
    operation,
    operation,
  ).toArray()[0];
  const spent = Math.max(0, Number(usage?.spent ?? 0));
  const last = Math.max(0, Number(usage?.last ?? 0));
  const ratio = limit > 0 ? spent / limit : 0;
  const remainingCalls = last > 0 ? Math.floor((limit - spent) / last) : null;
  return { spent, calls: Math.max(0, Number(usage?.calls ?? 0)), last, remainingCalls, ratio };
}

export function researchBudgetNotice(sql: SqlStorage, operation: string, limit: number): string | undefined {
  const status = readMeterStatus(sql, operation, limit);
  if (status.spent <= 0) return undefined;
  const callsLabel = status.remainingCalls !== null ? `约 ${Math.max(0, status.remainingCalls)} 次` : "极少";
  if ((status.remainingCalls !== null && status.remainingCalls <= 4) || status.ratio >= 0.8) {
    return `【强制收束】Token 预算仅剩${callsLabel}模型调用，请立即停止一切新检索、读文件和计算，基于现有证据立刻将完整中文 Markdown 报告写入 /workspace/out/report.md。`;
  }
  if ((status.remainingCalls !== null && status.remainingCalls <= 10) || status.ratio >= 0.65) {
    return `Token 预算剩余${callsLabel}调用，请尽快完成剩余关键核实，更新研究计划状态并着手撰写 /workspace/out/report.md。`;
  }
  return undefined;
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
    const settlements: Array<(msg: Pick<AssistantMessage, "usage" | "stopReason">) => void> = [];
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
        settlements.push(settle);
        const response = await send(request, init);
        if (response.ok) settle.onAccepted?.();
        return response;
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
