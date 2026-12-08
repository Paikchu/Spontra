import OpenAI from "openai";
import type { ChatCompletion, ChatCompletionContentPart, ChatCompletionCreateParamsNonStreaming } from "openai/resources/chat/completions";
import { effectiveProviderFor, modelFor, reasoningFor, type AiTool, type ReasoningEffort } from "../../../ai/config.ts";
import { clampEffortToSupported, resolveModelTarget, type ProviderEnv, type ResolvedModelTarget } from "../../../ai/providers/index.ts";
import { aiUsageFromMetrics, recordAiUsage } from "../../../ai/runs/usage.ts";
import { reasoningEffort } from "../../../ai/pi/reasoning.ts";

export type JudgeTool = Extract<AiTool, "artifact-visual" | "artifact-arbiter" | "filing-handoff-review">;
export type JudgeEnv = ProviderEnv & { AI_TOOL_SETTINGS?: string; AI_REASONING?: string; DB?: D1Database; MODEL_REQUEST_GATE?: () => Promise<void> };
export type ImageInput = { mediaType: "image/jpeg" | "image/png"; base64: string };
export type JudgeCall = {
  tool?: JudgeTool;
  stage: string; system: string; text: string; images?: ImageInput[];
  schema: Record<string, unknown>; effort?: ReasoningEffort; maxTokens?: number;
  timeoutMs?: number; maxRetries?: number;
  ledger: { kind: string; ticker?: string; runId?: string };
};

export class JudgeUnavailable extends Error {}

function resolveJudgeTarget(
  env: JudgeEnv,
  tool: JudgeTool = "artifact-visual",
  callEffort?: ReasoningEffort,
): { target: ResolvedModelTarget; effectiveEffort: string } {
  const model = modelFor(env, tool);
  const providerId = effectiveProviderFor(env, tool);
  const target = resolveModelTarget(env, model, { providerId });
  const requested = tool ? reasoningFor(env, tool) : (callEffort ?? "medium");
  const clamped = target.supportedEfforts.length
    ? (clampEffortToSupported(requested, target.supportedEfforts) ?? target.defaultEffort ?? reasoningEffort(target.modelId, requested))
    : null;
  const effectiveEffort = clamped ?? "off";
  return { target, effectiveEffort };
}

export const judgeConfigured = (env: JudgeEnv, tool: JudgeTool = "artifact-visual") => {
  const { target } = resolveJudgeTarget(env, tool);
  return Boolean(target.apiKey && target.modelId);
};

export async function judge<T>(env: JudgeEnv, call: JudgeCall): Promise<T> {
  const { target, effectiveEffort } = resolveJudgeTarget(env, call.tool ?? "artifact-visual", call.effort);
  const apiKey = target.apiKey, model = target.modelId;
  if (!apiKey || !model) {
    throw new JudgeUnavailable(`${target.providerName} API key and model are required for ${call.tool ?? "artifact-visual"}`);
  }
  const gatedFetch = env.MODEL_REQUEST_GATE
    ? async (input: RequestInfo | URL, init?: RequestInit) => { await env.MODEL_REQUEST_GATE!(); return fetch(input, init); }
    : undefined;
  const client = new OpenAI({
    apiKey,
    baseURL: target.baseUrl,
    maxRetries: call.maxRetries ?? 2,
    timeout: call.timeoutMs ?? 5 * 60_000,
    ...(target.headers ? { defaultHeaders: target.headers } : {}),
    ...(gatedFetch ? { fetch: gatedFetch } : {}),
  });
  const started = Date.now();
  const content: ChatCompletionContentPart[] = [
    ...(call.images ?? []).map((image): ChatCompletionContentPart => ({ type: "image_url", image_url: { url: `data:${image.mediaType};base64,${image.base64}` } })),
    { type: "text", text: call.text },
  ];
  let usage: ChatCompletion["usage"], finish: string | null = null, error: string | undefined;
  try {
    const supportsReasoning = target.supportedEfforts.length > 0;
    const isDeepseek = target.thinkingProtocol === "deepseek";
    const isOpenrouter = target.thinkingProtocol === "openrouter";
    const systemPrompt = isDeepseek
      ? `${call.system}\nReturn one valid JSON object matching this schema:\n${JSON.stringify(call.schema)}`
      : call.system;
    const maxTokens = call.maxTokens ?? 16_000;
    const baseRequest: Record<string, unknown> = {
      model,
      messages: [{ role: "system", content: systemPrompt }, { role: "user", content }],
      response_format: isDeepseek
        ? { type: "json_object" }
        : { type: "json_schema", json_schema: { name: "artifact_judgement", strict: true, schema: call.schema } },
      ...(isOpenrouter || isDeepseek ? { max_tokens: maxTokens } : { max_completion_tokens: maxTokens }),
    };
    if (supportsReasoning) {
      if (isOpenrouter) {
        baseRequest.reasoning = { effort: effectiveEffort === "off" ? "none" : effectiveEffort };
      } else if (isDeepseek) {
        baseRequest.thinking = { type: effectiveEffort === "off" ? "disabled" : "enabled" };
      } else if (effectiveEffort !== "off") {
        baseRequest.reasoning_effort = reasoningEffort(model, effectiveEffort) as ChatCompletionCreateParamsNonStreaming["reasoning_effort"];
      }
    }
    if (isOpenrouter && target.providerRouting) {
      baseRequest.provider = target.providerRouting;
    }
    const response = await client.chat.completions.create(baseRequest as unknown as ChatCompletionCreateParamsNonStreaming);
    usage = response.usage;
    const choice = response.choices[0];
    finish = choice?.finish_reason ?? null;
    if (choice?.message.refusal) throw new JudgeUnavailable("the judge declined this request");
    if (finish !== "stop" || !choice?.message.content) throw new JudgeUnavailable(`the judgement did not complete: ${finish ?? "empty response"}`);
    return JSON.parse(choice.message.content) as T;
  } catch (caught) {
    error = caught instanceof Error ? caught.message.slice(0, 200) : String(caught);
    throw caught instanceof JudgeUnavailable ? caught : new JudgeUnavailable(error);
  } finally {
    await recordAiUsage(env, aiUsageFromMetrics({ stage: call.stage, model, reasoning: effectiveEffort, finishReason: finish, usage, ...(error ? { error } : {}) },
      { at: new Date(started).toISOString(), durationMs: Date.now() - started, provider: target.providerId, ...call.ledger }));
  }
}
