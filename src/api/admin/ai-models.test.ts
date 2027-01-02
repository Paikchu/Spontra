import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { aiToolEnvironment, effectiveProviderFor, modelFor, reasoningFor } from "../../ai/config.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { migratedDatabase } from "../../pipeline/migrated-database.test-fixture.ts";
import { aiModelSettings, handleAiModelsAdminRequest } from "./ai-models.ts";
import { markInternalAdminRequest } from "./auth.ts";

test("UserAgent migration and Admin agree on Luna without changing shared models or later overrides", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const db = migratedDatabase(sql);
  const env = { DB: db, REPORT_ADMIN_PASSWORD: "fixture", OPENAI_API_KEY: "sk-unit-openai",
    DEEPSEEK_API_KEY: "test-flash", OPENROUTER_API_KEY: "test-muse" } as AnalysisEnv;
  const migration = readFileSync(new URL("../../../migrations/0108_user_agent_openai.sql", import.meta.url), "utf8");
  sql.exec(`
    INSERT INTO ai_providers (provider_id,display_name,base_url,default_analysis_model,default_reasoning_model,is_active,enabled,updated_at)
    VALUES ('openai','OpenAI','https://api.openai.com/v1','gpt-6.1-terra','gpt-6.1-terra',0,0,'old'),
           ('deepseek','DS','https://api.deepseek.com','deepseek-flash','deepseek-flash',1,1,'old'),
           ('openrouter-muse','Muse','https://openrouter.ai/api/v1','meta/muse-ember-1.1:free','meta/muse-ember-1.1:free',0,1,'old');
    INSERT INTO ai_tool_settings (tool,provider_id,model,effort,updated_at)
    VALUES ('user-chat','deepseek','deepseek-flash','high','old'),
           ('user-chat-guard','deepseek','deepseek-flash','low','old'),
           ('user-briefing','openrouter-muse','meta/muse-ember-1.1:free','medium','old'),
           ('portfolio-risk','deepseek','deepseek-flash','high','old');
  `);
  sql.exec(migration);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM ai_tool_settings WHERE updated_at='old'").get()?.n, 4);
  sql.exec("UPDATE ai_providers SET enabled=1 WHERE provider_id='openai'");
  assert.equal(modelFor(await aiToolEnvironment(env), "user-chat"), "deepseek-flash");
  sql.exec(migration);
  const runtime = await aiToolEnvironment(env);
  const admin = await aiModelSettings(db, env);
  assert.equal(admin.activeProvider, "deepseek");
  assert.equal(admin.providers.find(p => p.id === "openai")?.modelName, "gpt-6.1-terra");
  assert.equal(modelFor(runtime, "portfolio-risk"), "deepseek-flash");
  assert.equal(sql.prepare("SELECT updated_at FROM ai_tool_settings WHERE tool='portfolio-risk'").get()?.updated_at, "old");
  for (const tool of ["user-chat", "user-chat-guard", "user-briefing"] as const) {
    const row = admin.tools.find(r => r.tool === tool)!;
    const expected = ["openai", "gpt-6-luna", tool === "user-chat-guard" ? "off" : "low"];
    assert.deepEqual([effectiveProviderFor(runtime, tool), modelFor(runtime, tool), reasoningFor(runtime, tool)], expected);
    assert.deepEqual([row.providerId ?? row.defaultProviderId, row.model ?? row.defaultModel, row.effort ?? row.effectiveDefaultEffort], expected);
    assert.ok(row.allowedModelOptions?.some(opt => opt.key === "openai::gpt-6-luna"));
  }
  const select = async (providerId: string, model: string, effort: string) => {
    const request = new Request("https://admin.local/admin/ai/models/user-chat", {
      method: "POST", body: JSON.stringify({ providerId, model, effort }),
    });
    const response = await handleAiModelsAdminRequest(markInternalAdminRequest(request), env);
    assert.equal(response.status, 200);
    return aiToolEnvironment(env);
  };
  const override = await select("deepseek", "deepseek-flash", "low");
  sql.exec(migration);
  assert.equal(effectiveProviderFor(override, "user-chat"), "deepseek");
  assert.equal(modelFor(await aiToolEnvironment(env), "user-chat"), "deepseek-flash");
  const restored = await select("openai", "gpt-6-luna", "medium");
  assert.equal(modelFor(restored, "user-chat"), "gpt-6-luna");
  assert.equal(reasoningFor(restored, "user-chat"), "medium");
});
