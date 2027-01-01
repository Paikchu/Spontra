import { effectiveProviderFor, isConfiguredDeepSeekChatProvider, modelFor } from "../../../ai/config.ts";
import { OPENROUTER_GUARD_DEFAULT_MODEL, resolveModelTarget, resolveProviders } from "../../../ai/providers/index.ts";
import { SecModelHttpError, type AnalysisEnv } from "../../../operations.ts";

// Only a missing legacy route can fall back. A timeout, a bad answer or any
// error after inference must not cause a second provider charge.
export async function withBriefingModel<T>(ai: AnalysisEnv, invoke: (id: string | undefined, name: string) => Promise<T>) {
  const model = modelFor(ai, "user-briefing");
  const providerId = effectiveProviderFor(ai, "user-briefing");
  try {
    return await invoke(providerId, model);
  } catch (error) {
    if (!(error instanceof SecModelHttpError) || error.status !== 404 || model !== OPENROUTER_GUARD_DEFAULT_MODEL) throw error;
    const primary = resolveModelTarget(ai, model, { providerId });
    const backup = resolveProviders(ai).providers.find(isConfiguredDeepSeekChatProvider);
    if (primary.thinkingProtocol !== "openrouter" || !backup) throw error;
    return invoke(backup.id, backup.defaultAnalysisModel);
  }
}
