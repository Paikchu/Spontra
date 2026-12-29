import type { ChatCompletionChunk } from "openai/resources/chat/completions";
import { SEC_MODEL_MAX_CONTENT_BYTES, SEC_MODEL_STALL_MS } from "../lib/retry-policy.ts";

export type ModelFailureCode = "output_token_limit" | "stream_incomplete" | "stream_stall" | "invalid_json" | "invalid_stream" | "content_limit";
export class SecModelOutputError extends Error {
  readonly code: ModelFailureCode;
  constructor(code: ModelFailureCode, message: string) {
    super(message); this.name = "SecModelOutputError"; this.code = code;
  }
}
// Independent reviewers may retry only incomplete output, not provider admission or transport failures.
export function retryableReviewOutput(error: unknown): boolean {
  return error instanceof SecModelOutputError && ["output_token_limit", "invalid_json", "stream_incomplete"].includes(error.code);
}
export type StreamOptions = {
  signal?: AbortSignal;
  liveAt?: () => number;
  cancel?: () => void;
};
const meaningful = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const encoder = new TextEncoder();
const REASONING_FIELDS = ["reasoning_content", "reasoning", "reasoning_text"] as const;
export async function readModelContent(events: AsyncIterable<ChatCompletionChunk>, stage: string, progress: () => void = () => {}, metrics: Record<string, unknown> = {}, idleMs = SEC_MODEL_STALL_MS, options: StreamOptions = {}): Promise<string> {
  const liveAt = options.liveAt ?? (() => Date.now());
  let content = "", contentBytes = 0;
  let reasoningChars = 0;
  let stopReason: ChatCompletionChunk.Choice["finish_reason"] = null;
  const append = (text: string) => {
    contentBytes += encoder.encode(text).byteLength;
    if (contentBytes > SEC_MODEL_MAX_CONTENT_BYTES) throw new SecModelOutputError("content_limit", `Model ${stage} exceeds retained content budget`);
    content += text;
    metrics.outputCharacters = content.length;
    metrics.contentBytes = contentBytes;
    if (meaningful(text)) progress();
  };
  const appendReasoning = (delta: string) => {
    reasoningChars += delta.length;
    if (meaningful(delta)) progress();
  };
  const iterator = events[Symbol.asyncIterator]();
  try {
    while (true) {
      const next = await nextBeforeStall(iterator, idleMs, liveAt, options);
      if (next.done) break;
      const event = next.value;
      metrics.servedModel = event.model;
      if (event.usage) metrics.usage = event.usage;
      const choice = event.choices[0];
      if (choice) {
        if (choice.delta.content) append(choice.delta.content);
        const deltaRecord = choice.delta as Record<string, unknown>;
        for (const field of REASONING_FIELDS) {
          const piece = deltaRecord[field];
          if (typeof piece === "string" && piece.length > 0) {
            appendReasoning(piece);
            break;
          }
        }
        if (choice.delta.refusal) metrics.refusal = choice.delta.refusal;
        if (choice.finish_reason) stopReason = choice.finish_reason;
      }
    }
    metrics.finishReason = stopReason;
    if (!stopReason) throw new SecModelOutputError("stream_incomplete", `Model ${stage} stream ended before completion after ${content.length} characters`);
    if (stopReason === "length") throw new SecModelOutputError("output_token_limit", `Model ${stage} stream hit the output token limit after ${content.length} characters`);
    if (stopReason !== "stop") throw new SecModelOutputError("invalid_stream", `Model ${stage} ended with ${stopReason}`);
    if (!content) throw new SecModelOutputError("stream_incomplete", `Model ${stage} returned empty content`);
    return content;
  } catch (error) {
    options.cancel?.();
    if (error instanceof SecModelOutputError) throw error;
    if (options.signal?.aborted) throw error;
    throw new SecModelOutputError("stream_incomplete", `Model ${stage} stream interrupted: ${error instanceof Error ? error.message : "transport error"}`);
  } finally {
    if (reasoningChars > 0) metrics.reasoningChars = reasoningChars;
  }
}

async function nextBeforeStall<T>(iterator: AsyncIterator<T>, idleMs: number, liveAt: () => number, options: StreamOptions): Promise<IteratorResult<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      iterator.next(),
      new Promise<never>((_, reject) => {
        const watch = () => {
          const quiet = Date.now() - liveAt();
          if (quiet >= idleMs) reject(new SecModelOutputError("stream_stall", "model-timeout:stream-stall"));
          else timer = setTimeout(watch, Math.max(1, idleMs - quiet));
        };
        watch();
        onAbort = () => reject(new Error("Model execution budget expired"));
        if (options.signal?.aborted) onAbort(); else options.signal?.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (onAbort) options.signal?.removeEventListener("abort", onAbort);
  }
}

export function parseModelJson(content: string): Record<string, unknown> {
  const trimmed = content.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  let value: unknown;
  try { value = JSON.parse(fenced?.[1] ?? trimmed); }
  catch { throw new SecModelOutputError("invalid_json", "Model did not return a complete JSON object"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new SecModelOutputError("invalid_json", "Model did not return a JSON object");
  return value as Record<string, unknown>;
}
