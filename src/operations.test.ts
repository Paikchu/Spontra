import assert from "node:assert/strict";
import test from "node:test";
import { callWorkerSecModel, type AnalysisEnv } from "./operations.ts";

// Exercise the real request builder and streaming parser without network or production bindings.
test("a model request serializes its evidence once for both the wire payload and usage metrics", async () => {
  const evidence = { rows: [{ period: "FY27Q3", label: "营收", units: "USD million", value: 115800 }], text: "原文\n引用:🙂" };
  const expected = JSON.stringify(evidence);
  let serializations = 0;
  const payload = { toJSON() { serializations++; return evidence; } };
  let requests = 0;
  let inputCharacters: unknown;
  const environment = { DEEPSEEK_API_KEY: "fixture-not-a-real-key", SEC_ANALYSIS_MODEL: "deepseek-chat" } as AnalysisEnv;
  const fetcher: typeof fetch = async (_input, init) => {
    requests++;
    const request = JSON.parse(String(init?.body));
    assert.equal(request.messages[0].content, "Analyze fixture\nReturn one valid JSON object only.");
    assert.equal(request.messages[1].content, expected);
    const chunk = { id: "fixture", object: "chat.completion.chunk", created: 0, model: "deepseek-chat", choices: [{ index: 0, delta: { content: '{"ok":true}' }, finish_reason: "stop" }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  };
  const value = await callWorkerSecModel(environment, fetcher, "fixture", "Analyze fixture", payload, "deepseek-chat", 1000, {
    onMetrics: metrics => { inputCharacters = metrics.inputCharacters; },
  });
  assert.deepEqual(value, { ok: true });
  assert.equal(requests, 1);
  assert.equal(inputCharacters, expected.length);
  assert.equal(serializations, 1);
});

test("callWorkerSecModel rejects missing API key before creating timers", async () => {
  const originalSetTimeout = globalThis.setTimeout;
  let scheduled = 0;
  globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
    scheduled += 1;
    return originalSetTimeout(...args);
  }) as typeof setTimeout;
  try {
    await assert.rejects(
      () => callWorkerSecModel({} as AnalysisEnv, fetch, "no-key", "Analyze", { ok: true }, "deepseek-chat", 5_000),
      /API key|密钥/i,
    );
    assert.equal(scheduled, 0);
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }
});
