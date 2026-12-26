import { clampThinkingLevel, type Model, type ModelThinkingLevel, type ThinkingLevelMap } from "@earendil-works/pi-ai";
import { catalogThinkingMap } from "../providers/capabilities.ts";

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const satisfies readonly ModelThinkingLevel[];
const PASSTHROUGH: ThinkingLevelMap = { off: "none", minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" };

export function reasoningMap(modelId: string): ThinkingLevelMap {
  return catalogThinkingMap(modelId) ?? PASSTHROUGH;
}

export function piThinkingLevel(modelId: string, effort: string): ModelThinkingLevel {
  const model = { reasoning: true, thinkingLevelMap: reasoningMap(modelId) } as Model<"openai-completions">;
  const level = (LEVELS as readonly string[]).includes(effort) ? effort as ModelThinkingLevel : "high";
  return clampThinkingLevel(model, level);
}

export function reasoningEffort(modelId: string, requested: string): string {
  const level = piThinkingLevel(modelId, requested);
  const wire = reasoningMap(modelId)[level];
  return typeof wire === "string" ? wire : "high";
}
