import { z } from "zod";
import { SecModelOutputError } from "../../../ai/model-stream.ts";
import type { SearchProvider } from "../../../ai/web-search/types.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { InquiryRequest, InquirySource } from "./contract.ts";
import { actionSchema, newNotebook, researchTools, type Evidence, type Notebook, type Actions } from "./evidence.ts";
import { decidePrompt, planPrompt } from "./prompts.ts";

const description = z.string().trim().min(2).max(360);
const planSchema = actionSchema.extend({
  companies: actionSchema.shape.companies.unwrap().min(1),
  tests: z.array(z.object({ claim: description, test: description, refute: description })).min(2).max(4),
});
const decisionSchema = actionSchema.extend({
  gap: description, done: z.boolean(),
  keep: z.array(z.number().int().positive()).max(84).default([]),
});
type Plan = z.infer<typeof planSchema>;
export type Ask = (stage: "plan" | "investigate" | "draft" | "review" | "revise", prompt: string, input: unknown, maxTokens: number) => Promise<unknown>;
export type InquiryWriteCheckpoint = {
  attempt: number;
  reviews: number;
  issues: string[];
  previous?: unknown;
  pendingDraft?: { raw: unknown; draftRevision: number };
};
export type Investigation = {
  version: 2; plan: Plan; book: Notebook;
  decisions: Array<z.infer<typeof decisionSchema>>;
  applied: number; complete: boolean;
  writeState?: InquiryWriteCheckpoint;
};
export type Study = Evidence & Pick<Plan, "tests">;

async function inventory(db: D1Database) {
  return (await db.prepare("SELECT json_extract(payload,'$.ref.ticker') AS ticker, MAX(json_extract(payload,'$.filing.reportDate')) AS latestPeriod " +
    "FROM sec_cache WHERE cache_key >= 'filing-material:state:v1:' AND cache_key < 'filing-material:state:v1;' AND json_extract(payload,'$.status') = 'ready' " +
    "AND json_extract(payload,'$.filing.form') IN ('10-K','10-Q','20-F','40-F') GROUP BY 1 ORDER BY 2 DESC,1 LIMIT 200")
    .all<{ticker: string; latestPeriod: string}>()).results;
}

export function compactSource(s: InquirySource, preview = false) {
  const center = Math.min(390, Math.floor(s.text.length / 2));
  const text = preview && s.text.length > 310 ? s.text.slice(0,90) + " … " + s.text.slice(Math.max(90,center-100),center+100) : s.text;
  return { id: s.id, kind: s.kind ?? "filing", ticker: s.ticker || undefined, form: s.form, reportDate: s.reportDate || undefined,
    filingDate: s.filingDate || undefined, host: new URL(s.url).hostname, title: s.title, publishedAt: s.publishedAt,
    retrievedAt: s.retrievedAt?.slice(0,10), text };
}

// The writer gets a bounded selection, including multiple perspectives and
// fresh follow-ups even when the previous decision used all its keep slots.
export function selectEvidence(state: Investigation): Study {
  const { book, plan, decisions } = state;
  const byId = new Map(book.sources.map(s => [s.id, s]));
  const ids = new Set<number>();
  const latest = decisions.at(-1);
  for (const id of latest?.keep.slice(0,16) ?? []) if (byId.has(id)) ids.add(id);
  const buckets = new Map<string, InquirySource[]>();
  for (const source of book.sources) {
    const key = source.kind === "web" ? source.url : source.kind + "-" + source.ticker;
    const list = buckets.get(key) ?? [];
    list.push(source);
    buckets.set(key,list);
  }
  for (const list of buckets.values()) ids.add(list[0]!.id);
  for (const id of latest?.keep ?? []) if (byId.has(id)) ids.add(id);
  for (let i = 1; i <= book.sources.length && ids.size < 42; i++) {
    for (const list of buckets.values()) if (list[i]) ids.add(list[i]!.id);
  }
  const sources = [...ids].slice(0,42).map(id => byId.get(id)!);
  return { tests: plan.tests, sources, primaryTicker: book.primaryTicker, gaps: [...new Set(book.gaps)].slice(0,12) };
}

export async function investigate(input: {
  env: AnalysisEnv; request: InquiryRequest; ask: Ask; web: SearchProvider | null; maxSearches: number;
  signal: AbortSignal; saved?: Investigation; save: (state: Investigation) => void;
  onCollect?: () => void;
}): Promise<Study> {
  const { env, request, web, ask, signal, maxSearches, save } = input;
  const { topic, scope, asOf } = request;
  const initial = { topic, scope, asOf, searchesAvailable: web ? maxSearches : 0 };
  let repaired = false;
  async function decide<T>(stage: "plan" | "investigate", prompt: string, payload: unknown, schema: z.ZodType<T>): Promise<T> {
    try {
      return schema.parse(await ask(stage, prompt, payload, stage === "plan" ? 8192 : 6500));
    } catch (error) {
      if (repaired || !(error instanceof z.ZodError || error instanceof SecModelOutputError)) throw error;
      repaired = true;
      const correction = error instanceof z.ZodError
        ? error.issues.map(i => i.path.join(".") + " " + i.message).join(", ").slice(0, 500)
        : "请精简输出，确保返回完整 JSON。";
      return schema.parse(await ask(stage, prompt, { payload, correction }, 8192));
    }
  }
  let state = input.saved;
  if (!state || state.version !== 2) {
    const plan = await decide("plan", planPrompt, { ...initial, available: await inventory(env.DB!) }, planSchema);
    const book = newNotebook();
    if (scope === "company") book.primaryTicker = plan.companies[0]?.ticker;
    if (!web) book.gaps.push("公开网页检索不可用，本次仅核对现有申报与电话会。");
    state = { version: 2, plan, book, decisions: [], applied: 0, complete: false };
    save(state);
  }
  const { book, plan, decisions } = state;
  const tools = researchTools(env,request,book,web,maxSearches,signal,input.onCollect);
  // Plan → observe → choose another action or stop. Save the action before
  // executing and its receipts afterwards so a wake resumes at the right step.
  const maxRounds = 4;
  while (!state.complete) {
    signal.throwIfAborted();
    const action: Actions = decisions.at(-1) ?? plan;
    if (state.applied === decisions.length) {
      const count = await tools.run(action);
      state.applied++;
      if (!count && decisions.length) state.complete = true;
      save(state);
    }
    const remaining = tools.capacity();
    if (state.complete || decisions.length >= maxRounds || remaining.passages <= 0 ||
        remaining.lookups + remaining.reads + remaining.searches === 0) break;
    const current = decisions.at(-1);
    const retained = new Set(current?.keep ?? []);
    const consulted = new Set(book.reads.map(key => JSON.parse(key)[0] as number));
    const payload = {
      ...initial, tests: plan.tests, remaining, roundsIncludingThis: maxRounds-decisions.length,
      previous: book.log, gaps: book.gaps, previousCheck: decisions.at(-1)?.gap,
      leads: book.leads.map(({ hit, title, url, publishedAt, preview }) =>
        ({ hit, title: title.slice(0,105), host: new URL(url).hostname, publishedAt, preview: consulted.has(hit) ? undefined : preview.slice(0,126) })),
      evidence: book.sources.map((s,i) => {
        if (!current || retained.has(s.id) || i >= book.sources.length-18) return compactSource(s,true);
        return { id:s.id, source:s.ticker || new URL(s.url).hostname, kind:s.kind, date:s.reportDate, text:s.text.slice(0,85) };
      }),
    };
    const decision = await decide("investigate", decidePrompt, payload, decisionSchema);
    decisions.push(decision);
    state.complete = decision.done;
    save(state);
  }
  state.complete = true;
  if (book.requested.length && !book.sources.some(s => s.kind === "web")) {
    book.gaps.push("未获得可引用的外部网页正文，搜索摘要未作为证据。");
  }
  save(state);
  return selectEvidence(state);
}
