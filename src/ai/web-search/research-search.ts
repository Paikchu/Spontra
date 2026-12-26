import type { AnalysisEnv } from "../../operations.ts";
import { resolveProviders } from "../providers/index.ts";
import { createDeepSeekWebProvider } from "./deepseek.ts";
import { DirectPageProvider, type MarkdownConverter } from "./page.ts";
import { WebSearchService } from "./service.ts";
import { D1R2SearchStore } from "./store.ts";

function resolveDeepSeekSearchKey(env: Pick<AnalysisEnv, "DEEPSEEK_API_KEY" | "AI_PROVIDERS">): string {
  const fromProviders = resolveProviders(env).providers.find(
    (p) => p.protocol === "deepseek" && p.hasKey,
  )?.apiKey;
  return (fromProviders || env.DEEPSEEK_API_KEY || "").trim();
}

/** Whether the research agents can search: reads D1-configured DeepSeek provider or env secret. */
export function researchSearchConfigured(env: Pick<AnalysisEnv, "DB" | "DEEPSEEK_API_KEY" | "AI_PROVIDERS">): boolean {
  return !!env.DB && !!resolveDeepSeekSearchKey(env);
}

/** Cached web search for research agents; results persist in D1 and R2, HTML converts via `env.AI.toMarkdown`. */
export function researchSearch(env: AnalysisEnv, ledger?: { runId: string; kind?: string }) {
  const apiKey = resolveDeepSeekSearchKey(env);
  if (!env.DB || !apiKey) throw new Error("research_search_not_configured");
  const api = createDeepSeekWebProvider(env, apiKey, {
    kind: ledger?.kind ?? "web",
    ...(ledger ? { runId: ledger.runId } : {}),
  });
  const markdown = typeof env.AI?.toMarkdown === "function" ? (env.AI as MarkdownConverter) : undefined;
  const provider = new DirectPageProvider(api, {
    markdown,
    record: (read) => console.log(JSON.stringify({ event: "web-page-read", ...read })),
  });
  return new WebSearchService(
    provider,
    new D1R2SearchStore(env.DB, {
      async get(key) {
        const object = await env.SEC_FILINGS.get(key);
        return object ? { async json<T>() { return JSON.parse(await object.text()) as T; } } : null;
      },
      put: (key, value) => env.SEC_FILINGS.put(key, value),
    }),
  );
}
