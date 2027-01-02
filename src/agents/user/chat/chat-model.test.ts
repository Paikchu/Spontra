import assert from "node:assert/strict";
import * as modules from "node:module";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test, { type TestContext } from "node:test";

// Use the actual Pi harness, request budget, SQLite history and SSE adapter.
// Only the Worker host, D1 and HTTP providers are fixtures.
const host = "data:text/javascript," + encodeURIComponent(`export class Agent {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.lifecycle = { use(capability) {
      Object.defineProperty(capability, "lifecycle", {
        value: { storage: ctx.storage, ready: async () => {}, jobs: { push: async () => {} } }
      });
    }};
  }
}`);
const resolve: modules.ResolveHookSync = function resolve(id, context, next) {
  if (id === "agents" && context.parentURL?.endsWith("/durable-agent.ts")) return { shortCircuit: true, url: host };
  return next(id, context);
};
const hooks = modules.registerHooks?.({ resolve });
if (!hooks) modules.register("data:text/javascript," + encodeURIComponent(`const host=${JSON.stringify(host)};export ${resolve}`));
const { UserAgent } = await import("./durable-agent.ts");
hooks?.deregister();

const muse = "meta/muse-ember-1.1:free";
const flash = "deepseek-flash";
const luna = "gpt-6-luna";
const guardUrl = "https://api.openai.com/v1/chat/completions";
const chatUrl = "https://api.openai.com/v1/responses";
const caller = { userId: "test", email: "test@example.org", displayName: "Test", watchlist: [], hasPortfolioAccess: false };

function unavailable() {
  return Response.json({ error: { message: "No endpoints found (private detail)", code: 404 } }, { status: 404 });
}

function openAiStream(guard: boolean, followUp: boolean) {
  const stream = (...events: object[]) => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join("") +
    (guard ? "data: [DONE]\n\n" : ""), { headers: { "content-type": "text/event-stream" } });
  if (guard) {
    const content = JSON.stringify({ allowed: true, category: "portfolio_risk" });
    return stream(
      { choices: [{ index: 0, delta: { content }, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 10, completion_tokens: 4, completion_tokens_details: { reasoning_tokens: 0 } } },
    );
  }
  const text = "当前账户未开通持仓直连。";
  const item = followUp
    ? { type: "message", id: "msg_answer", role: "assistant", content: [{ type: "output_text", text, annotations: [] }] }
    : { type: "function_call", id: "fc_snapshot", call_id: "call_snapshot", name: "get_portfolio_snapshot", arguments: "{}" };
  const usage = { input_tokens: 35, input_tokens_details: { cached_tokens: 15 }, output_tokens: 12,
    output_tokens_details: { reasoning_tokens: 3 }, total_tokens: 47 };
  return stream(
    { type: "response.output_item.added", output_index: 0, item: { ...item, ...(followUp ? { content: [] } : { arguments: "" }) } },
    { type: followUp ? "response.output_text.delta" : "response.function_call_arguments.delta",
      output_index: 0, item_id: item.id, delta: followUp ? text : "{}" },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { id: "resp_" + item.id, status: "completed", output: [item], usage } },
  );
}

function fixture(t: TestContext, options: {
  official?: boolean; openai?: boolean; guard404?: boolean; chat404?: boolean; noBackup?: boolean; backup404?: boolean;
}) {
  const sqlite = new DatabaseSync(":memory:");
  const storage = {
    sql: {
      exec(query: string, ...args: (SQLInputValue | ArrayBuffer)[]) {
        if (query.trim().replace(/;$/, "").includes(";") && !args.length) {
          sqlite.exec(query);
          return { toArray: () => [], next: () => ({ done: true }) };
        }
        const rows = sqlite.prepare(query).all(...args.map(v => v instanceof ArrayBuffer ? new Uint8Array(v) : v));
        return Object.assign(rows.values(), { toArray: () => rows });
      },
    },
    async transaction<T>(work: () => Promise<T>) {
      sqlite.exec("BEGIN");
      try {
        const value = await work();
        sqlite.exec("COMMIT");
        return value;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  const providers = [
    { provider_id: "deepseek", base_url: "https://api.deepseek.com", default_analysis_model: flash,
      api_key: options.noBackup || options.official ? "" : "test-flash", supported_efforts: '["low","high","max"]', is_active: 0 },
    { provider_id: "openrouter-muse", base_url: "https://openrouter.ai/api/v1", default_analysis_model: muse,
      api_key: "test-muse", supported_efforts: '["minimal","medium"]', is_active: 1 },
  ];
  if (options.openai) providers.push({
    provider_id: "openai", base_url: "https://api.openai.com/v1", default_analysis_model: "gpt-6.1-terra",
    api_key: "", supported_efforts: '["off","low","medium","high"]', is_active: 0,
  });
  const settings = options.openai ? [] : ["user-chat", "user-chat-guard"].map(tool => options.official
    ? { tool, provider_id: "deepseek", model: flash, effort: tool === "user-chat" ? "high" : "low" }
    : { tool, provider_id: "openrouter-muse", model: muse });
  const ledger: string[] = [];
  const usage: SQLInputValue[][] = [];
  const DB = {
    prepare(query: string) {
      const all = async () => ({ results: query.includes("FROM ai_providers") ? providers :
        query.includes("FROM ai_tool_settings") ? settings : [] });
      return { all, bind: (...args: SQLInputValue[]) => ({
        all, first: async () => null,
        run: async () => {
          if (query.includes("INSERT INTO ai_usage")) {
            ledger.push([args[4], args[5], args[13], args[16]].join("/"));
            usage.push(args.slice(6, 12));
          }
        },
      }) };
    },
  };
  const requests: string[] = [];
  const openAiCalls: RequestInit[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (options.openai) {
      requests.push(String(input));
      openAiCalls.push(init);
      const guard = String(input) === guardUrl;
      if (guard ? options.guard404 : options.chat404) return unavailable();
      return openAiStream(guard, body.input?.some((item: { type: string }) => item.type === "function_call_output"));
    }
    const guard = body.messages[0].content.includes("strict financial-domain");
    const usingMuse = String(input).startsWith("https://openrouter.ai/");
    if (options.official) {
      assert.equal(String(input), "https://api.deepseek.com/chat/completions");
      assert.equal(body.reasoning_effort, guard ? "low" : "high");
      assert.equal(body.provider, undefined);
      if (!guard) assert.ok(body.tools?.some((tool: { function: { name: string } }) => tool.function.name === "web_search"));
    }
    assert.equal(body.model, usingMuse ? muse : flash);
    assert.equal(new Headers(init.headers).get("authorization"), usingMuse ? "Bearer test-muse" : "Bearer test-flash");
    assert.deepEqual(body.messages.map((m: { role: string }) => m.role), ["system", "user"]);
    requests.push((guard ? "guard/" : "chat/") + body.model);
    if (usingMuse ? (guard ? options.guard404 : options.chat404) : options.backup404) {
      return unavailable();
    }
    const content = guard ? JSON.stringify({ allowed: true, category: "industry_supply_chain" }) : "分析已完成";
    const chunk = { choices: [{ index: 0, delta: { content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 } };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  });
  const env = { DB, DEEPSEEK_API_KEY: options.official ? "test-flash" : undefined,
    OPENAI_API_KEY: options.openai ? "sk-unit-openai" : undefined };
  const agent = new UserAgent({ storage, waitUntil() {} } as unknown as DurableObjectState, env as unknown as Env);
  t.after(async () => {
    await agent["piHarness"].dispose();
    sqlite.close();
  });
  const send = async (payload: object = { text: "能帮我分析一下目前的 AI 渗透率吗" }) => (await agent.onRequest(
    new Request("https://agent.local/messages", { method: "POST", body: JSON.stringify({ caller, clientMessageId: "a", ...payload }) }),
  )).text();
  return { sqlite, requests, ledger, usage, openAiCalls, send };
}

test("OpenAI defaults stream a guarded tool round trip with the Worker key and record cached and reasoning tokens", async t => {
  const { requests, ledger, usage, openAiCalls, send } = fixture(t, { openai: true });
  const result = await send({ text: "我现在持有什么股票？" });
  assert.deepEqual(requests, [guardUrl, chatUrl, chatUrl]);
  const [guard, first, followUp] = openAiCalls.map(call => {
    assert.equal(new Headers(call.headers).get("authorization"), "Bearer sk-unit-openai");
    const body = JSON.parse(String(call.body));
    assert.equal(body.model, luna);
    assert.equal(body.stream, true);
    assert.equal(body.store, false);
    assert.equal(body.max_tokens, undefined);
    return body;
  });
  assert.equal(guard.reasoning_effort, "none");
  assert.equal(guard.max_completion_tokens, 2048);
  assert.equal(guard.stream_options.include_usage, true);
  assert.equal(guard.response_format.type, "json_object");
  for (const chat of [first, followUp]) {
    assert.equal(chat.reasoning.effort, "low");
    assert.ok(chat.max_output_tokens > 0);
  }
  assert.ok(first.tools.some((tool: { name: string }) => tool.name === "get_portfolio_snapshot"));
  const output = followUp.input.find((item: { type: string }) => item.type === "function_call_output");
  assert.equal(output.call_id, "call_snapshot");
  assert.equal(JSON.parse(output.output).available, false);
  assert.match(result, /event: tool_status\ndata: .*"toolName":"get_portfolio_snapshot".*"status":"done"/);
  // Short replies can complete before the first live draft update.
  assert.match(result, /event: bubble_done\ndata: .*当前账户未开通持仓直连。.*\n\nevent: done/);
  assert.deepEqual(ledger, ["user-chat-guard/openai/ok/a", "user-chat/openai/ok/a", "user-chat/openai/ok/a"]);
  assert.deepEqual(usage, [[luna, "off", 10, 0, 4, 0], [luna, "low", 35, 15, 12, 3], [luna, "low", 35, 15, 12, 3]]);
});

for (const guard404 of [true, false]) {
  test(`OpenAI ${guard404 ? "guard" : "chat"} errors never forward the user message to another provider`, async t => {
    const { requests, send } = fixture(t, { openai: true, guard404, chat404: true });
    const result = await send();
    assert.deepEqual(requests, guard404 ? [guardUrl] : [guardUrl, chatUrl]);
    assert.match(result, /event: error/);
    assert.doesNotMatch(result, /private detail|sk-unit-openai/);
  });
}

test("official chat and guard use the Worker key directly even when OpenRouter is globally active", async t => {
  const { requests, ledger, send } = fixture(t, { official: true });
  assert.match(await send(), /event: done/);
  assert.deepEqual(requests, ["guard/" + flash, "chat/" + flash]);
  assert.deepEqual(ledger, ["user-chat-guard/deepseek/ok/a", "user-chat/deepseek/ok/a"]);
});

test("a guard 404 skips the identical unavailable chat route without resubmitting the prompt", async t => {
  const { sqlite, requests, ledger, send } = fixture(t, { guard404: true, chat404: true });
  const result = await send();
  assert.match(result, /event: done/);
  assert.match(result, /分析已完成/);
  assert.match(await send(), /event: done/);
  assert.deepEqual(requests, ["guard/" + muse, "guard/" + flash, "chat/" + flash]);
  assert.deepEqual(ledger, ["user-chat-guard/openrouter-muse/error/a", "user-chat-guard/deepseek/ok/a", "user-chat/deepseek/ok/a"]);
  assert.deepEqual(sqlite.prepare("SELECT role FROM user_thread_items WHERE client_message_id='a' ORDER BY seq").all()
    .map(row => row.role), ["user", "assistant"]);
});

test("a chat-only 404 continues once and both attempts use the same budget and conversation", async t => {
  const { sqlite, requests, ledger, send } = fixture(t, { chat404: true });
  assert.match(await send(), /event: done/);
  assert.match(await send(), /event: done/);
  assert.deepEqual(requests, ["guard/" + muse, "chat/" + muse, "chat/" + flash]);
  assert.deepEqual(ledger.slice(1), ["user-chat/openrouter-muse/error/a", "user-chat/deepseek/ok/a"]);
  assert.deepEqual(sqlite.prepare("SELECT operation_id, reason FROM pi_request_meter ORDER BY id").all()
    .map(row => [row.operation_id, row.reason]), [["a", "error"], ["a", "stop"]]);
});

test("a healthy selected route stays selected", async t => {
  const { requests, send } = fixture(t, {});
  assert.match(await send(), /event: done/);
  assert.deepEqual(requests, ["guard/" + muse, "chat/" + muse]);
});

for (const noBackup of [true, false]) {
  test(`unavailable chat with ${noBackup ? "no backup" : "a failing backup"} returns a safe explanation`, async t => {
    const { requests, ledger, send } = fixture(t, { chat404: true, noBackup, backup404: true });
    const result = await send({ attachments: [{ kind: "macro_monitor", label: "宏观监控" }] });
    assert.match(result, /event: error/);
    assert.match(result, /当前分析模型不可用/);
    assert.doesNotMatch(result, /model_error|private detail|test-muse/);
    assert.deepEqual(requests, noBackup ? ["chat/" + muse] : ["chat/" + muse, "chat/" + flash]);
    assert.ok(ledger.every(row => row.endsWith("/error/a")));
  });
}
