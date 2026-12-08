/** DeepSeek built-in model identifiers kept for fallback before any custom providers are added. */
export const AI_MODELS = ["deepseek-flash", "deepseek-v4-pro"] as const;
export type AiModel = typeof AI_MODELS[number];

/** Requested thinking levels across providers (mirrors Pi's ModelThinkingLevel scale). */
export const AI_EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type AiEffort = typeof AI_EFFORTS[number];
