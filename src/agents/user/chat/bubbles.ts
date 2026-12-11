import type { UserAgentBubble } from "./contract.ts";

const BUBBLE_TOKEN = /\[\s*\[\s*BUBBLE\s*\]\s*\]/gi;
const EXPLICIT_DELIMITER = /\s*(?:\[\s*\[\s*BUBBLE\s*\]\s*\]|\n\s*---\s*\n)\s*/gi;
const TRAILING_PARTIAL_TOKEN = /\s*\[\s*(?:\[\s*(?:B(?:U(?:B(?:B(?:L(?:E)?)?)?)?)?)?\s*\]?\s*\]?)?$/i;
const MAX_BUBBLES = 5;

function cleanChunk(raw: string): string {
  return raw
    .replace(BUBBLE_TOKEN, "")
    .replace(/\r\n/g, "\n")
    .trim();
}

export function stripTrailingPartialBubbleMarker(raw: string): string {
  return raw.replace(TRAILING_PARTIAL_TOKEN, "").trimEnd();
}

/**
 * Splits a markdown reply into natural ChatGPT Dots-style conversational bubbles
 * while preserving fenced code blocks, tables, and multi-item bullet groups.
 */
export function splitIntoDotsBubbles(rawText: string, idPrefix = "b"): UserAgentBubble[] {
  const normalized = rawText.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  // 1. Honor explicit [[BUBBLE]] or horizontal-rule separators first.
  const explicitParts = normalized
    .split(EXPLICIT_DELIMITER)
    .map(cleanChunk)
    .filter(Boolean);

  if (explicitParts.length > 1) {
    return mergeToMaxBubbles(explicitParts, MAX_BUBBLES).map((text, idx) => ({
      bubbleId: `${idPrefix}_${idx + 1}`,
      text,
      emphasis: "normal",
    }));
  }

  // 2. Otherwise split cleanly by blank-line blocks outside fenced code blocks,
  //    then group tiny adjacent fragments so bubbles read like concise IM bursts.
  const blocks: string[] = [];
  const lines = normalized.split("\n");
  let current: string[] = [];
  let inFence = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      inFence = !inFence;
      current.push(line);
      continue;
    }
    if (!inFence && trimmed === "") {
      if (current.length > 0) {
        blocks.push(current.join("\n").trim());
        current = [];
      }
      continue;
    }
    current.push(line);
  }
  if (current.length > 0) {
    blocks.push(current.join("\n").trim());
  }

  if (blocks.length <= 1) {
    return [{ bubbleId: `${idPrefix}_1`, text: normalized, emphasis: "normal" }];
  }

  // Merge heading + immediately following paragraph/list, and merge short consecutive blocks
  // when combined length stays concise (<= 220 chars), aiming for 2-4 crisp Dots bubbles.
  const grouped: string[] = [];
  for (const block of blocks) {
    const prev = grouped.at(-1);
    const prevIsHeading = prev ? /^#{1,4}\s/.test(prev) || prev.endsWith("：") || prev.endsWith(":") : false;
    const isListOrTable = /^(?:[-*•]|\d+[.)]|\|)\s/.test(block);
    const shouldAttach =
      prev !== undefined &&
      (prevIsHeading ||
        (isListOrTable && prev.length < 180) ||
        (prev.length + block.length < 110 && !block.startsWith("#")));

    if (shouldAttach) {
      grouped[grouped.length - 1] = `${prev}\n\n${block}`;
    } else {
      grouped.push(block);
    }
  }

  return mergeToMaxBubbles(grouped, MAX_BUBBLES).map((text, idx) => ({
    bubbleId: `${idPrefix}_${idx + 1}`,
    text,
    emphasis: "normal",
  }));
}

function mergeToMaxBubbles(parts: string[], maxCount: number): string[] {
  if (parts.length <= maxCount) return parts;
  const head = parts.slice(0, maxCount - 1);
  const tail = parts.slice(maxCount - 1).join("\n\n");
  return [...head, tail];
}
