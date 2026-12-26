// Exercise the real write, review and publication gates with simulated SSE responses in local storage.
import { bundle, sandbox, Response } from "../business-benchmark/build.mjs";
import assert from "node:assert/strict";
const script = await bundle(),
  model = "offline/fake";
const asOf = "2026-12-26";
const plan = {
  summary: "测试后台修改业务指令",
  items: [1, 2, 3, 4].map((i) => ({ id: "q" + i, goal: "产品收费方式" + i })),
};
const body =
  "# 业务说明\n\n按月计费，合同不尝试推测年费情况。 [ref-1]\n\n## 客户选择\n\n" +
  "测试文本，仅用于核对自定义报告格式兼容性。".repeat(17);
for (const ok of [true, false]) {
  let writes = 0,
    reviews = 0,
    totalCalls = 0;
  const { mf, db, rpc } = await sandbox(script, model, { ticker: "TEST", name: "Sample", asOf }, async (req) => {
    if (!req.url.includes("/chat/completions")) return new Response("blocked", { status: 403 });
    if (++totalCalls > 12) return new Response("overlimit", { status: 400 });
    const b = await req.json(),
      author = b.tools?.length;
    let delta,
      finish = "stop";
    if (author && !writes++) {
      assert.ok(b.tools.some((t) => t.function.name === "write"));
      delta = {
        tool_calls: [
          {
            index: 0,
            id: "call_1",
            type: "function",
            function: { name: "write", arguments: JSON.stringify({ path: "/workspace/out/report.md", content: body }) },
          },
        ],
      };
      finish = "tool_calls";
    } else if (author) {
      delta = { content: "已完成。" };
    } else if (JSON.stringify(b.messages).includes("verdicts")) {
      reviews++;
      delta = { content: JSON.stringify({ verdicts: ok ? [[1, "S"]] : [[1, "U", "原文只说明试用期"]], extra: [] }) };
    } else delta = { content: JSON.stringify(plan) };
    const events = [
      { delta: { role: "assistant" }, finish_reason: null },
      { delta, finish_reason: null },
      { delta: {}, finish_reason: finish },
    ]
      .map(
        (c, j) =>
          "data: " +
          JSON.stringify({
            id: "chatcmpl-" + totalCalls,
            object: "chat.completion.chunk",
            model,
            created: (Date.now() / 1000) | 0,
            choices: [{ index: 0, ...c }],
            ...(j === 2 ? { usage: { prompt_tokens: 200, completion_tokens: 120, total_tokens: 320 } } : {}),
          }) +
          "\n\n",
      )
      .join("");
    return new Response(events + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
  });
  try {
    await db
      .prepare(
        "INSERT INTO research_skills(skill_id,version,display_name,provider_id,model_id,web_search_enabled,default_objective,instructions_md,updated_by,created_at) VALUES ('business',7,'自定义','openrouter',?,0,'研究用户','只写客户选择一个章节。','admin',?)",
      )
      .bind(model, asOf)
      .run();
    const { run } = await rpc("start", {
      skillId: "business",
      ticker: "TEST",
      triggerMode: "admin",
      referenceInputs: [{ kind: "text", content: ok ? "正式合同按月计费。" : "仅试用期按月计费。" }],
    });
    let s;
    for (let t = 0; t < 80; t++) {
      s = await db.prepare("SELECT status,error_message FROM research_runs WHERE run_id=?").bind(run.runId).first();
      if (["completed", "failed", "cancelled"].includes(s.status)) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    const draft = await rpc("draft", run);
    const published = await db.prepare("SELECT count(*) AS n FROM research_publications").first();
    assert.equal(draft.body.trim(), body);
    if (!ok) assert.match(s.error_message, /未解决的证据异议/);
    assert.equal(s.status, ok ? "completed" : "failed");
    assert.equal(reviews, 1);
    assert.equal(published.n, ok ? 1 : 0);
    assert.equal(draft.drivers, "");
  } finally {
    await mf.dispose();
  }
}
console.log("Verified custom business reports pass with evidence and stay unpublished with outstanding objections.");
