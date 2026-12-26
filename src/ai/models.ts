export const AI_MODELS = ["deepseek-flash", "deepseek-v4-pro"] as const;
export type AiModel = typeof AI_MODELS[number];

export const AI_EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type AiEffort = typeof AI_EFFORTS[number];
