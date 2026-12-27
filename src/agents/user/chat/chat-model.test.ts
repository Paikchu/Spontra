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
const caller = { userId: "test", email: "test@example.org", displayName: "Test", watchlist: [], hasPortfolioAccess: false };

function fixture(t: TestContext, options: {
  official?: boolean; guard404?: boolean; chat404?: boolean; noBackup?: boolean; backup404?: boolean;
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
  const settings = ["user-chat", "user-chat-guard"].map(tool => options.official
    ? { tool, provider_id: "deepseek", model: flash, effort: tool === "user-chat" ? "high" : "low" }
    : { tool, provider_id: "openrouter-muse", model: muse });
  const ledger: string[] = [];
  const DB = {
    prepare(query: string) {
      const all = async () => ({ results: query.includes("FROM ai_providers") ? providers :
        query.includes("FROM ai_tool_settings") ? settings : [] });
      return { all, bind: (...args: SQLInputValue[]) => ({
        all, first: async () => null,
        run: async () => {
          if (query.includes("INSERT INTO ai_usage")) ledger.push([args[4], args[5], args[13], args[16]].join("/"));
        },
      }) };
    },
  };
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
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
      return Response.json({ error: { message: "No endpoints found (private detail)", code: 404 } }, { status: 404 });
    }
    const content = guard ? JSON.stringify({ allowed: true, category: "industry_supply_chain" }) : "分析已完成";
    const chunk = { choices: [{ index: 0, delta: { content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 } };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  });
  const env = { DB, DEEPSEEK_API_KEY: options.official ? "test-flash" : undefined };
  const agent = new UserAgent({ storage, waitUntil() {} } as unknown as DurableObjectState, env as unknown as Env);
  t.after(async () => {
    await agent["piHarness"].dispose();
    sqlite.close();
  });
  const send = async (payload: object = { text: "能帮我分析一下目前的 AI 渗透率吗" }) => (await agent.onRequest(
    new Request("https://agent.local/messages", { method: "POST", body: JSON.stringify({ caller, clientMessageId: "a", ...payload }) }),
  )).text();
  return { sqlite, requests, ledger, send };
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
