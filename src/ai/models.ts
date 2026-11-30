/** DeepSeek model identifiers supported across Spontra's agent workflows. */
export const AI_MODELS = ["deepseek-flash", "deepseek-v4-pro"] as const;
export type AiModel = typeof AI_MODELS[number];

/** Requested thinking level. The model config maps it onto each model's own `reasoning_effort`. */
export const AI_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type AiEffort = typeof AI_EFFORTS[number];
