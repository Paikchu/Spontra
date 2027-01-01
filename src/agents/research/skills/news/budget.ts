import type { Message } from "@earendil-works/pi-ai";
import { estimateRequestInput } from "../../../../ai/pi/request-budget.ts";
import { NEWS_OUTPUT_TOKENS, NEWS_TURNS } from "./index.ts";

export const NEWS_FINAL_OUTPUT_TOKENS = 4096;
// Bound only the model-visible tool transcript; the host retains actual sources in its evidence ledger.
const TOOL_ROUND_BYTES = 12_000;
const TOOL_GROWTH_TOKENS = TOOL_ROUND_BYTES;
const ADMISSION_MARGIN = 512;
export const NEWS_FINAL_INSTRUCTION = "现在直接输出完整精简 JSON，禁止再调用工具。摘要不超过480字，影响360字，观察点240字，来源最多5个；短引文可省略。证据不足则明确说明，不要猜测。";
const TRUNCATION_NOTICE = "\n[新闻研究预算：部分工具正文未展示；仅依据可见证据作答，不推测省略内容。]";
const encoder = new TextEncoder();

function boundedText(text: string, bytes: number): string {
  const encoded = encoder.encode(text);
  if (encoded.length <= bytes) return text;
  const markerBytes = encoder.encode(TRUNCATION_NOTICE).length;
  if (bytes <= markerBytes) return new TextDecoder().decode(encoder.encode(TRUNCATION_NOTICE).slice(0, bytes)).replace(/\uFFFD$/g, "");
  const available = bytes - markerBytes;
  const head = Math.ceil(available * 0.8);
  const tail = available - head;
  const decode = (v: Uint8Array) => new TextDecoder().decode(v).replace(/^\uFFFD|\uFFFD$/g, "");
  return decode(encoded.slice(0, head)) + TRUNCATION_NOTICE + (tail ? decode(encoded.slice(-tail)) : "");
}

/** Equal shares for multiple tools in each round; preserve the original source ledger and tool identities. */
export function boundNewsTranscript(messages: readonly Message[]): Message[] {
  const result = [...messages];
  let group: number[] = [];
  const flush = () => {
    const share = Math.floor(TOOL_ROUND_BYTES / Math.max(1, group.length));
    for (const index of group) {
      const msg = result[index];
      if (msg.role !== "toolResult") continue;
      const text = msg.content.map(part => part.type === "text" ? part.text : "[图片未进入新闻研究上下文]").join("\n");
      result[index] = { ...msg, content: [{ type: "text", text: boundedText(text, share) }] };
    }
    group = [];
  };
  for (let i = 0; i < result.length; i++) {
    if (result[i].role === "assistant") flush();
    if (result[i].role === "toolResult") group.push(i);
  }
  flush();
  return result;
}

export type NewsRequestPlan = {
  phase: "research" | "final";
  reason: "research" | "call_limit" | "time" | "token_reserve" | "repair" | "finalizing";
  inputEstimate: number;
  reserveAfter: number;
};

export function planNewsRequest(input: {
  messages: readonly Message[];
  spent: number;
  calls: number;
  turn: number;
  elapsedMs: number;
  maxWallMs: number;
  maxTokens: number;
  finalizing: boolean;
  repair: boolean;
}): NewsRequestPlan {
  const inputEstimate = estimateRequestInput({ messages: [...input.messages] });
  // A research request can append its completion and a bounded tool result. Reserve
  // that enlarged input PLUS a full concluding response, not only completion tokens.
  const reserveAfter = inputEstimate + NEWS_OUTPUT_TOKENS + TOOL_GROWTH_TOKENS + NEWS_FINAL_OUTPUT_TOKENS + ADMISSION_MARGIN;
  const needed = inputEstimate + NEWS_OUTPUT_TOKENS + reserveAfter;
  const reason = input.repair ? "repair"
    : input.finalizing ? "finalizing"
      : input.turn >= NEWS_TURNS || input.calls >= NEWS_TURNS - 1 ? "call_limit"
        : input.elapsedMs >= input.maxWallMs * 0.7 ? "time"
          : input.maxTokens - input.spent < needed ? "token_reserve" : "research";
  return { phase: reason === "research" ? "research" : "final", reason, inputEstimate, reserveAfter: reason === "research" ? reserveAfter : 0 };
}

export function newsOutputAllowance(plan: NewsRequestPlan, limit: number, spent: number, actualInputEstimate: number) {
  return Math.max(0, Math.min(
    plan.phase === "final" ? NEWS_FINAL_OUTPUT_TOKENS : NEWS_OUTPUT_TOKENS,
    limit - spent - actualInputEstimate - plan.reserveAfter,
  ));
}
