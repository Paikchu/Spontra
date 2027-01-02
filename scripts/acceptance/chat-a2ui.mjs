// Local simulator bridge. Only seeded, synthetic accounts and deterministic model responses.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { Response } from "miniflare";
import {
  computeExposureBreakdown,
  computeMarginBuffer,
  computeStressTests,
} from "../../src/agents/user/portfolio-risk/engine.ts";

export const demoEmail = "simulator@businessview.info";
export const demoBindings = {
  PORTFOLIO_OWNER_EMAIL: demoEmail,
  SNAPTRADE_CLIENT_ID: "mock",
  SNAPTRADE_CONSUMER_KEY: "mock",
};

export async function seedSimulator(db, leveraged = false) {
  const now = new Date().toISOString();
  const positions = ["DEMO", "PEER", "ALPHA", "BETA"].map((ticker, i) => {
    const weightPct = (leveraged ? [64, 36, 20, -10] : [40, 20, 18, 12])[i];
    const marketValue = weightPct * 1000;
    return {
      accountId: "fixture",
      ticker,
      displaySymbol: ticker,
      positionId: "p" + i,
      assetType: "equity",
      price: 100,
      quantity: marketValue / 100,
      marketValue,
      estimatedBaseMarketValue: marketValue,
      weightPct,
      currency: "USD",
      fxRateToBase: 1,
      beta: 1.3 - i / 10,
      cashEquivalent: false,
      optionDetails: null,
      researchLink: null,
    };
  });
  const netEquity = 100000;
  const cashTotal = leveraged ? -10000 : 10000;
  const exposure = computeExposureBreakdown({ positions, netEquity, cashTotal, baseCurrency: "USD" });
  const margin = computeMarginBuffer({
    positions,
    netEquity,
    marginDebt: Math.max(0, -cashTotal),
    buyingPower: null,
    hasMarginAccount: leveraged,
  });
  const stressTests = computeStressTests({ positions, exposure, margin });
  const payload = {
    schemaVersion: "portfolio-cache.v1",
    retrievedAt: now,
    baseCurrency: "USD",
    accounts: [
      { accountId: "fixture", displayName: "模拟账户", cashBalances: [], buyingPower: [], marginLoans: [] },
    ],
    connections: [],
    partialFailures: [],
    recentOrders: [],
    transactions: [],
    snapshot: {
      schemaVersion: "user-portfolio-risk.v1",
      snapshotId: "fixture",
      userId: "simulator",
      baseCurrency: "USD",
      asOf: now,
      status: "ready",
      positions,
      exposure,
      margin,
      stressTests,
    },
  };
  await db
    .prepare("INSERT INTO app_profiles (id,email,display_name,created_at) VALUES('simulator',?,'模拟账户',?)")
    .bind(demoEmail, now)
    .run();
  await db
    .prepare(
      `INSERT INTO portfolio_cache(portfolio_key,schema_version,payload_json,payload_hash,retrieved_at,synced_at,expires_at,updated_at)
    VALUES ('owner','portfolio-cache.v1',?,'fixture',?,?,?,?)`,
    )
    .bind(JSON.stringify(payload), now, now, "2099-01-01T00:00:00Z", now)
    .run();
}

const scenarios = {
  quarters: [
    "对比 DEMO 和 PEER 最近八个季度的毛利率走势，再列最近四季的准确数字。",
    "read_company_research",
    { ticker: "DEMO", compareWith: ["PEER"], metrics: ["gross_margin"], quarters: 8 },
    "DEMO 的毛利率从落后转为领先。最近一季为 47.2%，比 PEER 高 4 个百分点。",
  ],
  allocation: [
    "我的持仓和现金是怎么分布的？",
    "get_portfolio_snapshot",
    {},
    "前两大持仓合计占净资产的 60%。其中 DEMO 占了四成，组合对它的表现最敏感。",
  ],
  stress: [
    "比较一下不同压力情景下的组合损失。",
    "get_portfolio_snapshot",
    {},
    "大盘跌 15% 时，组合预计跌 16.17%。四种情景中，系统性冲击带来的损失最大。",
  ],
  limits: [
    "我的风控红线还有多少余量？",
    "manage_risk_guardrails",
    { operation: "list" },
    "最大单票权重已经超过上限 10 个百分点。现金占比仍高于下限，但只剩 2 个百分点的余量。",
  ],
  trend: [
    "过去三个月美债十年期收益率怎么变的？",
    "read_macro_monitor",
    { focus: "series", seriesId: "macro_us_ust_10y", range: "3m" },
    "十年期美债收益率先降后升，期末比期初高了 24 个基点，仍低于区间高点。",
  ],
  curve: [
    "对比不同期限的美债收益率。",
    "read_macro_monitor",
    { focus: "yield_curve" },
    "2 年期收益率最低，之后随期限延长而上升。10 年期比 2 年期高 50 个基点。",
  ],
  valuation: [
    "DEMO 收盘价在估值区间的什么位置？",
    "read_company_research",
    { ticker: "DEMO", sections: ["valuation"] },
    "收盘价介于保守和基准估值之间。按相同的折现率计算，股价隐含的收入增速低于基准假设。",
  ],
};

function scenarioFor(text) {
  if (/DEMO/i.test(text) && /PEER/i.test(text)) return "quarters";
  if (/\n/.test(text)) return null;
  if (/红线|风控上限|limits/i.test(text)) return "limits";
  if (/压力|冲击|stress/i.test(text)) return "stress";
  if (/持仓分布|集中度|仓位分布|怎么分布|allocation/i.test(text)) return "allocation";
  if (/走势|过去|trend/i.test(text)) return "trend";
  if (/不同期限|收益率曲线|curve/i.test(text)) return "curve";
  if (/估值区间|估值情景|valuation/i.test(text)) return "valuation";
  return null;
}

const rebalance = /推演|调仓|减仓|卖出|减持|试算|rebalance|trim/i;
export function simulatorGuard(facts, question) {
  const research = /零售|提价|深研|深度研究/.test(facts.userMessage);
  const chart = scenarioFor(facts.userMessage);
  if (chart)
    return {
      allowed: true,
      visual: true,
      category: ["valuation", "quarters"].includes(chart)
        ? "equity"
        : ["trend", "curve"].includes(chart)
          ? "macro_markets"
          : "portfolio_risk",
    };
  return {
    allowed: true,
    category: research ? "industry_supply_chain" : "portfolio_risk",
    ...(facts.numericTable ? { visual: true } : {}),
    rebalancePreview: rebalance.test(facts.userMessage),
    research: research ? { scope: "industry", topic: question } : null,
  };
}

export function simulatorChat(body, slow) {
  const { messages, model } = body;
  const start = messages.findLastIndex((m) => m.role === "user");
  const prompt = String(messages[start]?.content).split("\n\n<display_context>")[0];
  const text = prompt.match(/<question>([\s\S]*?)<\/question>/)?.[1] ?? prompt.split("</turn_context>").at(-1).trim();
  const count = messages.slice(start + 1).filter((m) => m.role === "tool").length;
  const pct = Number(text.match(/(\d+)\s*[%％]/)?.[1] ?? 25);
  const trim = rebalance.test(text);
  // The automated test deliberately calls the tool twice, and once for a plain definition.
  const scenario = scenarios[scenarioFor(text)];
  const sequential = scenario === scenarios.quarters && text.includes("逐家");
  const attempts = sequential || (!scenario && trim && !slow) ? 2 : 1;
  const pasted = text.includes("\n");
  const call = !pasted && (scenario || trim || !slow) && count < attempts;
  const value = count === attempts - 1 ? pct : 15;
  const tool = {
    index: 0,
    id: "sim_" + messages.length,
    type: "function",
    function: {
      name: scenario?.[1] ?? "simulate_position_change",
      arguments: JSON.stringify(
        sequential
          ? { ticker: count ? "DEMO" : "PEER", metrics: ["gross_margin"], quarters: 8 }
          : scenario?.[2] ?? { title: "DEMO 调仓推演", actions: [{ ticker: "DEMO", action: "trim_pct", value }] },
      ),
    },
  };
  const answer = pasted
    ? "已按你提供的数据比较，各期数值以原表为准。"
    : scenario === scenarios.quarters && /最新一季.*多少/.test(text)
      ? "DEMO 最新季度毛利率为 47.2%。"
      : scenario
        ? process.env.SPONTRA_DEMO_LEVERAGED === "1" && scenario === scenarios.allocation
          ? "DEMO 的净市值占净资产的 64%。BETA 是空头，现金余额也为负。"
          : scenario[3]
        : trim
          ? "模拟账户中，卖出所得留作现金，组合波动减小，反弹时收益也会减少。"
          : "仓位是某项持仓的市值占账户总资产的比例。比如账户总资产是 10 万元，一只股票市值 4 万元，它的仓位就是 40%。";
  const responseText = sequential ? answer + "![图表](https://invalid.example/imaginary-chart?x=1)" : answer;
  const pieces = call
    ? [{ role: "assistant", content: null, tool_calls: [tool] }]
    : !slow && scenario === scenarios.curve
      ? [{ role: "assistant", content: responseText }]
      : responseText.match(/.{1,7}/gu).map((content, i) => ({ ...(i === 0 ? { role: "assistant" } : {}), content }));
  const bodyStream = new ReadableStream({
    async start(controller) {
      const write = (data) => controller.enqueue(new TextEncoder().encode("data: " + data + "\n\n"));
      // The interactive simulator models time to first token too. Only the
      // provider fixture waits. It never sends progress labels to the client.
      if (slow) {
        controller.enqueue(new TextEncoder().encode(": connected\n\n"));
        await sleep(call ? 700 : 1800);
      }
      for (const [i, delta] of pieces.entries()) {
        const last = i === pieces.length - 1;
        write(
          JSON.stringify({
            id: "local",
            object: "chat.completion.chunk",
            model,
            choices: [{ index: 0, delta, finish_reason: last ? (call ? "tool_calls" : "stop") : null }],
            ...(last ? { usage: { prompt_tokens: 22, completion_tokens: 12 } } : {}),
          }),
        );
        // Give the Pi live-document watcher time to observe a partial answer
        // even when the test runner and the simulator are sharing the CPU.
        if (!last) await sleep(slow ? 170 : 100);
      }
      write("[DONE]");
      controller.close();
    },
  });
  return new Response(bodyStream, { headers: { "content-type": "text/event-stream" } });
}

// Only the isolated test provider returns fixed widget choices. Real calls use
// the configured UserAgent model, with no topic-to-widget map.
export function simulatorLayout({ question, datasets }) {
  const select = (component, title, extra = {}) => ({
    component,
    source: datasets.find((d) => d.title === title)?.id ?? datasets[0].id,
    ...extra,
  });
  if (/非法输出/.test(question))
    return {
      singleValue: false,
      widgets: [{ component: "Button", source: "d1", url: "https://example.test" }],
    };
  if (/模拟拒绝/.test(question)) return { singleValue: false, widgets: [] };
  let widgets;
  if (rebalance.test(question)) {
    widgets = [select("BarChart", "调仓前后"), select("Table", "调仓压力测试")];
  } else {
    const choices = {
      quarters: /先列/.test(question)
        ? [select("Table", "毛利率", { last: 4 }), select("BarChart", "毛利率", { difference: true })]
        : [select("LineChart", "毛利率"), select("Table", "毛利率", { last: 4 })],
      allocation: datasets[0].allowed.includes("DonutChart")
        ? [select("DonutChart", "持仓分布")]
        : [select("BarChart", "主要持仓敞口")],
      stress: [select("BarChart", "组合压力测试", { columns: [0] }), select("Table", "组合压力测试")],
      limits: [select("Table", "风控红线")],
      trend: [select("AreaChart"), select("MetricPair")],
      curve: [select("LineChart")],
      valuation: [select("BarChart"), select("MetricPair", datasets[1]?.title)],
    };
    widgets = choices[scenarioFor(question)] ?? [select("Table")];
  }
  return { singleValue: false, widgets };
}

export async function serveSimulator(mf, token) {
  const server = createServer(async (req, res) => {
    try {
      const { pathname, search } = new URL(req.url, "http://127.0.0.1");
      const get =
        req.method === "GET" &&
        /^\/api\/profile\/v1(?:\/agent\/(?:state|research\/pr_[a-f0-9]{32}))?$/.test(pathname);
      const post = req.method === "POST" && /^\/api\/profile\/v1\/agent\/(?:messages|abort)$/.test(pathname);
      if (!get && !post) return res.writeHead(404).end();
      let raw = "";
      req.setEncoding("utf8");
      for await (const part of req) {
        raw += part;
        if (raw.length > 32768) return res.writeHead(413).end();
      }
      const response = await mf.dispatchFetch("https://account.invalid" + pathname + search, {
        method: req.method,
        headers: {
          authorization: "Bearer " + token("simulator"),
          "content-type": "application/json",
          "x-spontra-agent-capabilities": req.headers["x-spontra-agent-capabilities"] ?? "",
        },
        body: post ? raw : undefined,
      });
      res.writeHead(response.status, {
        "content-type": response.headers.get("content-type"),
        "cache-control": "no-store",
      });
      for await (const part of response.body) res.write(part);
      res.end();
      console.log(req.method, pathname, response.status);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  server.listen(8789, "127.0.0.1");
  await once(server, "listening");
  console.log("Simulator ready at http://127.0.0.1:8789/api/profile/v1 (mock data only)");
  await once(process, "SIGINT");
  server.close();
}

export async function assertRebalance(request, calls) {
  const caps = "a2ui_v1,a2ui_charts_v1";
  const send = async (text, id, cap = caps) => {
    const response = await request("messages", "simulator", { text, clientMessageId: id }, cap);
    assert.equal(response.status, 200);
    return (await response.text())
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice(6)));
  };
  const question = "DEMO 减仓 25% 后风险怎么变？";
  const events = await send(question, "simulation");
  const order = events.map((e) => e.type);
  assert.deepEqual(order.slice(-3), ["bubble_done", "card", "done"]);
  assert.equal(order.filter((type) => type === "card").length, 1);
  const done = events.at(-1);
  const [card] = done.assistantItem.cards;
  assert.deepEqual(events.at(-2).card, card);
  assert.equal(done.assistantItem.cards.length, 1);
  assert.equal(done.assistantItem.toolSteps.filter((s) => s.toolName === "simulate_position_change").length, 2);
  assert.equal(card.kind, "rebalance_sim");
  assert.equal(card.simulation.actions[0].value, 25);
  assert.ok(!("summary" in card) && !("appliedSummary" in card.simulation));
  assert.ok(!("note" in card.simulation.actions[0]));
  assert.deepEqual(card.ui.createSurface.dataModel, {
    title: card.title,
    top1WeightPct: "30",
    cashWeightPct: "20",
    netExposure: "80000",
    leverageRatio: "0.8",
    stressBefore: "-16.17",
    stressAfter: "-14.22",
  });
  const count = calls.length;
  const retry = await send(question, "simulation");
  assert.deepEqual(
    retry.map((e) => e.type),
    ["ack", "done"],
  );
  assert.deepEqual(retry.at(-1).assistantItem, done.assistantItem);
  const old = await send(question, "simulation", "a2ui_v10");
  assert.equal(old.at(-1).assistantItem.cards[0].kind, "rebalance_sim");
  assert.equal(old.at(-1).assistantItem.cards[0].ui, undefined);
  assert.equal(old.at(-1).assistantItem.cards[0].summary, "");
  assert.deepEqual(old.at(-1).assistantItem.cards[0].simulation.appliedSummary, []);
  const history = await (await request("state", "simulator", undefined, caps)).json();
  assert.deepEqual(history.items.at(-1), done.assistantItem);
  assert.equal(calls.length, count, "replay must not call a model");
  for (const [i, text] of [
    "解释一下什么是仓位",
    "只要文字，模拟 DEMO 减仓 25% 的影响",
    "推演 DEMO 减仓 160%",
  ].entries()) {
    const result = await send(text, "no-card" + i);
    assert.equal(result.at(-1).type, "done");
    assert.ok(!result.some((e) => e.type === "card"));
    assert.deepEqual(result.at(-1).assistantItem.cards, []);
  }
  console.log("PASS: real simulation, one deferred card, text only, invalid action, retries and history");
}

export async function assertCharts(request, calls) {
  const caps = "a2ui_v1,a2ui_charts_v1,a2ui_compose_v1,macro_signal,private_research";
  const send = async (text, id, cap = caps, who = "simulator") => {
    const response = await request("messages", who, { text, clientMessageId: id }, cap);
    assert.equal(response.status, 200);
    return (await response.text())
      .split("\n")
      .filter((l) => l.startsWith("data: "))
      .map((l) => JSON.parse(l.slice(6)));
  };
  const expected = {
    quarters: ["LineChart", "Table"],
    allocation: ["DonutChart"],
    stress: ["BarChart", "Table"],
    limits: ["Table"],
    trend: ["AreaChart", "MetricPair"],
    curve: ["LineChart"],
    valuation: ["BarChart", "MetricPair"],
  };
  const inspect = (events, types) => {
    const last = events.at(-1);
    assert.equal(last.type, "done");
    const item = last.assistantItem;
    assert.equal(item.cards.length, 1, JSON.stringify(item));
    const [card] = item.cards;
    assert.equal(card.kind, "composition");
    assert.ok(!card.snapshot);
    const { components, dataModel, sendDataModel } = card.ui.createSurface;
    assert.equal(card.ui.createSurface.surfaceId, card.cardId);
    assert.equal(sendDataModel, false);
    assert.deepEqual(
      components.map((c) => c.component),
      ["Card", ...types],
    );
    assert.deepEqual(components[0].children, Object.keys(dataModel));
    assert.doesNotMatch(
      JSON.stringify(card.ui),
      /accountId|positionId|ruleId|@call|accessToken|example\.org|"(note|caption|summary|asOf)"/,
    );
    assert.ok(Buffer.byteLength(JSON.stringify(card.ui)) <= 8192);
    const updates = events.filter((e) => e.type === "card");
    assert.deepEqual(updates.at(-1).card, card);
    assert.deepEqual(
      events.slice(-3).map((e) => e.type),
      ["bubble_done", "card", "done"],
    );
    assert.ok(updates.length <= 2 && updates.every((e) => e.card.cardId === card.cardId));
    if (updates.length === 2) {
      assert.equal(updates[0].card.ui.createSurface.components.length, 2);
      assert.deepEqual(updates[0].card.ui.createSurface.dataModel.plot0, dataModel.plot0);
      const start = events.findIndex(e => e.type === "bubble_delta" || e.progress?.phase === "writing");
      assert.ok(start >= 0 && start < events.findIndex(e => e.type === "card"));
    }
    return { item, dataModel, updates: updates.length };
  };
  let progressive = 0;
  for (const [name, [question, tool, , answer]] of Object.entries(scenarios)) {
    const id = "chart-" + name;
    const before = calls.length;
    const events = await send(question, id);
    const { item, dataModel, updates } = inspect(events, expected[name]);
    assert.ok(item.toolSteps.some((s) => s.toolName === tool && s.status === "done"));
    assert.equal(item.bubbles.map((b) => b.text).join(""), answer);
    const drafts = events.filter((e) => e.type === "bubble_delta");
    assert.equal(drafts.at(-1)?.text, answer, "a fast answer must not be held back until the final card");
    assert.equal(drafts.filter(e => e.text === answer).length, 1, "do not repeat an already complete draft");
    if (updates === 2) progressive++;
    const values = dataModel.plot0.rows.map((r) => r.values[0]);
    if (name === "quarters") {
      assert.equal(values.length, 8);
      assert.deepEqual(dataModel.plot1.rows.at(-1).values, [47.2, 43.2]);
      assert.equal(dataModel.plot1.rows.length, 4);
    }
    if (name === "allocation") assert.deepEqual(values, [40, 20, 18, 12, 10]);
    if (name === "stress")
      assert.ok(dataModel.plot1.rows.some((r) => r.values[1] === -16170 && r.values[0] === -16.17));
    if (name === "limits") assert.deepEqual(dataModel.plot0.rows[0].values, [40, 30, -10]);
    if (name === "trend") assert.equal(values.at(-1), 4.18);
    if (name === "curve") assert.ok(values.includes(3.68));
    if (name === "valuation") assert.equal(values.at(-1), 18.74);
    const after = calls.length;
    assert.deepEqual(
      calls.slice(before, after).map((c) => c.step),
      ["guard", "chat", "chat", "layout"],
    );
    assert.equal(calls[after - 2].groundedLayout, true, "the writer must receive verified observations");
    assert.ok(calls.slice(before, after).filter(c => c.step === "chat").every(c => c.hasProfileWrites === false));
    const replay = await send(question, id);
    assert.deepEqual(
      replay.map((e) => e.type),
      ["ack", "done"],
    );
    assert.deepEqual(replay[1].assistantItem, item);
    const old = await send(question, id, "a2ui_v1,a2ui_charts_v1,a2ui_compose_v10");
    assert.equal(old.at(-1).assistantItem.cards.length, 0);
    const state = await (await request("state", "simulator", undefined, caps)).json();
    assert.deepEqual(
      state.items.find((i) => i.itemId === item.itemId),
      item,
    );
    assert.equal(calls.length, after);
    console.log(
      "COMPOSE",
      name,
      expected[name].join("+"),
      updates,
      "updates",
      Buffer.byteLength(JSON.stringify(item.cards[0].ui)),
      "bytes; no replay calls",
    );
  }
  assert.ok(
    progressive > 0,
    "a complete first widget must be visible before the second in at least one streaming case",
  );
  // Run the new iOS wire format through existing turns, with the same
  // provider call budget. Earlier cases still exercise legacy draft delivery.
  const nativeCaps = caps + ",progress_v1";
  const checkProgress = (events, id) => {
    const progress = events.filter(e => e.type === "progress");
    const phases = progress.map(e => e.progress.phase);
    console.log("PROGRESS", id, progress.map(e => e.progress.title).join(" → "));
    assert.equal(events[0].type, "ack");
    assert.equal(events.at(-1).type, "done");
    assert.ok(events.every(e => e.operationId === id && e.type !== "tool_status" && e.type !== "bubble_delta"));
    assert.deepEqual(events.at(-1).assistantItem.toolSteps, []);
    assert.ok(phases.includes("requesting") && phases.includes("tool"), JSON.stringify(phases));
    assert.equal(phases.includes("thinking"), false);
    assert.ok(phases.includes("writing"));
    return progress.map(e => e.progress);
  };
  const reverseText = "先列 DEMO 和 PEER 最近四季的毛利率，再比较两家过去八季的差距。";
  const beforeReverse = calls.length;
  const reverseEvents = await send(reverseText, "reverse", nativeCaps);
  const reversed = inspect(reverseEvents, ["Table", "BarChart"]);
  const steps = checkProgress(reverseEvents, "reverse");
  assert.ok(steps.findIndex(p => p.phase === "analyzing" && p.title === "正在对比毛利率") > steps.findIndex(p => p.phase === "tool"));
  assert.ok(steps.some(p => p.phase === "layout"));
  const currentState = await (await request("state", "simulator", undefined, nativeCaps)).json();
  assert.ok(currentState.items.some(i => i.itemId === reversed.item.itemId));
  assert.ok(currentState.items.every(i => i.toolSteps.length === 0));
  const oldState = await (await request("state", "simulator", undefined, caps)).json();
  assert.ok(oldState.items.find(i => i.itemId === reversed.item.itemId).toolSteps.some(s => s.toolName === "read_company_research"));
  assert.deepEqual((await send(reverseText, "reverse", nativeCaps)).map(e => e.type), ["ack", "done"]);
  assert.deepEqual(calls.slice(beforeReverse).map(c => c.step), ["guard", "chat", "chat", "layout"]);
  assert.equal(reversed.dataModel.plot1.rows.at(-1).values[0], 4);
  assert.equal(reversed.dataModel.plot1.columns[0].unit, "百分点");
  const beforeSplit = calls.length;
  const sequence = await send("逐家查询 DEMO 和 PEER 营业数据，比较毛利率走势并列出最近四季。", "sequential");
  const split = inspect(sequence, ["LineChart", "Table"]);
  assert.doesNotMatch(JSON.stringify(sequence), /invalid\.example|!\[图表/);
  assert.equal(split.item.bubbles.map(b => b.text).join(""), scenarios.quarters[3]);
  assert.deepEqual(split.dataModel.plot1.rows.at(-1).values, [47.2, 43.2]);
  assert.deepEqual(split.dataModel.plot0.columns.map(col => col.name), ["DEMO", "PEER"]);
  assert.deepEqual(calls.slice(beforeSplit).map(c => c.step), ["guard", "chat", "chat", "chat", "layout"]);
  const pasted = inspect(await send("对比各区域获客成本\n区域,金额(元)\n华东,71\n华北,92\n西南,58", "unseen"), [
    "Table",
  ]);
  assert.equal(pasted.dataModel.plot0.rows[2].values[0], 58);
  const trial = inspect(await send("DEMO 减仓 25% 后风险怎么变？", "composed-sim"), ["BarChart", "Table"]);
  assert.deepEqual(trial.dataModel.plot0.rows[0].values, [40, 30]);
  for (const [id, question, cap, who, noLayout] of [
    ["plain", "只用文字总结持仓分布", nativeCaps, "simulator", true],
    ["single", "DEMO 与 PEER 中我只想知道 DEMO 最新一季毛利率是多少？", caps, "simulator", true],
    ["denied", scenarios.allocation[0], nativeCaps, "second-user", true],
    ["legacy", scenarios.allocation[0], "macro_signal", "simulator", true],
    ["malformed", "持仓分布，非法输出", caps, "simulator", false],
    ["empty", "持仓分布，模拟拒绝", caps, "simulator", false],
  ]) {
    const count = calls.length;
    const events = await send(question, "none-" + id, cap, who);
    assert.equal(events.at(-1).type, "done", id);
    if (cap === nativeCaps) {
      const progress = checkProgress(events, "none-" + id);
      assert.equal(progress.some(p => p.phase === "analyzing"), id === "plain");
      if (id === "plain") assert.ok(progress.some(p => p.title === "正在分析持仓敞口"));
    }
    assert.equal(events.at(-1).assistantItem.cards.length, 0, id);
    assert.ok(events.at(-1).assistantItem.bubbles.length && events.every((e) => e.type !== "card"), id);
    if (id === "plain") assert.ok(calls.slice(count).find(c => c.step === "chat")?.hasProfileWrites,
      "a normal turn must not inherit the previous turn's tool filter");
    assert.equal(calls.slice(count).filter((c) => c.step === "layout").length, noLayout ? 0 : 1, id);
  }
  console.log(
    "PASS: composable tool data, same data in reverse order, pasted table, simulation, SSE, replay, legacy, single-value, permission and invalid layouts",
  );
}
