import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildDefaultSkillConfig } from "../store/skills.ts";
import { buildOpeningPrompt, getSkillAdapter, resolveBeforeRequestSteer, targetDraftPath } from "./skill-adapters.ts";
import type { StateRow } from "./state-store.ts";

function makeMeterSql(spent = 0, last = 1000) {
  return {
    exec: () => ({ toArray: () => [{ spent, last }] }),
  } as unknown as SqlStorage;
}

function makeRow(overrides: Partial<StateRow> = {}): StateRow {
  return {
    k: 1,
    run_id: "r1",
    spec_json: "{}",
    skill_json: "{}",
    status: "running",
    plan_json: JSON.stringify({
      summary: "s",
      items: [
        { id: "q1", goal: "g1", status: "done", findings: ["f1"], openQuestions: [], sources: [] },
        { id: "q2", goal: "g2", status: "pending", findings: [], openQuestions: [], sources: [] },
      ],
    }),
    plan_revision: 1,
    followup_round: 0,
    progress_summary: null,
    sources_json: "[]",
    web_state_json: JSON.stringify({ used: { searches: 2, webReads: 3 }, hits: [], fetched: {} }),
    reading_json: null,
    guardrail_json: null,
    data_as_of: "2026-12-01",
    session_id: "1",
    conversation_id: "1",
    operation_id: "op",
    model_calls: 0,
    tokens_used: 0,
    searches_used: 2,
    execution_started_at: Date.now(),
    stopped: 0,
    updated_at: Date.now(),
    ...overrides,
  };
}

describe("research skill adapters", () => {
  it("keeps news isolated and valuation output limits preserved", () => {
    const news = getSkillAdapter("news");
    assert.equal(news.compactionEnabled, false);
    assert.equal(news.enableSubagents, false);
    assert.equal(news.usesMemory, false);
    assert.equal(news.maxOutputTokens, 2400);

    const valuation = getSkillAdapter("valuation");
    assert.equal(valuation.usesJournal, true);
    assert.equal(valuation.enableSubagents, false);
    assert.equal(valuation.usesMemory, false);
    assert.equal(valuation.maxOutputTokens, 32_768);
    assert.equal(targetDraftPath("valuation"), "/workspace/out/valuation.json");

    const business = getSkillAdapter("business");
    assert.equal(business.compactionEnabled, true);
    assert.equal(business.enableSubagents, true);
    assert.equal(business.usesMemory, true);
    assert.equal(targetDraftPath("business"), "/workspace/out/report.md");
  });

  it("steers business drafting based on evidence coverage and plan progress rather than a fixed turn number", () => {
    const skill = buildDefaultSkillConfig({} as never, "business");
    const ready = resolveBeforeRequestSteer({
      row: makeRow(),
      skill,
      sql: makeMeterSql(100_000, 10_000),
      turn: 7,
      elapsedMs: 30_000,
      hasDraft: false,
    });
    assert.match(ready.steer!, /已有多份正文/);

    const earlyPlan = resolveBeforeRequestSteer({
      row: makeRow({
        plan_json: JSON.stringify({
          summary: "s",
          items: [
            { id: "q1", goal: "g1", status: "pending", findings: [], openQuestions: [], sources: [] },
            { id: "q2", goal: "g2", status: "pending", findings: [], openQuestions: [], sources: [] },
          ],
        }),
      }),
      skill,
      sql: makeMeterSql(100_000, 10_000),
      turn: 7,
      elapsedMs: 30_000,
      hasDraft: false,
    });
    assert.equal(earlyPlan.steer, undefined);
  });

  it("keeps news opening prompt free of report.md and mentions memory only when mounted", () => {
    const newsSkill = buildDefaultSkillConfig({} as never, "news");
    const newsOpening = buildOpeningPrompt({
      spec: {
        runId: "r_news",
        skillId: "news",
        skillVersion: 1,
        triggerMode: "auto",
        pauseForPlanApproval: false,
        subjectKey: "news:article:x",
        ticker: "DEMO",
        accessionNumber: null,
        sourceFingerprint: "x",
        objective: "核查新闻",
        referenceInputs: [],
        parentRunId: null,
      },
      skill: newsSkill,
      plan: { summary: "", items: [] },
      toolGuide: "tools",
      contextSummary: "event",
      files: [],
      hasMemory: false,
    });
    assert.doesNotMatch(newsOpening, /report\.md|15–25|memory\.json/);

    const bizSkill = buildDefaultSkillConfig({} as never, "business");
    const bizOpening = buildOpeningPrompt({
      spec: {
        runId: "r_biz",
        skillId: "business",
        skillVersion: 3,
        triggerMode: "admin",
        pauseForPlanApproval: false,
        subjectKey: "business:DEMO",
        ticker: "DEMO",
        accessionNumber: null,
        sourceFingerprint: null,
        objective: "研究业务",
        referenceInputs: [],
        parentRunId: null,
      },
      skill: bizSkill,
      plan: { summary: "s", items: [{ id: "q1", goal: "g1", status: "pending", findings: [], openQuestions: [], sources: [] }] },
      toolGuide: "tools",
      contextSummary: "",
      files: [{ path: "/workspace/in/memory.json", content: "{}" }],
      hasMemory: true,
    });
    assert.match(bizOpening, /memory\.json/);
  });
});
