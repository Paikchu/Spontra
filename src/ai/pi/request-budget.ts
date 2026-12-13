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
