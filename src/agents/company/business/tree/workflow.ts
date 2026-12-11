import { createDoSandboxExecutor, type SandboxRpcStub } from "../../../../ai/sandbox/index.ts";
import type { Recipe } from "../../../../lib/recipe.ts";
import { treeBashRecipe } from "./bash-recipe.ts";
import { effectiveProviderFor, modelFor, reasoningFor } from "../../../../ai/config.ts";
import { resolveModelTarget } from "../../../../ai/providers/index.ts";
import type { BusinessTree, BusinessTreeResponse } from "../tree-contract.ts";
import type { PublicBusinessFlow } from "../../../../foundation/financials/business-flow-contract.ts";
import { issuerNames, readBusinessTree } from "../tree-runtime.ts";
import { sha256 } from "../../../../lib/sha256.ts";
import { companyName } from "../../../../lib/catalog/issuer-directory.ts";
import { requireDb } from "../../../../core.ts";
import { featureTickersFor } from "../../../../foundation/financials/data/company-policy.ts";
import { readCompletePublicationForTicker } from "../../../../foundation/financials/data/publication.ts";
import { SecModelOutputError } from "../../../../ai/model-stream.ts";
import { callWorkerSecModel, type AnalysisEnv } from "../../../../operations.ts";
import type { PiLoaded } from "../../../../ai/pi/host.ts";
import { sessionRunner, type SessionRunner } from "../../../../ai/pi/runs.ts";
import { auxCallsFromUsageRows, buildArticleTrace, saveArticleTrace, type AiUsageTraceRow } from "../../../../ai/runs/article-trace.ts";
import type { TracePromptContext, TraceStep } from "../../../../ai/runs/article-trace-contract.ts";
import { SEC_MODEL_OUTPUT_TOKENS } from "../../../../lib/retry-policy.ts";
import { TREE_LIMITS } from "../tree-runtime.ts";
import { AnalysisRequestError } from "../../../../lib/errors.ts";
import { researchSearch } from "../../../../ai/web-search/research-search.ts";
import { D1CacheStore } from "../../../../foundation/storage/sec-cache.ts";
import type { WorkflowStepLike } from "../../../../lib/workflow-core.ts";
import { AiRunStore } from "../../../../ai/runs/store.ts";
import {
  runBusinessTree,
  TREE_BUDGET,
  treeRecipe,
  type BranchStatic,
  type TreeBusiness,
  type TreeSpec,
  type TreeState,
} from "./agent.ts";
import { treeLibrary } from "./source.ts";
import { publicationOutboxStatements } from "../../../../foundation/publishing/publication/publish.ts";
import { TICKER_PATTERN } from "../../../../foundation/financials/runtime/policy.ts";

/** Changing the prompt, the harness or the output contract researches every company once more. */
/**
 * v15: the review gets the harness's placement rules and logs its verdicts, a struck node's children move up, and reads
 * carry the filing's section headings, which place a product described under its line's heading.
 * v14: after the review, a describe stage writes the descriptions that are missing or were struck from the read passages
 * naming each node, and a second review judges them. v13: names match word for word with punctuation ignored (`("SASE") platform`), and a name loses a leading "Our".
 * v12: a product's passage may name its category line by the line's own words, a name refused twice is told to be left
 * out, up to eight calls run per turn, and lines with fewer than two products are asked once for more. v11: a list sharing its last word names each member ("online and physical stores"), the company's own filing names the
 * company, products carry proper names, rejections say which check failed, and lines that charge are still asked for
 * products. v10: the loop acts through Claude tools, its exchange only growing. v9 asked for a JSON decision in text, which Claude
 * wrapped in prose or answered with a tool call (invalid_json, ended with tool_use); v7 and v8 asked for a written
 * "thought", which it declined as extracting its reasoning (refusal, reasoning_extraction).
 */
export const BUSINESS_TREE_VERSION = "business-tree.react.v15";
export const businessTreeCacheKey = (ticker: string) => `business-tree:v1:${ticker}`;
export type BusinessTreeParams = { ticker: string; fingerprint: string };

/** A region is where a business sells, not what it sells: breaking it into products would repeat the product lines once per region. */
const REGION = /americas|europe|emea|asia|pacific|china|japan|international|domestic|united\s?states|north\s?america|latin\s?america|geograph|region/i;

/**
 * The businesses the map draws for the newest quarter: its top-level segments with the children the statement discloses
 * under them. Regions are left out only when every segment at that level is one (a company organised purely by geography
 * sells the same lines everywhere); a company mixing regional and product segments (AMZN: North America, International,
 * AWS) has each broken down. Statements drawn as a bank or an insurer are not broken down here.
 */
export function treeBusinesses(flow: PublicBusinessFlow | null): { periodEnd: string; businesses: TreeBusiness[] } | null {
  const quarter = [...flow?.quarters ?? []].sort((a, b) => b.periodEnd.localeCompare(a.periodEnd))[0];
  if (!quarter || quarter.incomeModel === "financial" || quarter.incomeModel === "insurance") return null;
  const notAllRegions = <T extends { id: string; name: string }>(list: T[]) => list.every(s => REGION.test(`${s.id} ${s.name}`)) ? [] : list;
  const businesses = notAllRegions(quarter.segments)
    .map(s => ({ flowNodeId: s.id, name: s.name, children: notAllRegions(s.children ?? []).map(c => ({ flowNodeId: c.id, name: c.name })) }));
  return businesses.length ? { periodEnd: quarter.periodEnd, businesses: businesses.slice(0, 8) } : null;
}

export async function treeFingerprint(ticker: string, businesses: TreeBusiness[]): Promise<string> {
  return sha256(JSON.stringify({ version: BUSINESS_TREE_VERSION, ticker, businesses: businesses.map(b => [b.flowNodeId, b.name, b.children.map(c => [c.flowNodeId, c.name])]).sort() }));
}

async function readInput(env: AnalysisEnv, ticker: string) {
  const publication = await readCompletePublicationForTicker(requireDb(env), ticker);
  const flow = publication.status === "ready" ? publication.flow : null;
  const found = treeBusinesses(flow);
  const newest = [...flow?.quarters ?? []].sort((a, b) => b.periodEnd.localeCompare(a.periodEnd))[0];
  const filings = (newest?.sources ?? []).map(s => ({ url: s.url, title: s.title, publishedAt: s.publishedAt ?? null }));
  return { periodEnd: found?.periodEnd ?? null, businesses: found?.businesses ?? [], filings, fingerprint: found ? await treeFingerprint(ticker, found.businesses) : null };
}

/** The business list a run would break down now; null when the company has nothing to break down yet. */
export async function businessTreeFingerprint(env: AnalysisEnv, ticker: string): Promise<string | null> {
  return (await readInput(env, ticker)).fingerprint;
}

/** One business's session, rebuilt from its spec: the library and the web reader come from the env. */
export async function treeLoader(spec: TreeSpec, env: AnalysisEnv): Promise<PiLoaded<TreeState>> {
  if (env.AGENT_RUNTIME_MODE === "bash" && env.SANDBOX) {
    const operationId = `${spec.runId ?? spec.fingerprint.slice(0, 16)}:tree-b${spec.index + 1}`;
    const sandboxName = `tree:${operationId}`;
    const stub = env.SANDBOX.get(env.SANDBOX.idFromName(sandboxName)) as unknown as SandboxRpcStub;
    await stub.configureWebProxy(sandboxName, {
      operationId,
      ticker: spec.ticker,
      mode: "company",
      maxSearches: TREE_BUDGET.searches,
      maxWebReads: TREE_BUDGET.reads,
    });
    const exec = createDoSandboxExecutor(stub);
    const bashRecipe = treeBashRecipe({ env, spec, getExecutor: () => exec });
    return {
      recipe: bashRecipe as unknown as Recipe<TreeSpec, null, TreeState>,
      input: spec,
      providerId: effectiveProviderFor(env, "tree"),
      model: modelFor(env, "tree"),
      effort: reasoningFor(env, "tree"),
      ledger: { kind: "tree", ticker: spec.ticker, ...(spec.runId ? { runId: spec.runId } : {}) },
    };
  }
  const ctx: BranchStatic = {
    ticker: spec.ticker, companyName: spec.companyName, periodEnd: spec.periodEnd, businesses: [], filings: spec.filings, search: researchSearch(env),
    modelVersion: spec.modelVersion, fingerprint: spec.fingerprint, now: spec.now, filingLibrary: treeLibrary(env, spec.ticker, spec.filings, { headings: true, pinKey: spec.runId ?? spec.fingerprint }),
    // The reviews run after the session, in the run itself.
    model: { judge: async () => { throw new Error("business tree: no review inside a session"); } },
    run: async () => { throw new Error("business tree: no nested session"); },
    stage: (_name, work) => work(), scope: { scope: `spontra:business-tree:${spec.ticker}`, maxAgeMs: 7 * 24 * 60 * 60_000 },
    business: spec.business, index: spec.index, others: spec.others, single: spec.single,
  };
  return { recipe: treeRecipe(spec, ctx), input: spec, providerId: effectiveProviderFor(env, "tree"), model: modelFor(env, "tree"), effort: reasoningFor(env, "tree"),
    ledger: { kind: "tree", ticker: spec.ticker, ...(spec.runId ? { runId: spec.runId } : {}) } };
}

export async function executeBusinessTreeWorkflow(params: BusinessTreeParams, step: WorkflowStepLike, env: AnalysisEnv, fetcher: typeof fetch = fetch, runId?: string) {
  // Switched off in the admin after the run was scheduled: nothing to write, and nothing that failed.
  // The `tree` feature's companies after the admin's switches (company-policy.ts).
  if (!featureTickersFor(env, "tree").includes(params.ticker) || env.BUSINESS_TREE_ENABLED === "false") return { status: "superseded" };
  const modelVersion = modelFor(env, "tree");
  const providerId = effectiveProviderFor(env, "tree");
  const tuning = { providerId, reasoning: reasoningFor(env, "tree"), ticker: params.ticker, runId };
  const now = await step.do("tree-time", async () => new Date().toISOString());
  const input = await step.do("tree-input", () => readInput(env, params.ticker));
  // The business list changed after scheduling; the next sweep starts a run for the new list.
  if (input.fingerprint !== params.fingerprint || !input.periodEnd) return { status: "superseded" };
  const collectedSteps: TraceStep[] = [];
  const promptContexts: TracePromptContext[] = [];
  const baseRun = sessionRunner(env, step);
  const trackedRun: SessionRunner = async <O, S = unknown>(kind: string, spec: unknown, opening: string, operationId: string) => {
    const outcome = await baseRun<O, S>(kind, spec, opening, operationId);
    const branchName = (spec as { business?: { name?: string } })?.business?.name;
    if (outcome.promptContext) {
      promptContexts.push({
        ...outcome.promptContext,
        label: branchName ? `${branchName} · 业务脑图拆解` : "业务脑图拆解",
        limits: {
          ...outcome.promptContext.limits,
          extraRules: [
            { label: "搜索预算", value: `${TREE_BUDGET.searches} 次 search_web` },
            { label: "阅读预算", value: `${TREE_BUDGET.reads} 次 read` },
            { label: "树深度上限", value: `${TREE_LIMITS.depth} 层` },
            { label: "锚定要求", value: `所有节点必须附带原文逐字引文（≤ ${TREE_LIMITS.anchor} 字）` },
          ],
        },
      });
    }
    for (const s of outcome.turnTraces ?? []) {
      collectedSteps.push({
        ...s,
        step: collectedSteps.length + 1,
        phase: branchName ? `${branchName} · ${s.phase}` : s.phase,
      });
    }
    return outcome;
  };
  const judgeSteps: TraceStep[] = [];
  const tree = await runBusinessTree({
    ticker: params.ticker, companyName: issuerNames(await companyName(requireDb(env), params.ticker) ?? params.ticker)[0]!, periodEnd: input.periodEnd, businesses: input.businesses,
    filings: input.filings, search: researchSearch(env, runId ? { runId, kind: "tree" } : undefined), modelVersion, fingerprint: params.fingerprint, now,
    // SEC filings are read from the filing library; the web search is left for vendor pages.
    filingLibrary: treeLibrary(env, params.ticker, input.filings, { headings: true, pinKey: runId ?? params.fingerprint }),
    // A broken or stalled reply is the turn gone wrong, which the loop answers; HTTP failures and timeouts still retry the step.
    model: {
      judge: async (stage, system, payload) => {
        const startedAt = new Date().toISOString();
        const contextId = `tree-judge:${stage}`;
        const fullSystem = `${system}\nReturn one valid JSON object only.`;
        const rawPayload = JSON.stringify(payload);
        if (!promptContexts.some(c => c.id === contextId)) {
          promptContexts.push({
            id: contextId,
            source: "captured",
            phase: stage,
            label: `业务脑图辅助评审 (${stage})`,
            model: modelVersion,
            effort: tuning.reasoning,
            systemPrompt: fullSystem.slice(0, 80_000),
            systemPromptChars: fullSystem.length,
            ...(fullSystem.length > 80_000 ? { systemPromptTruncated: true } : {}),
            limits: {
              wallMs: 5 * 60_000,
              maxOutputTokens: SEC_MODEL_OUTPUT_TOKENS,
              outputFormat: "json_object",
            },
          });
        }
        let captured: Readonly<Record<string, unknown>> | null = null;
        try {
          const res = await callWorkerSecModel(env, fetcher, stage, system, payload, modelVersion, 5 * 60_000, {
            ...tuning,
            captureReasoning: true,
            onMetrics: m => { captured = m; },
          });
          judgeSteps.push({
            step: judgeSteps.length + 1,
            phase: stage,
            kind: "aux-model",
            model: modelVersion,
            provider: resolveModelTarget(env, modelVersion, { providerId }).providerId,
            effort: tuning.reasoning,
            startedAt,
            endedAt: new Date().toISOString(),
            llmDurationMs: Number(captured?.["elapsedMs"] ?? 0),
            toolDurationMs: 0,
            totalDurationMs: Number(captured?.["elapsedMs"] ?? 0),
            usage: { inputTokens: 0, cachedTokens: 0, uncachedInputTokens: 0, outputTokens: 0, reasoningTokens: null, totalTokens: 0 },
            thinking: typeof captured?.["reasoningText"] === "string" ? captured["reasoningText"] : "",
            text: JSON.stringify(res).slice(0, 4000),
            tools: [],
            promptContextId: contextId,
            guidance: {
              source: "captured",
              promptContextId: contextId,
              userPrompt: rawPayload.slice(0, 24_000),
              userPromptChars: rawPayload.length,
              ...(rawPayload.length > 24_000 ? { userPromptTruncated: true } : {}),
            },
          });
          return res;
        }
        catch (error) { if (error instanceof SecModelOutputError) return {}; throw error; }
      },
    },
    stage: (name, callback) => step.do(`tree-${name}`, callback),
    run: trackedRun, ...(runId ? { runId } : {}),
  });
  if (!readBusinessTree(tree, params.ticker, { research: true })) throw new Error("Business tree failed its public contract.");
  await step.do("tree-publish", async () => {
    const db = requireDb(env);
    // The publication and its event commit together.
    await db.batch([
      db.prepare("INSERT INTO sec_cache (cache_key, payload, fetched_at) VALUES (?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at")
        .bind(businessTreeCacheKey(params.ticker), JSON.stringify(tree), now),
      ...publicationOutboxStatements(db, { type: "tree.published", ticker: params.ticker }, now),
    ]);
    await new AiRunStore(requireDb(env)).saveVersion("tree", params.ticker, tree, now);
    const traceRunId = runId ?? `tree-${params.ticker}-${tree.generatedAt}`;
    const usageRows = runId
      ? (await db.prepare(
          `SELECT at, stage, provider, model, reasoning, input_tokens, cached_tokens, output_tokens, reasoning_tokens, duration_ms, outcome, search_calls
           FROM ai_usage WHERE run_id = ? ORDER BY at, id`,
        ).bind(runId).all<AiUsageTraceRow>().catch(() => ({ results: [] as AiUsageTraceRow[] }))).results
      : [];
    const usedJudges = new Set<TraceStep>();
    const auxCalls = auxCallsFromUsageRows(usageRows, {
      excludeStages: [/^tree-t\d+$/],
      excludeModels: ["search-fetch-api"],
    }).map((call, idx) => {
      const match = judgeSteps.find(j => j.phase === call.phase && !usedJudges.has(j));
      if (match) {
        usedJudges.add(match);
        const { thinkingUnavailableReason: _drop, ...rest } = call;
        void _drop;
        return {
          ...rest,
          step: idx + 1,
          thinking: match.thinking,
          text: match.text,
          ...(match.promptContextId ? { promptContextId: match.promptContextId } : {}),
          ...(match.guidance ? { guidance: match.guidance } : {}),
        };
      }
      return call;
    });
    await saveArticleTrace(env, buildArticleTrace({
      traceId: traceRunId,
      runId: traceRunId,
      articleKind: "business-tree",
      ticker: params.ticker,
      articleKey: params.ticker,
      articleVersion: tree.generatedAt,
      subjectLabel: `${params.ticker} 业务脑图`,
      profile: "business-tree",
      mode: "rewrite",
      status: "published",
      settledBy: "agent",
      model: modelVersion,
      effort: tuning.reasoning,
      startedAt: now,
      endedAt: new Date().toISOString(),
      blocks: tree.branches.length,
      promptFidelity: "captured",
      promptContexts,
      steps: collectedSteps,
      auxCalls,
    }));
  });
  const nodes = (list: BusinessTree["branches"][number]["children"]): number => list.reduce((sum, n) => sum + 1 + nodes(n.children), 0);
  return { status: "ready", businesses: tree.branches.length, nodes: tree.branches.reduce((sum, b) => sum + nodes(b.children), 0), sources: tree.sources.length };
}


/**
 * Read-only: never starts research. A stored tree that fails validation reads as preparing. The operator's trace is left
 * out. `hidden` (the admin's switch is off, decided by the read route) answers hidden; the tree stays stored.
 */
export async function readBusinessTreeResponse(db: D1Database, rawTicker: string, options: { research?: boolean; hidden?: boolean } = {}): Promise<BusinessTreeResponse> {
  const ticker = rawTicker.trim().toUpperCase();
  if (!TICKER_PATTERN.test(ticker)) throw new AnalysisRequestError("INVALID_TICKER", "Invalid company ticker.");
  if (options.hidden) return { schemaVersion: "business-tree-response.v1", status: "hidden", tree: null };
  const stored = await new D1CacheStore(db).getCache<unknown>(businessTreeCacheKey(ticker));
  const tree = stored ? readBusinessTree(stored.payload, ticker, options) : null;
  return { schemaVersion: "business-tree-response.v1", status: tree ? "ready" : "preparing", tree };
}
