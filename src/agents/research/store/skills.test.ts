import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test, type TestContext } from "node:test";
import type { AnalysisEnv } from "../../../operations.ts";
import { skillTools } from "../skills/registry.ts";
import { researchToolGuide } from "../tools/guide.ts";
import { plannerInstructions } from "../planner.ts";
import { usesBuiltInBusinessReport } from "../skills/business/report.ts";
import { sha256 } from "../../../lib/sha256.ts";
import { buildDefaultSkillConfig, getActiveResearchSkill, getResearchSkillVersion, saveResearchSkill } from "./skills.ts";

const readMigration = (name: string) => readFileSync(new URL(`../../../../migrations/${name}.sql`, import.meta.url), "utf8");
const upgrade = readMigration("0096_upgrade_business_research");
const originalDigest = "5fe0d62b092dd7a98caa56b505556d9a94b8141df220586966b617f2f29e7127";
const mainDigest = "4cf867354d420997cec6bf9efd8a374789f7a23f187b2f7ffe1ee86c2d73a8f4";
const v2Digest = "a489e2cf2ad9aeb983482ad7e842280a8dd843fb5b0e7ba4893119b3942af8be";
const env = {} as AnalysisEnv;

function setup(t: TestContext) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(readMigration("0089_research_agent_v2").split("-- Drop retired")[0]!);
  const db = {
    prepare(query: string) {
      return { bind: (...args: SQLInputValue[]) => ({
        first: async () => sql.prepare(query).get(...args) ?? null,
        run: async () => sql.prepare(query).run(...args),
      }) };
    },
    batch: async (stmts: D1PreparedStatement[]) => Promise.all(stmts.map((stmt) => stmt.run())),
  } as unknown as D1Database;
  return { sql, db };
}

test("business defaults stay in memory and a later admin save cannot change an already selected default", async t => {
  const { sql, db } = setup(t);
  sql.exec(upgrade);
  const initial = await getActiveResearchSkill(db, env, "business");
  assert.equal(initial.version, 3);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM research_skills").get()?.n, 0);
  const saved = await saveResearchSkill(db, env, "business", { instructionsMd: "自定义", webSearchEnabled: false });
  assert.equal(saved.version, 4);
  assert.deepEqual(await getResearchSkillVersion(db, env, "business", initial.version), initial);
  assert.deepEqual(await getActiveResearchSkill(db, env, "business"), saved);
  const reset = await saveResearchSkill(db, env, "business", { resetToDefault: true });
  assert.equal(reset.version, 5);
  assert.equal(reset.instructionsMd, initial.instructionsMd);
  assert.equal(reset.defaultObjective, initial.defaultObjective);
  assert.equal((await saveResearchSkill(db, env, "earnings", {})).version, 1);
  assert.equal((await saveResearchSkill(db, env, "expectations", {})).version, 1);
});

test("migration upgrades exact business defaults and preserves edits, budgets, prior versions and other skills", async t => {
  const { sql, db } = setup(t);
  // Pin each prior release without duplicating the archived Markdown in tests.
  const source = upgrade.split("INSERT INTO research_skills")[0]!;
  const previous = sql.prepare(source + "SELECT * FROM defaults").get() as Record<string, string>;
  const goal = previous.old_goal!;
  const original = previous.original_instructions!;
  const main = previous.main_instructions!;
  const preview = previous.preview_instructions!;
  const current = buildDefaultSkillConfig(env, "business");
  assert.equal(await sha256(goal + "\n" + original), originalDigest);
  assert.equal(await sha256(goal + "\n" + main), mainDigest);
  assert.equal(await sha256(current.defaultObjective + "\n" + preview), v2Digest);
  assert.equal(previous.new_goal, current.defaultObjective);
  assert.equal(previous.new_instructions, current.instructionsMd);
  assert.equal(current.instructionsMd, readFileSync(new URL("../skills/business/SKILL.md", import.meta.url), "utf8").trim());

  const seed = sql.prepare(`
    INSERT INTO research_skills VALUES (?, ?, ?, '配置', 'provider', 'model', 'low', 0, 90000, 123456, 0, 0, ?, ?, 'admin', 'then')
  `);
  seed.run("earnings", 2, 1, goal, original);
  seed.run("expectations", 3, 1, goal, main);
  seed.run("business", 5, 0, goal, original);
  const earnings = await getActiveResearchSkill(db, env, "earnings");
  const expectations = await getActiveResearchSkill(db, env, "expectations");
  const inactive = await getResearchSkillVersion(db, env, "business", 5);
  for (const markdown of [original, main, preview, current.instructionsMd]) {
    for (const [objective, text] of [
      [goal, markdown], [goal, markdown + "自定义"], ["自定义目标", markdown], ["目标", "指令"],
    ] as const) {
      sql.exec("DELETE FROM research_skills WHERE skill_id = 'business' AND version <> 5");
      seed.run("business", 2, 1, objective, text);
      const before = await getActiveResearchSkill(db, env, "business");
      const replaceInstructions = [original, main, preview].includes(text);
      const changed = objective === goal || replaceInstructions;
      sql.exec(upgrade);
      sql.exec(upgrade);
      const actual = await getActiveResearchSkill(db, env, "business");
      assert.deepEqual(actual, {
        ...before,
        ...(changed ? { version: 6, updatedBy: "system", createdAt: actual.createdAt } : {}),
        defaultObjective: objective === goal ? current.defaultObjective : objective,
        instructionsMd: replaceInstructions ? current.instructionsMd : text,
      });
      assert.deepEqual(await getResearchSkillVersion(db, env, "business", 2), { ...before, isActive: !changed });
      assert.deepEqual(await getResearchSkillVersion(db, env, "business", 5), inactive);
      assert.deepEqual(await getActiveResearchSkill(db, env, "earnings"), earnings);
      assert.deepEqual(await getActiveResearchSkill(db, env, "expectations"), expectations);
    }
  }
});

test("a saved version keeps precedence over a matching run and upgrades above the reserved business default", async t => {
  const { sql, db } = setup(t);
  const source = upgrade.split("INSERT INTO research_skills")[0]!;
  const previous = sql.prepare(source + "SELECT main_instructions FROM defaults").get()!.main_instructions as string;
  const defaults = buildDefaultSkillConfig(env, "business");
  const seed = sql.prepare(`
    INSERT INTO research_skills VALUES ('business', ?, 1, '配置', 'provider', 'model', 'low', 0, 90000, 123456, 0, 0, '自定义目标', ?, 'admin', 'then')
  `);
  const run = sql.prepare(`
    INSERT INTO research_runs(run_id,skill_id,skill_version,trigger_mode,subject_key,ticker,objective,status,created_at,updated_at)
      VALUES('before','business',?,'admin','business:TEST','TEST','目标','planning','then','then')
  `);
  for (const [version, text] of [[1, previous], [2, previous], [3, previous], [3, previous + "补充"], [9, previous]] as const) {
    sql.exec("DELETE FROM research_skills; DELETE FROM research_runs;");
    run.run(version);
    seed.run(version, text);
    const original = await getActiveResearchSkill(db, env, "business");
    sql.exec(upgrade);
    sql.exec(upgrade);
    const expectedVersion = Math.max(version, defaults.version) + 1;
    const after = await getActiveResearchSkill(db, env, "business");
    assert.deepEqual(after, text !== previous ? original : {
      ...original, instructionsMd: defaults.instructionsMd, updatedBy: "system",
      version: expectedVersion, createdAt: after.createdAt,
    });
    assert.deepEqual(await getResearchSkillVersion(db, env, "business", version), {
      ...original, isActive: text !== previous,
    });
  }
});

test("implicit v1 and v2 retain their prompts alongside admin v3, leaving published reports untouched", async t => {
  const { sql, db } = setup(t);
  sql.exec(`
    INSERT INTO research_runs(run_id,skill_id,skill_version,trigger_mode,subject_key,ticker,objective,status,created_at,updated_at)
      VALUES('first','business',1,'admin','business:TEST','TEST','目标','planning','then','then'),
            ('second','business',2,'admin','business:TEST','TEST','目标','planning','then','then');
    INSERT INTO research_skills VALUES ('business',3,1,'配置','provider','model','low',0,90000,123456,0,0,'目标','独立指令','admin','then');
    INSERT INTO research_publications VALUES ('pub','business:TEST','business','TEST',NULL,1,'prior','旧版','摘要','[]','pub.md',NULL,'hash','then','then');
    INSERT INTO research_current_publications VALUES ('business:TEST','business','TEST',NULL,'pub',1,'then','then');
  `);
  const publications = sql.prepare("SELECT * FROM research_publications JOIN research_current_publications USING(publication_id)");
  const prior = publications.all();
  const admin = await getActiveResearchSkill(db, env, "business");
  sql.exec(upgrade);
  sql.exec(upgrade);
  assert.deepEqual(publications.all(), prior);
  assert.deepEqual(await getActiveResearchSkill(db, env, "business"), admin);
  assert.deepEqual(await getResearchSkillVersion(db, env, "business", 3), admin);
  for (const [version, digest] of [[1, mainDigest], [2, v2Digest]] as const) {
    const legacy = await getResearchSkillVersion(db, env, "business", version);
    assert.equal(legacy.version, version);
    assert.equal(legacy.isActive, false);
    assert.equal(legacy.isDefault, true);
    assert.equal(legacy.modelId, buildDefaultSkillConfig(env, "business").modelId);
    assert.equal(await sha256(legacy.defaultObjective + "\n" + legacy.instructionsMd), digest);
  }
});

test("a storage failure cannot silently re-enable web access on a saved business skill", async t => {
  const { db, sql } = setup(t);
  sql.exec("DROP TABLE research_skills");
  await assert.rejects(getActiveResearchSkill(db, env, "business"), /research_skills/);
  await assert.rejects(getResearchSkillVersion(db, env, "business", 2), /research_skills/);
});

test("admin saves, restores and resets instructions without changing the run's declared tools", async t => {
  const {db}=setup(t);
  const initial=await getActiveResearchSkill(db,env,"business");
  const edit=await saveResearchSkill(db,env,"business",{instructionsMd:initial.instructionsMd+"\n补查实际成交价。"});
  const rewritten=await saveResearchSkill(db,env,"business",{instructionsMd:"新目标只关注客户迁移。"});
  await saveResearchSkill(db,env,"business",{webSearchEnabled:false});
  assert.deepEqual(skillTools(await getActiveResearchSkill(db,env,"business")).business,["collectEvidence"]);
  for(const selected of [initial,edit,rewritten]){
    const restored=JSON.parse(JSON.stringify(await getResearchSkillVersion(db,env,"business",selected.version)));
    assert.equal(restored.instructionsMd,selected.instructionsMd);
    assert.deepEqual(skillTools(restored),skillTools(initial));
    assert.equal(researchToolGuide(restored,true),researchToolGuide(initial,true));
  }
  assert.match(plannerInstructions(rewritten),/新目标只关注客户迁移/);
  assert.match(plannerInstructions(rewritten),/businessLines/);
  assert.equal(usesBuiltInBusinessReport(rewritten),false);
  const reset=await saveResearchSkill(db,env,"business",{resetToDefault:true});
  assert.equal(usesBuiltInBusinessReport(reset),true);
  assert.deepEqual(skillTools(reset),skillTools(initial));
});

test("news uses the fast model, pins its default version and enforces short research limits", async t => {
  const { db, sql } = setup(t);
  const models = { SEC_ANALYSIS_MODEL: "fast", SEC_REASONING_MODEL: "long" } as AnalysisEnv;
  const initial = await getActiveResearchSkill(db, models, "news");
  assert.equal(initial.modelId, "fast");
  assert.equal(initial.reasoningEffort, "off");
  assert.equal(initial.maxWallMs, 90_000);
  assert.equal(initial.maxTokens, 48_000);
  assert.equal(initial.maxSearches, 3);
  assert.equal(initial.maxFollowupRounds, 0);
  assert.equal(initial.instructionsMd, readFileSync(new URL("../skills/news/SKILL.md", import.meta.url), "utf8").trim());
  assert.deepEqual(skillTools(initial).research, []);
  assert.deepEqual(skillTools(initial).sec, ["readFiling"]);
  assert.match(researchToolGuide(initial, true), /最多搜索 3 次，读取 3 个网页/);
  const saved = await saveResearchSkill(db, models, "news", {
    instructionsMd: "核实公告", reasoningEffort: "high", maxWallMs: 600_000, maxSearches: 99,
    maxTokens: 9_000_000, maxFollowupRounds: 5, webSearchEnabled: false,
  });
  assert.equal(saved.version, 2);
  assert.equal(saved.instructionsMd, "核实公告");
  assert.equal(saved.reasoningEffort, "off");
  assert.equal(saved.maxWallMs, 180_000);
  assert.equal(saved.maxTokens, 96_000);
  assert.equal(saved.maxSearches, 5);
  assert.equal(saved.maxFollowupRounds, 0);
  assert.deepEqual(skillTools(saved).web, []);
  assert.deepEqual(await getResearchSkillVersion(db, models, "news", 1), initial);
  sql.prepare("UPDATE research_skills SET max_searches = 40, max_followup_rounds = 20 WHERE skill_id = ?").run("news");
  assert.deepEqual(await getActiveResearchSkill(db, models, "news"), saved);
  const reset = await saveResearchSkill(db, models, "news", { resetToDefault: true });
  assert.equal(reset.version, 3);
  assert.equal(reset.maxTokens, 48_000);
  assert.equal(reset.instructionsMd, initial.instructionsMd);
  assert.equal((await getActiveResearchSkill(db, models, "business")).modelId, "long");
});
