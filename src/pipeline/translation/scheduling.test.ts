import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { scheduledAnalysisPauses } from "../scheduled-analysis.ts";
import { translationScheduled } from "./scheduling.ts";

test("translation scheduling overrides only the requested ticker and task", async () => {
  const sql = new DatabaseSync(":memory:");
  sql.exec("CREATE TABLE scheduled_analysis_setting (id TEXT,enabled INTEGER,updated_at TEXT); INSERT INTO scheduled_analysis_setting VALUES ('global',0,'paused');");
  for (const name of ["0053_scheduled_analysis_company", "0084_scheduled_translation_company"]) {
    sql.exec(readFileSync("migrations/" + name + ".sql", "utf8"));
  }
  const db = { prepare: (query: string) => ({ all: async () => ({ results: sql.prepare(query).all() }) }) } as unknown as D1Database;
  sql.exec("INSERT INTO scheduled_analysis_company VALUES ('B',1,'on'); INSERT INTO scheduled_translation_company VALUES ('A',1,'on'),('B',0,'off');");
  const pauses = await scheduledAnalysisPauses(db);
  assert.equal(pauses.at("A"), "paused");
  assert.equal(pauses.at("A","valuation"), "paused");
  assert.equal(await translationScheduled({ DB: db }, "A"), true);
  assert.equal(await translationScheduled({ DB: db }, "B"), false);
  assert.equal(pauses.at("B"), null);
  assert.equal(await translationScheduled({ DB: db }, "C"), false);
  sql.exec("DELETE FROM scheduled_translation_company");
  assert.equal(await translationScheduled({ DB: db }, "A"), false);
  assert.equal(await translationScheduled({ DB: db }, "B"), true);
  sql.close();
});
