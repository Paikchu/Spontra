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
import type { StateRow } from "../runtime/state-store.ts";

export type GuardrailsExtensionHost = {
  readState: () => StateRow | undefined;
  db: () => SqlStorage;
  interrupt: (row: StateRow, reason: string) => Promise<void>;
  isRootConversation?: (conversationId: number) => boolean;
  /** Only trip the 6-consecutive-error circuit breaker when explicitly enabled (e.g. valuation). */
  enableErrorCircuit?: (row: StateRow) => boolean;
};

export function createResearchGuardrailsExtension(host: GuardrailsExtensionHost): Extension {
  return defineExtension({
    name: "spontra.research.guardrails",
    hooks: [
      hook(ToolTask, {
        beforeTool: async (call: ToolHookCall, api) => {
          if (call.parent) return undefined;
          const row = host.readState();
          if (!row || row.stopped === 1) return { block: "任务已取消，停止工具调用。" };
          if (host.isRootConversation && !host.isRootConversation(api.conversationId)) return undefined;
          const guardrails = parseGuardrailState(row.guardrail_json);
          const verdict = evaluateBeforeTool(guardrails, call);
          host.db().exec("UPDATE research_state SET guardrail_json = ? WHERE k = 1", JSON.stringify(guardrails));
          return verdict.block ? { block: verdict.block } : undefined;
        },
        afterTool: async (call: ToolHookCall, result: ToolExecutionResult, api) => {
          if (call.parent) return undefined;
          if (host.isRootConversation && !host.isRootConversation(api.conversationId)) return undefined;
          const row = host.readState();
          if (!row) return undefined;
          const circuitEnabled = host.enableErrorCircuit?.(row) ?? false;
          const guardrails = parseGuardrailState(row.guardrail_json);
          const verdict = evaluateAfterTool(guardrails, call, result, DEFAULT_GUARDRAIL_CONFIG);
          host.db().exec(
            "UPDATE research_state SET guardrail_json = ?, updated_at = ? WHERE k = 1",
            JSON.stringify(guardrails),
            Date.now(),
          );
          if (circuitEnabled && verdict.tripCircuit && row.session_id && row.operation_id) {
            await host.interrupt(row, "工具连续失败，已停止研究并保留上版。");
          }
          if (!verdict.appendWarning) return undefined;
          return { ...result, output: [...(result.output ?? []), { type: "text", text: verdict.appendWarning }] };
        },
      }),
    ],
  });
}
