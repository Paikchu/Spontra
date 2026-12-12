import OpenAI from "openai";
import type {
  ChatCompletion,
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions";
import { effectiveProviderFor, modelFor, reasoningFor, type AiTool } from "../../ai/config.ts";
import { clampEffortToSupported, resolveModelTarget, type ResolvedModelTarget } from "../../ai/providers/index.ts";
import { reasoningEffort } from "../../ai/pi/reasoning.ts";
import { aiUsageFromMetrics, recordAiUsage } from "../../ai/runs/usage.ts";
import type { ImageInput, JudgeEnv } from "../publishing/artifact/openai.ts";
import type { StudioMessage, StudioSubagentSession } from "./types.ts";

export type StudioToolSpec = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  required?: string[];
};

export type StudioToolOutcome = {
  observation: string;
  error?: boolean;
  terminal?: boolean;
  terminalResult?: unknown;
  /** Delivered only for the immediate next turn's multimodal request; never saved into session messages. */
  transientImages?: ImageInput[];
  transientSummary?: string;
};

export type StudioTool = StudioToolSpec & {
  execute(args: Record<string, unknown>): Promise<StudioToolOutcome> | StudioToolOutcome;
};

export type StudioTransportRequest = {
  model: string;
  target: ResolvedModelTarget;
  effectiveEffort: string;
  messages: ChatCompletionMessageParam[];
  tools: ChatCompletionTool[];
  maxTokens: number;
};

export type StudioTransportResponse = {
  content: string | null;
  reasoning?: string | null;
  toolCalls: Array<{ id: string; name: string; arguments: string }>;
  finishReason: string | null;
  usage?: ChatCompletion["usage"];
};

export type StudioTransport = (req: StudioTransportRequest) => Promise<StudioTransportResponse>;

export type StudioSubagentRunResult<T = unknown> = {
  completed: boolean;
  stopReason: "terminal_tool" | "no_tool_calls" | "max_turns" | "timeout";
  reply: string;
  turnsExecuted: number;
  terminalResult: T | null;
};

const MAX_TOOL_OBSERVATION_CHARS = 18_000;
const MAX_PERSISTED_MESSAGES = 48;

function resolveTarget(env: JudgeEnv, toolSlot: AiTool) {
  const model = modelFor(env, toolSlot);
  const providerId = effectiveProviderFor(env, toolSlot);
  const target = resolveModelTarget(env, model, { providerId });
  const requested = reasoningFor(env, toolSlot);
  const clamped = target.supportedEfforts.length
    ? (clampEffortToSupported(requested, target.supportedEfforts) ?? target.defaultEffort ?? reasoningEffort(target.modelId, requested))
    : null;
  return { target, effectiveEffort: clamped ?? "off" };
}

export function studioSubagentConfigured(env: JudgeEnv, toolSlot: AiTool): boolean {
  const { target } = resolveTarget(env, toolSlot);
  return Boolean(target.apiKey && target.modelId);
}

function defaultOpenAiTransport(env: JudgeEnv, timeoutMs: number): StudioTransport {
  return async ({ model, target, effectiveEffort, messages, tools, maxTokens }) => {
    const gatedFetch = env.MODEL_REQUEST_GATE
      ? async (input: RequestInfo | URL, init?: RequestInit) => { await env.MODEL_REQUEST_GATE!(); return fetch(input, init); }
      : undefined;
    const client = new OpenAI({
      apiKey: target.apiKey,
      baseURL: target.baseUrl,
      maxRetries: 2,
      timeout: timeoutMs,
      ...(target.headers ? { defaultHeaders: target.headers } : {}),
      ...(gatedFetch ? { fetch: gatedFetch } : {}),
    });
    const supportsReasoning = target.supportedEfforts.length > 0;
    const isDeepseek = target.thinkingProtocol === "deepseek";
    const isOpenrouter = target.thinkingProtocol === "openrouter";
    const body: Record<string, unknown> = {
      model,
      messages,
      tools,
      tool_choice: "auto",
      ...(isOpenrouter || isDeepseek ? { max_tokens: maxTokens } : { max_completion_tokens: maxTokens }),
    };
    if (supportsReasoning) {
      if (isOpenrouter) {
        body.reasoning = { effort: effectiveEffort === "off" ? "none" : effectiveEffort };
      } else if (isDeepseek) {
        body.thinking = { type: effectiveEffort === "off" ? "disabled" : "enabled" };
      } else if (effectiveEffort !== "off") {
        body.reasoning_effort = reasoningEffort(model, effectiveEffort) as ChatCompletionCreateParamsNonStreaming["reasoning_effort"];
      }
    }
    if (isOpenrouter && target.providerRouting) {
      body.provider = target.providerRouting;
    }
    const response = await client.chat.completions.create(body as unknown as ChatCompletionCreateParamsNonStreaming);
    const choice = response.choices[0];
    const msg = choice?.message as ({ content?: string | null; reasoning_content?: string | null; tool_calls?: Array<{ id: string; type?: string; function?: { name?: string; arguments?: string } }> } | undefined);
    const toolCalls = (msg?.tool_calls ?? [])
      .filter(tc => tc.function?.name)
      .map(tc => ({ id: tc.id, name: tc.function!.name!, arguments: tc.function?.arguments ?? "{}" }));
    return {
      content: msg?.content ?? null,
      reasoning: typeof msg?.reasoning_content === "string" ? msg.reasoning_content : null,
      toolCalls,
      finishReason: choice?.finish_reason ?? null,
      usage: response.usage,
    };
  };
}

function trimSessionMessages(session: StudioSubagentSession) {
  if (session.messages.length <= MAX_PERSISTED_MESSAGES) return;
  // Trim oldest messages cleanly from the front while preserving a valid user message start.
  let cut = session.messages.length - MAX_PERSISTED_MESSAGES;
  while (cut < session.messages.length && session.messages[cut]?.role !== "user") cut += 1;
  if (cut > 0 && cut < session.messages.length) {
    session.messages = session.messages.slice(cut);
  }
}

function buildApiMessages(
  system: string,
  history: readonly StudioMessage[],
  isDeepseek: boolean,
  transientAttachment: { images: ImageInput[]; summary: string } | null,
): ChatCompletionMessageParam[] {
  const out: ChatCompletionMessageParam[] = [{ role: "system", content: system }];
  history.forEach((m, index) => {
    const isLast = index === history.length - 1;
    if (m.role === "user") {
      if (isLast && transientAttachment) {
        out.push({
          role: "user",
          content: [
            { type: "text", text: transientAttachment.summary },
            ...transientAttachment.images.map(image => ({
              type: "image_url" as const,
              image_url: { url: `data:${image.mediaType};base64,${image.base64}` },
            })),
          ],
        });
      } else {
        out.push({ role: "user", content: m.content });
      }
      return;
    }
    if (m.role === "assistant") {
      const assistant: Record<string, unknown> = {
        role: "assistant",
        content: m.content || (m.toolCalls?.length ? null : ""),
      };
      if (isDeepseek && m.reasoning) {
        assistant.reasoning_content = m.reasoning;
      }
      if (m.toolCalls?.length) {
        assistant.tool_calls = m.toolCalls.map(tc => ({
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: tc.arguments },
        }));
      }
      out.push(assistant as unknown as ChatCompletionMessageParam);
      return;
    }
    out.push({
      role: "tool",
      tool_call_id: m.toolCallId,
      content: m.content,
    });
  });
  return out;
}

const fitObservation = (text: string) =>
  text.length <= MAX_TOOL_OBSERVATION_CHARS
    ? text
    : `${text.slice(0, MAX_TOOL_OBSERVATION_CHARS)}\n[truncated at ${MAX_TOOL_OBSERVATION_CHARS} chars]`;

/**
 * Portable multi-turn OpenAI-compatible tool loop for Studio subagents.
 * Conversation history is persisted compactly on `session.messages`; transient vision attachments
 * are sent only in-flight and replaced by text summaries before persistence.
 */
export async function runStudioSubagent<T = unknown>(options: {
  env: JudgeEnv;
  toolSlot: AiTool;
  stagePrefix: string;
  system: string;
  session: StudioSubagentSession;
  userMessage: string;
  tools: StudioTool[];
  maxTurns: number;
  timeoutMs: number;
  maxTokens?: number;
  ledger: { kind: string; ticker?: string; runId?: string };
  transport?: StudioTransport;
}): Promise<StudioSubagentRunResult<T>> {
  const { target, effectiveEffort } = resolveTarget(options.env, options.toolSlot);
  if (!options.transport && (!target.apiKey || !target.modelId)) {
    throw new Error(`${target.providerName} API key and model are required for ${options.toolSlot}`);
  }
  const model = target.modelId || "mock-model";
  const transport = options.transport ?? defaultOpenAiTransport(options.env, options.timeoutMs);
  const toolMap = new Map(options.tools.map(t => [t.name, t]));
  const openAiTools: ChatCompletionTool[] = options.tools.map(t => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: {
        type: "object",
        properties: t.parameters,
        required: t.required ?? [],
      },
    },
  }));

  options.session.calls += 1;
  options.session.messages.push({ role: "user", content: options.userMessage });
  trimSessionMessages(options.session);

  const deadline = Date.now() + options.timeoutMs;
  const maxTokens = options.maxTokens ?? 12_000;
  let turnsExecuted = 0;
  let lastReply = "";
  let transientAttachment: { images: ImageInput[]; summary: string } | null = null;

  for (let turn = 1; turn <= options.maxTurns; turn++) {
    if (Date.now() >= deadline) {
      return {
        completed: false,
        stopReason: "timeout",
        reply: lastReply || "Subagent hit time budget before replying.",
        turnsExecuted,
        terminalResult: null,
      };
    }

    options.session.totalTurns += 1;
    turnsExecuted += 1;
    const stepNumber = options.session.totalTurns;
    const started = Date.now();
    const apiMessages = buildApiMessages(
      options.system,
      options.session.messages,
      target.thinkingProtocol === "deepseek",
      transientAttachment,
    );
    // Transient images exist only for this single immediate request.
    transientAttachment = null;

    let response: StudioTransportResponse | undefined;
    let callError: string | undefined;
    let finishReason: string | null = null;
    try {
      response = await transport({
        model,
        target,
        effectiveEffort,
        messages: apiMessages,
        tools: openAiTools,
        maxTokens,
      });
      finishReason = response.finishReason;
    } catch (error) {
      callError = error instanceof Error ? error.message.slice(0, 200) : String(error);
      throw error;
    } finally {
      await recordAiUsage(
        options.env,
        aiUsageFromMetrics(
          {
            stage: `${options.stagePrefix}-t${stepNumber}`,
            model,
            reasoning: effectiveEffort,
            mode: "studio-subagent",
            finishReason,
            usage: response?.usage,
            ...(callError ? { error: callError } : {}),
          },
          {
            at: new Date(started).toISOString(),
            durationMs: Date.now() - started,
            provider: target.providerId,
            ...options.ledger,
          },
        ),
      ).catch(() => undefined);
    }

    const assistantText = (response.content ?? "").trim();
    if (assistantText) lastReply = assistantText;
    options.session.messages.push({
      role: "assistant",
      content: assistantText,
      ...(response.reasoning ? { reasoning: response.reasoning.slice(0, 4000) } : {}),
      ...(response.toolCalls.length
        ? {
            toolCalls: response.toolCalls.map(tc => ({
              id: tc.id,
              name: tc.name,
              arguments: tc.arguments,
            })),
          }
        : {}),
    });

    if (!response.toolCalls.length) {
      trimSessionMessages(options.session);
      return {
        completed: true,
        stopReason: "no_tool_calls",
        reply: assistantText || "Done.",
        turnsExecuted,
        terminalResult: null,
      };
    }

    let nextTransient: { images: ImageInput[]; summary: string } | null = null;
    for (const call of response.toolCalls) {
      const tool = toolMap.get(call.name);
      let outcome: StudioToolOutcome;
      if (!tool) {
        outcome = { observation: `Unknown tool "${call.name}".`, error: true };
      } else {
        let parsedArgs: Record<string, unknown> | null = null;
        try {
          const decoded = JSON.parse(call.arguments || "{}");
          parsedArgs = decoded && typeof decoded === "object" && !Array.isArray(decoded)
            ? (decoded as Record<string, unknown>)
            : null;
        } catch {
          parsedArgs = null;
        }
        if (!parsedArgs) {
          outcome = { observation: `Invalid JSON arguments for tool "${call.name}".`, error: true };
        } else {
          try {
            outcome = await tool.execute(parsedArgs);
          } catch (error) {
            outcome = {
              observation: error instanceof Error ? error.message : String(error),
              error: true,
            };
          }
        }
      }

      options.session.messages.push({
        role: "tool",
        toolCallId: call.id,
        name: call.name,
        content: fitObservation(outcome.observation),
      });

      if (outcome.transientImages?.length) {
        const summary = outcome.transientSummary ?? `[attached ${outcome.transientImages.length} screenshot(s) for visual inspection]`;
        nextTransient = { images: outcome.transientImages, summary };
      }

      if (outcome.terminal) {
        trimSessionMessages(options.session);
        const resultText = typeof outcome.terminalResult === "object" && outcome.terminalResult && "reply" in outcome.terminalResult
          ? String((outcome.terminalResult as { reply: unknown }).reply ?? "")
          : assistantText;
        return {
          completed: true,
          stopReason: "terminal_tool",
          reply: resultText || assistantText || "Done.",
          turnsExecuted,
          terminalResult: (outcome.terminalResult ?? null) as T,
        };
      }
    }

    if (nextTransient) {
      options.session.messages.push({ role: "user", content: nextTransient.summary });
      transientAttachment = nextTransient;
    }
    trimSessionMessages(options.session);
  }

  return {
    completed: false,
    stopReason: "max_turns",
    reply: lastReply || "Subagent reached max turn budget for this consultation.",
    turnsExecuted,
    terminalResult: null,
  };
}
