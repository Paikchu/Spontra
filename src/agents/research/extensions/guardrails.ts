import {
  defineExtension,
  hook,
  ToolTask,
  type Extension,
  type ToolExecutionResult,
  type ToolHookCall,
} from "@earendil-works/pi-durable";
import {
  DEFAULT_GUARDRAIL_CONFIG,
  evaluateAfterTool,
  evaluateBeforeTool,
  parseGuardrailState,
} from "../../../ai/pi/guardrails.ts";
import type { RunControlRow, StateRow } from "../runtime/state-store.ts";

const CHILD_MAX_CONSECUTIVE_ERRORS = 4;

export type GuardrailsExtensionHost = {
  readState: () => StateRow | undefined;
  readControl?: () => RunControlRow | undefined;
  db: () => SqlStorage;
  interrupt: (row: StateRow, reason: string) => Promise<void>;
  isRootConversation?: (conversationId: number) => boolean;
  /** Only trip the 6-consecutive-error circuit breaker when explicitly enabled (e.g. valuation). */
  enableErrorCircuit?: (row: StateRow) => boolean;
};

export function createResearchGuardrailsExtension(host: GuardrailsExtensionHost): Extension {
  const childConsecutiveErrors = new Map<number, number>();
  const readControl = () => (host.readControl ? host.readControl() : host.readState());

  return defineExtension({
    name: "spontra.research.guardrails",
    hooks: [
      hook(ToolTask, {
        beforeTool: async (call: ToolHookCall, api) => {
          if (call.parent) return undefined;
          const control = readControl();
          if (!control || control.stopped === 1) return { block: "任务已取消，停止工具调用。" };
          if (host.isRootConversation && !host.isRootConversation(api.conversationId)) {
            if ((childConsecutiveErrors.get(api.conversationId) ?? 0) >= CHILD_MAX_CONSECUTIVE_ERRORS) {
              return { block: "子研究工具连续失败，请基于已有材料直接返回精炼结论与数据缺口。" };
            }
            return undefined;
          }
          const guardrails = parseGuardrailState(control.guardrail_json);
          const verdict = evaluateBeforeTool(guardrails, call);
          host.db().exec("UPDATE research_state SET guardrail_json = ? WHERE k = 1", JSON.stringify(guardrails));
          return verdict.block ? { block: verdict.block } : undefined;
        },
        afterTool: async (call: ToolHookCall, result: ToolExecutionResult, api) => {
          if (call.parent) return undefined;
          if (host.isRootConversation && !host.isRootConversation(api.conversationId)) {
            if (result.isError) {
              const next = (childConsecutiveErrors.get(api.conversationId) ?? 0) + 1;
              childConsecutiveErrors.set(api.conversationId, next);
            } else {
              childConsecutiveErrors.delete(api.conversationId);
            }
            return undefined;
          }
          const control = readControl();
          if (!control) return undefined;
          const guardrails = parseGuardrailState(control.guardrail_json);
          const verdict = evaluateAfterTool(guardrails, call, result, DEFAULT_GUARDRAIL_CONFIG);
          host.db().exec(
            "UPDATE research_state SET guardrail_json = ?, updated_at = ? WHERE k = 1",
            JSON.stringify(guardrails),
            Date.now(),
          );
          if (verdict.tripCircuit && control.session_id && control.operation_id) {
            const fullRow = host.readState();
            if (fullRow && (host.enableErrorCircuit?.(fullRow) ?? false)) {
              await host.interrupt(fullRow, "工具连续失败，已停止研究并保留上版。");
            }
          }
          if (!verdict.appendWarning) return undefined;
          return { ...result, output: [...(result.output ?? []), { type: "text", text: verdict.appendWarning }] };
        },
      }),
    ],
  });
}
