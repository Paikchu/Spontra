import { PROFILE_HOST } from "./lib/site.ts";
import { d1SessionBookmark, withD1PrimarySession, withD1ReadSession } from "./lib/d1-session.ts";
import { isPublicSitePath } from "./interface/index.ts";
import type { AnalysisEnv } from "./operations.ts";

function healthResponse(): Response {
  return Response.json({ status: "ok" }, { headers: { "cache-control": "no-store" } });
}

function readyResponse(env: AnalysisEnv): Response {
  const checks = {
    analysisStore: Boolean(env.DB),
    modelConfigured: Boolean(env.DEEPSEEK_API_KEY || env.OPENROUTER_API_KEY || env.OPENAI_API_KEY),
  };
  const ready = checks.analysisStore;
  return Response.json({ status: ready ? "ready" : "degraded", checks }, {
    status: ready ? 200 : 503,
    headers: { "cache-control": "no-store" },
  });
}

function isReadRequest(request: Request): boolean {
  return request.method === "GET" || request.method === "HEAD";
}

function withRequestSession(env: AnalysisEnv, request: Request) {
  return isReadRequest(request) ? withD1ReadSession(env, request) : withD1PrimarySession(env, request);
}

function matchesRoute(path: string, root: string) {
  return path === root || path.startsWith(root + "/");
}

function isLocalDevHost(hostname: string) {
  return hostname === "127.0.0.1" || hostname === "localhost";
}

function attachMutationBookmark(response: Response, request: Request, db?: D1Database): Response {
  if (isReadRequest(request)) return response;
  const bookmark = d1SessionBookmark(db);
  if (!bookmark) return response;
  const next = new Response(response.body, response);
  next.headers.set("x-d1-bookmark", bookmark);
  return next;
}

async function dispatchBackendAdmin(
  request: Request,
  env: AnalysisEnv,
  ctx?: { waitUntil(promise: Promise<unknown>): void },
): Promise<Response> {
  const path = new URL(request.url).pathname;
  env = withRequestSession(env, request);
  const { companyPolicyEnvironment } = await import("./foundation/financials/data/company-policy.ts");
  env = await companyPolicyEnvironment(env);
  let response: Response;
  if (matchesRoute(path, "/admin/research")) {
    const { handleResearchAdminRequest } = await import("./api/admin/research.ts");
    response = await handleResearchAdminRequest(request, env);
  } else if (matchesRoute(path, "/admin/macro")) {
    const { handleMacroAdminRequest } = await import("./api/admin/macro.ts");
    response = await handleMacroAdminRequest(request, env);
  } else if (matchesRoute(path, "/admin/portfolio")) {
    const { handlePortfolioAdminRequest } = await import("./api/admin/portfolio.ts");
    response = await handlePortfolioAdminRequest(request, env, ctx);
  } else if (path.startsWith("/admin/business-map/")) {
    const { handleBusinessMapAdminRequest } = await import("./api/admin/business-map.ts");
    response = await handleBusinessMapAdminRequest(request, env);
  } else if (
    matchesRoute(path, "/admin/ai/models") ||
    matchesRoute(path, "/admin/ai/providers")
  ) {
    const { handleAiModelsAdminRequest } = await import("./api/admin/ai-models.ts");
    response = await handleAiModelsAdminRequest(request, env);
  } else if (matchesRoute(path, "/admin/financials")) {
    const { handleFinancialAdminRequest } = await import("./api/admin/financials.ts");
    response = await handleFinancialAdminRequest(request, env);
  } else {
    response = Response.json({ error: "Not found" }, { status: 404 });
  }
  return attachMutationBookmark(response, request, env.DB);
}

const isHtmlNavigation = (request: Request) =>
  isReadRequest(request)
  && !request.headers.has("authorization")
  && (request.headers.get("sec-fetch-mode") === "navigate" || (request.headers.get("accept") ?? "").includes("text/html"));

function logScheduledFailure(event: string, error: unknown): void {
  console.error(JSON.stringify({ event, error: error instanceof Error ? error.message : String(error) }));
}

async function refreshMacroAndNotifySubscribers(env: AnalysisEnv) {
  const { refreshMacroTelemetry } = await import("./foundation/macro/index.ts");
  const snapshot = await refreshMacroTelemetry(env);
  const { skipped, snapshotId, asOf, notableSignals, yieldCurveAnalysis, valuationPack } = snapshot;
  console.log(JSON.stringify({
    event: "macro-telemetry",
    ...snapshot,
    valuationPack: undefined,
    signals: snapshot.signals?.length ?? 0,
    notableSignals: notableSignals?.length ?? 0,
  }));
  if (skipped || !snapshotId || !asOf || (!notableSignals?.length && !valuationPack)) return;
  const { dispatchMacroSignalEvents } = await import("./agents/user/chat/index.ts");
  const delivery = await dispatchMacroSignalEvents(env, {
    snapshotId,
    asOf,
    signals: notableSignals ?? [],
    yieldCurveAnalysis: yieldCurveAnalysis ?? null,
    valuationPack: valuationPack ?? null,
  });
  if (delivery.dispatched) console.log(JSON.stringify({ event: "user-agent-macro-signals", ...delivery }));
}

async function refreshPortfolioAndNotifyOwner(env: AnalysisEnv) {
  const { refreshPortfolioCacheIfDue } = await import("./agents/user/portfolio-risk/index.ts");
  const result = await refreshPortfolioCacheIfDue(env);
  console.log(JSON.stringify({ event: "portfolio-cache", ...result }));
  if (result.status !== "refreshed" || !result.payloadHash || !result.syncedAt) return;
  const { dispatchPortfolioSyncEvent } = await import("./agents/user/chat/index.ts");
  const delivery = await dispatchPortfolioSyncEvent(env, {
    payloadHash: result.payloadHash,
    syncedAt: result.syncedAt,
  });
  if (delivery.dispatched) console.log(JSON.stringify({ event: "user-agent-portfolio-sync", ...delivery }));
}

async function checkPortfolioNews(env: AnalysisEnv) {
  const { runPortfolioNews } = await import("./agents/user/portfolio-risk/index.ts");
  const result = await runPortfolioNews(env);
  if (result) console.log(JSON.stringify({
    event: "portfolio-news", state: result.state, checked: result.checkedCount, total: result.totalCount,
    scanned: result.scanned, started: result.started, delivered: result.delivered, failed: result.failed,
  }));
}

const worker = {
  async fetch(request: Request, env: AnalysisEnv, ctx?: ExecutionContext) {
    const url = new URL(request.url);
    const path = url.pathname;
    const siteCtx = ctx ? { waitUntil: (promise: Promise<unknown>) => { ctx.waitUntil(promise); } } : undefined;
    if (url.hostname === PROFILE_HOST) {
      if (matchesRoute(path, "/api/auth")) {
        const { handleAuthRequest } = await import("./foundation/auth/index.ts");
        return handleAuthRequest(request, env, siteCtx);
      }
      if (path === "/portfolio-news" && isReadRequest(request) && env.ASSETS) {
        return env.ASSETS.fetch(request);
      }
      if (path.startsWith("/api/admin/")) {
        const { handleAdminGatewayRequest } = await import("./api/admin/gateway.ts");
        return handleAdminGatewayRequest(request, env, (req, gatewayEnv) => dispatchBackendAdmin(req, gatewayEnv, siteCtx));
      }
      const { handleProfileRequest } = await import("./interface/index.ts");
      return handleProfileRequest(request, env, siteCtx);
    }
    if (path === "/health") return healthResponse();
    if (path === "/ready") return readyResponse(env);

    if (isPublicSitePath(path)) {
      const { handlePublicGatewayRequest } = await import("./interface/index.ts");
      const siteEnv = withRequestSession(env, request);
      const publicSiteCtx = { waitUntil: (promise: Promise<unknown>) => { ctx?.waitUntil(promise); } };
      const cache = typeof caches === "undefined" ? undefined : (caches as CacheStorage & { default: Cache }).default;
      const response = await handlePublicGatewayRequest(request, siteEnv, publicSiteCtx, cache);
      return attachMutationBookmark(response, request, siteEnv.DB);
    }

    if (path.startsWith("/api/admin/")) {
      const { handleAdminGatewayRequest } = await import("./api/admin/gateway.ts");
      return handleAdminGatewayRequest(request, env, (req, gatewayEnv) => dispatchBackendAdmin(req, gatewayEnv, siteCtx));
    }

    if (matchesRoute(path, "/api/auth")) {
      const { handleAuthRequest } = await import("./foundation/auth/index.ts");
      return handleAuthRequest(request, env, siteCtx);
    }

    if (isLocalDevHost(url.hostname)) {
      if (path === "/portfolio-news" && isReadRequest(request) && env.ASSETS) {
        return env.ASSETS.fetch(request);
      }
      if (matchesRoute(path, "/api/profile/v1")) {
        const { handleProfileRequest } = await import("./interface/index.ts");
        return handleProfileRequest(request, env, siteCtx);
      }
    }

    if (matchesRoute(path, "/api")) {
      return new Response("Not found", { status: 404 });
    }

    const adminHome = path === "/" && /^(?:admin\.|spontra-admin)/.test(url.hostname);
    if (isHtmlNavigation(request) && (matchesRoute(path, "/admin") || adminHome)) {
      const { serveAdminSpa } = await import("./api/admin/gateway.ts");
      return serveAdminSpa(request, env);
    }

    if (matchesRoute(path, "/admin")) {
      return dispatchBackendAdmin(request, env, siteCtx);
    }

    return new Response("Not found", { status: 404 });
  },

  async scheduled(_controller: ScheduledController, env: AnalysisEnv) {
    // Use the scheduled slot, not wall time after a delayed invocation.
    const activityOnly = Math.floor(_controller.scheduledTime / 60_000) % 10 !== 0;
    if (!activityOnly) await import("./agents/user/chat/macro-owner-test.ts")
      .then(({ runScheduledOwnerCheck }) => runScheduledOwnerCheck(env))
      .catch(() => console.error(JSON.stringify({ event: "macro-owner-check-unavailable" })));
    const [
      { companyPolicyEnvironment },
      { pipelineEntry },
      { runSecDiscovery },
      { flushOutbox },
    ] = await Promise.all([
      import("./foundation/financials/data/company-policy.ts"),
      import("./pipeline/consumer.ts"),
      import("./pipeline/discovery.ts"),
      import("./pipeline/outbox.ts"),
    ]);
    env = await companyPolicyEnvironment(env);
    if (activityOnly) {
      try {
        const updates = await runSecDiscovery(env, new Date(), fetch, { activityOnly: true });
        console.log(JSON.stringify({ event: "sec-activity-discovery", ...updates }));
      } finally {
        await flushOutbox(env);
      }
      return;
    }
    await pipelineEntry(env);
    try {
      console.log(JSON.stringify({ event: "sec-discovery", ...await runSecDiscovery(env) }));
    } finally {
      await flushOutbox(env).catch(error => logScheduledFailure("sec-outbox", error));
      await refreshMacroAndNotifySubscribers(env).catch(error => logScheduledFailure("macro-telemetry", error));
      await refreshPortfolioAndNotifyOwner(env).catch(error => logScheduledFailure("portfolio-cache", error));
      await import("./pipeline/valuation.ts").then(({refreshValuationData})=>refreshValuationData(env))
        .catch(error=>logScheduledFailure("valuation-refresh",error));
      await flushOutbox(env).catch(error => logScheduledFailure("pipeline-outbox", error));
      await checkPortfolioNews(env).catch(error => logScheduledFailure("portfolio-news", error));
      await import("./agents/user/chat/index.ts")
        .then(({ dispatchMarketAndCalendarEvents }) => dispatchMarketAndCalendarEvents(env))
        .then(summary => {
          if (summary.tickersTracked > 0) console.log(JSON.stringify({ event: "market-calendar-signals", ...summary }));
        })
        .catch(error => logScheduledFailure("market-calendar-signals", error));
    }
  },

  async queue(batch: MessageBatch<unknown>, env: AnalysisEnv) {
    const [{ handlePipelineQueue }, { companyPolicyEnvironment }] = await Promise.all([
      import("./pipeline/consumer.ts"),
      import("./foundation/financials/data/company-policy.ts"),
    ]);
    await handlePipelineQueue(batch, await companyPolicyEnvironment(env));
  },
} satisfies ExportedHandler<AnalysisEnv>;

export default worker;
