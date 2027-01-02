import { createServer } from "node:http";
import { readFileSync } from "node:fs";
let mode = "allowed";
const iso = (min = 0) => new Date(Date.now() - min * 60000).toISOString();
const profile = {
  email: "simulator@businessview.info",
  displayName: "模拟账户 A",
  watchlist: ["MSFT"],
};
function portfolio(restored) {
  const netEquity = restored ? 40000 : 35000;
  const a = "demo",
    n = "测试账户 A",
    amt = (currency, amount) => ({ currency, amount });
  const accounts = [
    {
      accountId: a,
      brokerageName: "模拟券商",
      displayName: n,
      maskedNumber: "***1234",
      cashOrMargin: "margin",
      reportedNetValue: restored ? amt("USD", 40000) : amt("CAD", 50000),
      cashBalances: [amt("CAD", 10000), amt("USD", 2000)],
      buyingPower: null,
      marginLoans: [amt("USD", 5000)],
      estimatedBaseNetValue: netEquity,
      allocationPct: 100,
      positionsCount: 2,
      balancesAsOf: iso(),
      positionsAsOf: iso(),
      isStale: false,
    },
  ];
  const positions = [
    [restored ? "NVDA" : "INTC", netEquity - 16000, "USD", 1],
    ["TSLA", 10000, "CAD", 0.7],
  ].map(([ticker, marketValue, currency, fxRateToBase], i) => ({
    accountId: a,
    accountName: n,
    positionId: "p" + i,
    ticker,
    displaySymbol: ticker,
    assetType: "equity",
    quantity: 100,
    marketValue,
    estimatedBaseMarketValue: marketValue * fxRateToBase,
    unrealizedPnl: i === 1 ? 100 : 500,
    weightPct: +((marketValue * fxRateToBase * 100) / netEquity).toFixed(2),
    currency,
    cashEquivalent: false,
    fxRateToBase,
    price: marketValue / 100,
  }));
  const exposure = {
    netEquity,
    grossExposure: netEquity - 9000,
    netExposure: netEquity - 9000,
    cashWeightPct: 900000 / netEquity,
    cashTotal: 9000,
    top1WeightPct: positions[0].weightPct,
    top5WeightPct: 100 - 900000 / netEquity,
    factorExposures: {},
    underlyingExposures: positions.map((p) => ({
      ticker: p.ticker,
      weightPct: p.weightPct,
      combinedValue: p.estimatedBaseMarketValue,
    })),
  };
  return {
    configured: true,
    retrievedAt: iso(),
    baseCurrency: "USD",
    fxNote: "模拟账单",
    partialFailures: [],
    connections: [],
    accounts,
    snapshot: {
      positions,
      exposure,
      stressTests: [],
      margin: {
        excessLiquidity: 5000,
        leverageRatio: 1,
        status: "healthy",
        marginDebt: 5000,
      },
    },
    recentOrders: [],
    transactions: [],
    diagnosisHistory: [],
    marketContext: {},
    cache: { syncedAt: iso(), refreshing: false, lastSyncError: null },
  };
}
const msg = (seq, itemId, text) => ({
  seq,
  itemId,
  clientMessageId: null,
  role: "assistant",
  status: "completed",
  bubbles: [{ bubbleId: "b_" + seq, text, emphasis: "normal" }],
  cards: [],
  attachments: [],
  createdAt: iso(10 - seq),
});
const ordinary = msg(1, "item_public_01", "普通消息 · MSFT 研究报告");
const news = msg(
  2,
  "news_demo_02",
  "持仓新闻 · INTC\n模拟账户 A 持仓 100 股，仓位占比 54.29%。",
);
const another = msg(3, "item_public_03", "普通消息 · NVDA 研究报告");
const briefing = {
  briefingId: "brf_demo_02",
  eventKey: "portfolio-news:demo",
  category: "market",
  severity: "watch",
  title: "INTC",
  summary: news.bubbles[0].text,
  ticker: "INTC",
  target: { kind: "thread_item", threadItemId: news.itemId },
  threadItemId: news.itemId,
  threadSeq: 2,
  readAt: iso(3),
  createdAt: news.createdAt,
};
let retries = new Set();
const reportId = "pr_" + "a".repeat(32);
const reportLink = {
  ...msg(6, "test_report", ""),
  cards: [
    {
      kind: "report_link",
      cardId: reportId,
      title: "隔离测试报告",
      badge: "研究",
      target: { kind: "private_research", reportId },
    },
  ],
};
function history(n) {
  const row = msg(n, "long_" + n, "历史记录 " + n + " · 模拟样本");
  if (n % 20 === 0) {
    const id = "viz_row" + n;
    const data = {
      title: "季度数据",
      axis: "time",
      key: "季度",
      columns: [{ name: "甲", unit: "%" }],
      rows: [11, 19, 23, 26].map((value, i) => ({
        label: "2025 Q" + (i + 1),
        values: [value],
      })),
    };
    const components = [
      { id: "root", component: "Card", children: ["plot0"] },
      { id: "plot0", component: "LineChart", data: { "@path": "/plot0" } },
    ];
    row.cards.push({
      kind: "composition",
      cardId: id,
      requiresPortfolio: false,
      ui: {
        version: "1.0",
        createSurface: {
          surfaceId: id,
          catalogId: "https://businessview.info/a2ui/readonly/v1.json",
          components,
          dataModel: { plot0: data },
          sendDataModel: false,
        },
      },
    });
  }
  return row;
}
let rules = [];
let streamed = [];
const proposal = {
  ...msg(4, "proposal_demo", ""),
  cards: [
    {
      kind: "guardrail_proposal",
      cardId: "grp_replay",
      decision: "pending",
      title: "现金比例下限 10%",
      rationale: "",
      guardrail: { kind: "min_cash_pct", threshold: 10, enabled: true },
    },
  ],
};
createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1"),
    path = url.pathname.replace(/^\/session-[\w-]+/, "");
  if (path.startsWith("/scenario/")) {
    mode = path.split("/").at(-1);
    if (mode === "proposal") rules = [];
    if (mode === "missing") retries.clear();
    if (mode === "stop" || mode === "progress") streamed = [];
    res.writeHead(204);
    res.end();
    return;
  }
  const rejected = mode === "denied" || mode === "denied-empty";
  const allowed = !rejected;
  function send(code, obj) {
    console.log(
      new Date().toISOString().slice(11, 19),
      mode,
      req.method,
      path,
      code,
    );
    res.writeHead(code, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(obj));
  }
  if (mode === "offline") {
    req.socket.destroy();
    return;
  }
  if (req.method === "PUT" && path.endsWith("/agent/guardrails")) {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const rule = JSON.parse(raw);
    if (!rule.ruleId) return send(400, {});
    if (!rules.some((r) => r.ruleId === rule.ruleId))
      rules.push({
        ...rule,
        label: proposal.cards[0].title,
        unit: "pct",
        lastState: "ok",
      });
    return send(200, { guardrails: rules });
  }
  if (req.method === "POST" && path.endsWith("/agent/messages")) {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { clientMessageId, text } = JSON.parse(raw);
    const userItem = {
      ...msg(10 + streamed.length, "ask_" + clientMessageId, text),
      role: "user",
      clientMessageId,
    };
    streamed.push(userItem);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(
      "data: " +
        JSON.stringify({
          type: "ack",
          operationId: clientMessageId,
          userItem,
        }) +
        "\n\n",
    );
    if (mode === "progress") {
      // A deterministic wire fixture for the native UI only. The Worker
      // acceptance suite checks these phases against actual tool executions.
      const emit = event => res.write(`data: ${JSON.stringify({ operationId: clientMessageId, ...event })}\n\n`);
      if (!req.headers["x-spontra-agent-capabilities"]?.split(",").includes("progress_v1")) return res.end();
      emit({ type: "progress", progress: { phase: "tool", title: "正在查询 DEMO 毛利率", compactTitle: "查询毛利率" } });
      await new Promise(resolve => setTimeout(resolve, 3800));
      emit({ type: "progress", progress: { phase: "analyzing", title: "正在对比毛利率", compactTitle: "对比毛利率" } });
      await new Promise(resolve => setTimeout(resolve, 3800));
      const assistantItem = { ...msg(11, "result_" + clientMessageId, "测试回复正文"), clientMessageId };
      streamed.push(assistantItem);
      emit({ type: "done", assistantItem, lastSeq: assistantItem.seq });
      return res.end();
    }
    if (mode === "stop") {
      const tool = (status) => {
        const step = { toolName: "read_sec_filing", label: "核对申报原文", status };
        res.write(`data: ${JSON.stringify({ type: "tool_status", step })}\n\n`);
      };
      tool("running");
      await new Promise((resolve) => setTimeout(resolve, 5000));
      tool("done");
      await new Promise((resolve) => setTimeout(resolve, 1600));
    }
    res.write(
      "data: " +
        JSON.stringify({ type: "bubble_delta", text: "正在整理测试资料" }) +
        "\n\n",
    );
    if (mode === "stop") {
      await new Promise((resolve) => setTimeout(resolve, 2200));
      const bubble = { bubbleId: "confirmed", text: "测试回复正文" };
      res.write(`data: ${JSON.stringify({ type: "bubble_done", bubbleIndex: 0, bubble })}\n\n`);
    }
    return;
  }
  if (req.method === "POST" && path.endsWith("/agent/abort")) {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    await new Promise((r) => setTimeout(r, mode === "stop" ? 4200 : 500));
    if (mode === "stop") return send(503, {});
    return send(200, {
      aborted: true,
      operationId: JSON.parse(raw).operationId,
    });
  }
  if (path.endsWith("/agent/macro-push")) {
    if (mode === "pushFail") return send(503, {});
    return send(200, { ok: true, configured: true, accountTag: "test" });
  }
  if (path.endsWith(reportId))
    return send(200, {
      id: reportId,
      title: "隔离测试报告",
      asOf: "2026-12-01",
      summary: "模拟研究摘要",
      findings: [{ heading: "记录", analysis: "测试内容", refs: [] }],
      counterpoint: { heading: "记录", analysis: "测试样本", refs: [] },
      unknowns: "—",
      watch: "—",
      sources: [],
      gaps: [],
    });
  if (req.method !== "GET") return send(405, {});
  if (path === "/api/profile/v1") {
    if (mode === "longList")
      return send(200, {
        ...profile,
        watchlist: [
          "MSFT",
          "AMZN",
          "META",
          "AVGO",
          "CRWV",
          "ORCL",
          "GOOGL",
          "NBIS",
          "IREN",
          "NET",
          "NVDA",
        ],
      });
    if (mode === "ownerA" || mode === "ownerB")
      return send(200, {
        ...profile,
        email: mode + "@example.org",
        displayName: mode,
        watchlist: ["AAPL", "MSFT", mode === "ownerA" ? "NVDA" : "INTC"],
      });
    return send(200, profile);
  }
  if (path === "/api/profile/v1/portfolio") {
    if (mode === "error") return send(503, { error: "暂时无法刷新持仓" });
    if (rejected)
      return send(403, {
        error: "Portfolio is restricted to the configured owner account",
      });
    return send(200, portfolio(mode === "restored"));
  }
  if (path === "/api/profile/v1/agent/state") {
    const id = url.searchParams.get("threadItemId"),
      cursor = Number(url.searchParams.get("afterSeq") || 0);
    if (id?.startsWith("news_") && !allowed)
      return send(403, { error: "此账户无法查看持仓新闻。" });
    if (mode.startsWith("history")) {
      const lastSeq = mode === "history100" ? 100 : 600;
      const start = cursor || lastSeq - 100;
      return send(200, {
        hasPortfolioAccess: true,
        lastSeq,
        items: Array.from(
          { length: Math.min(100, Math.max(0, lastSeq - start)) },
          (_, i) => history(start + i + 1),
        ),
        briefings: [],
        guardrails: [],
        scheduledTasks: [],
      });
    }
    const all = [
      ordinary,
      ...(allowed ? [news] : []),
      ...(["denied", "restored"].includes(mode) ? [another] : []),
    ];
    if (mode === "research") all.push(reportLink);
    if (mode.startsWith("proposal")) all.push(proposal);
    if (mode.startsWith("stop") || mode === "progress") all.push(...streamed);
    return send(200, {
      hasPortfolioAccess: allowed,
      lastSeq: all.at(-1).seq,
      items: all.filter((x) => (id ? x.itemId === id : x.seq > cursor)),
      briefings: allowed ? [briefing] : [],
      guardrails: mode.startsWith("proposal") ? rules : [],
      scheduledTasks: [],
      pendingResearchCount: 0,
    });
  }
  if (
    mode === "missing" &&
    ["/home", "/events", "/filings"].some((s) => path.endsWith(s)) &&
    !retries.has(path)
  ) {
    retries.add(path);
    return send(304, {});
  }
  if (path.endsWith("/revision"))
    return send(200, { ticker: "MSFT", revisions: {}, config: "test" });
  if (path.endsWith("/filings"))
    return send(200, {
      status: "ready",
      filings: {
        filings: [
          {
            accessionNumber: "001",
            form: "10-Q",
            filingDate: "2026-12-15",
            isEarningsReport: true,
            headline: "季度财报样例",
            publicationId: "test_1",
            publicationTitle: "季度财报样例",
          },
        ],
      },
    });
  if (path.endsWith("/events"))
    return send(200, {
      status: "ready",
      events: {
        events: [
          {
            id: "002",
            form: "8-K",
            filedAt: "2026-12-16",
            class: "executive",
            title: "管理层公告样例",
            summary: { headline: "管理层公告样例" },
          },
        ],
      },
    });
  if (path.endsWith("/logo")) {
    if (mode !== "iconOk") return send(503, {});
    res.writeHead(200, { "content-type": "image/png" });
    return res.end(
      readFileSync(
        new URL(
          "SpontraApp/Assets.xcassets/SpontraAvatar.imageset/SpontraAvatar.png",
          import.meta.url,
        ),
      ),
    );
  }
  if ((mode === "logos" || mode === "iconOk") && path.endsWith("/home"))
    return send(200, { companies: [{ ticker: "EXAM", name: "图标样例" }] });
  if (mode === "noCatalog" && path.endsWith("/home")) return send(503, {});
  if (path === "/api/business/v1/home")
    return send(200, {
      companies: [
        { ticker: "MSFT", name: "Microsoft" },
        { ticker: "NVDA", name: "NVIDIA" },
      ],
    });
  if (path.endsWith("/market-daily")) {
    const bars = Array.from({ length: 260 }, (_, i) => ({
      time: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10),
      open: 100 + (i % 7),
      close: 101 + (i % 7),
      high: 102 + (i % 7),
      low: 98 + (i % 7),
      volume: 10000,
    }));
    return send(200, {
      schemaVersion: "market-daily.v1",
      ticker: path.split("/").at(-2),
      currency: "USD",
      marketState: "closed",
      lastBarIsPartial: false,
      bars,
    });
  }
  if (path.endsWith("/valuation"))
    return send(200, {
      publicationId: "pub_valuation_MSFT_1",
      subjectKey: "valuation:MSFT",
      skillId: "valuation",
      ticker: "MSFT",
      versionNumber: 1,
      runId: "test",
      title: "估值",
      summary: "说明",
      dataAsOf: "2026-12-24",
      publishedAt: "2026-12-24",
      isCurrent: true,
      bodyMarkdown: "# 估值",
      contentSha256: "test",
      availableVersions: [],
      aiDisclaimer: "估值测试样例",
      valuationView: {
        schemaVersion: "valuation-screen.v1",
        state: "ready",
        explanation: "估值样例",
        currency: "USD",
        periodEnd: "2026-09-30",
        reviewOn: "2027-01-01",
        method: "企业自由现金流折现",
        reason: "模拟数据",
        risks: "样例",
        businessId: "business-v1",
        prices: { bear: 42, base: 55, bull: 62 },
        drivers: [],
      },
    });
  return send(404, {});
}).listen(18789, "127.0.0.1", () => console.log("isolated localhost 18789"));
