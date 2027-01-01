import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SecModelHttpError } from "../model-recovery.ts";
import { SecModelOutputError } from "../model-stream.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { callPiJsonModel } from "./json-model.ts";

function sseResponse(chunks: unknown[]): Response {
  const body = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

describe("callPiJsonModel", () => {
  it("serializes payload once, enables json_object on DeepSeek, and forwards cached token metrics", async () => {
    const payloadData = { rows: [{ label: "营收", value: 42 }] };
    const expected = JSON.stringify(payloadData);
    let serializations = 0;
    const payload = { toJSON() { serializations += 1; return payloadData; } };
    let capturedBody: Record<string, unknown> = {};
    let metrics: Readonly<Record<string, unknown>> = {};
    const env = { DEEPSEEK_API_KEY: "ds-test-key", SEC_ANALYSIS_MODEL: "deepseek-flash" } as AnalysisEnv;

    const fetcher: typeof fetch = async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return sseResponse([
        {
          id: "c1",
          object: "chat.completion.chunk",
          model: "deepseek-flash",
          choices: [{ index: 0, delta: { content: '{"ok":true}' }, finish_reason: "stop" }],
          usage: {
            prompt_tokens: 140,
            completion_tokens: 30,
            prompt_tokens_details: { cached_tokens: 100 },
          },
        },
      ]);
    };

    const result = await callPiJsonModel(env, fetcher, "unit", "System prompt", payload, "deepseek-flash", 5_000, {
      reasoning: "off",
      onMetrics(m) { metrics = m; },
    });

    assert.deepEqual(result, { ok: true });
    assert.equal(serializations, 1);
    assert.deepEqual(capturedBody.response_format, { type: "json_object" });
    assert.deepEqual(capturedBody.thinking, { type: "disabled" });
    const messages = capturedBody.messages as Array<{ role: string; content: string }>;
    assert.equal(messages[0]?.content, "System prompt\nReturn one valid JSON object only.");
    assert.equal(messages[1]?.content, expected);
    assert.equal(metrics.inputCharacters, expected.length);
    assert.deepEqual(metrics.usage, {
      prompt_tokens: 140,
      completion_tokens: 30,
      prompt_tokens_details: { cached_tokens: 100 },
    });
  });

  it("omits response_format on OpenRouter providers", async () => {
    let capturedBody: Record<string, unknown> = {};
    const env = {
      OPENROUTER_API_KEY: "or-test-key",
      AI_PROVIDERS: JSON.stringify([
        {
          providerId: "openrouter",
          name: "OpenRouter",
          baseUrl: "https://openrouter.ai/api/v1",
          apiKey: "",
          modelName: "test/model",
          defaultAnalysisModel: "test/model",
          defaultReasoningModel: "test/model",
          supportedEfforts: ["low", "high"],
          defaultEffort: "low",
          effortSource: "api",
          isActive: true,
          enabled: true,
          sortOrder: 0,
          updatedAt: "2026-12-01T00:00:00Z",
        },
      ]),
    } as AnalysisEnv;

    const fetcher: typeof fetch = async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return sseResponse([
        {
          id: "c2",
          object: "chat.completion.chunk",
          model: "test/model",
          choices: [{ index: 0, delta: { content: '{"pass":true}' }, finish_reason: "stop" }],
        },
      ]);
    };

    const result = await callPiJsonModel(env, fetcher, "or-unit", "Review", { a: 1 }, "test/model", 5_000, {
      providerId: "openrouter",
      reasoning: "low",
    });

    assert.deepEqual(result, { pass: true });
    assert.equal("response_format" in capturedBody, false);
  });

  it("maps finish_reason length to output_token_limit and invalid JSON to invalid_json", async () => {
    const env = { DEEPSEEK_API_KEY: "ds-test-key", SEC_ANALYSIS_MODEL: "deepseek-flash" } as AnalysisEnv;

    await assert.rejects(
      callPiJsonModel(
        env,
        async () => sseResponse([{
          id: "c3",
          object: "chat.completion.chunk",
          model: "deepseek-flash",
          choices: [{ index: 0, delta: { content: '{"partial":' }, finish_reason: "length" }],
        }]),
        "len-test",
        "Sys",
        {},
        "deepseek-flash",
        5_000,
      ),
      (err: unknown) => err instanceof SecModelOutputError && err.code === "output_token_limit",
    );

    await assert.rejects(
      callPiJsonModel(
        env,
        async () => sseResponse([{
          id: "c4",
          object: "chat.completion.chunk",
          model: "deepseek-flash",
          choices: [{ index: 0, delta: { content: "not json" }, finish_reason: "stop" }],
        }]),
        "json-test",
        "Sys",
        {},
        "deepseek-flash",
        5_000,
      ),
      (err: unknown) => err instanceof SecModelOutputError && err.code === "invalid_json",
    );
  });

  it("maps HTTP 402/429 to SecModelHttpError and redacts the API key", async () => {
    const secret = "ds-super-secret-value-12345";
    const env = { DEEPSEEK_API_KEY: secret, SEC_ANALYSIS_MODEL: "deepseek-flash" } as AnalysisEnv;

    await assert.rejects(
      callPiJsonModel(
        env,
        async () => new Response(JSON.stringify({
          error: { message: `Budget exceeded for ${secret}`, code: "in_flight_budget_exhausted" },
        }), { status: 402, headers: { "content-type": "application/json" } }),
        "http-402",
        "Sys",
        {},
        "deepseek-flash",
        5_000,
      ),
      (err: unknown) =>
        err instanceof SecModelHttpError
        && err.status === 402
        && err.providerCode === "in_flight_budget_exhausted"
        && !err.message.includes(secret)
        && err.message.includes("[redacted]"),
    );

    await assert.rejects(
      callPiJsonModel(
        env,
        async () => new Response(JSON.stringify({ error: { message: "Rate limited" } }), {
          status: 429,
          headers: { "content-type": "application/json" },
        }),
        "http-429",
        "Sys",
        {},
        "deepseek-flash",
        5_000,
      ),
      (err: unknown) => err instanceof SecModelHttpError && err.status === 429,
    );
  });

  it("aborts when execution budget expires", async () => {
    const env = { DEEPSEEK_API_KEY: "ds-test-key", SEC_ANALYSIS_MODEL: "deepseek-flash" } as AnalysisEnv;

    await assert.rejects(
      callPiJsonModel(
        env,
        async (_input, init) => new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
        }),
        "timeout-test",
        "Sys",
        {},
        "deepseek-flash",
        60,
      ),
      /model-timeout:execution-budget/,
    );
  });
});
