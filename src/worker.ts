import { handleProfileRequest, handlePublicGatewayRequest as handlePublicSiteRequest, isPublicSitePath } from "./interface/index.ts";
import { PROFILE_HOST } from "./lib/site.ts";
import { companyPolicyEnvironment } from "./foundation/financials/data/company-policy.ts";
import { handleAdminGatewayRequest, serveAdminSpa } from "./api/admin/gateway.ts";
import { d1SessionBookmark, withD1PrimarySession, withD1ReadSession } from "./lib/d1-session.ts";
import type { AnalysisEnv } from "./operations.ts";

/**
 * Liveness only: is this Worker running. It deliberately reports no dependency state, so a probe
 * cannot be used to enumerate what is and is not configured. `/ready` answers that, for an
 * operator, and answers it without touching anything.
 */
function healthResponse(): Response {
  return Response.json({ status: "ok" }, { headers: { "cache-control": "no-store" } });
}

/**
 * Dependency readiness. A GET, and read-only in the strictest sense — it inspects bindings and
 * configuration presence, and issues no query, no fetch and no write. It reports booleans, never
 * a value: whether a secret is set, never any part of it.
 */
function readyResponse(env: AnalysisEnv): Response {
  const checks = {
    analysisStore: Boolean(env.DB),
    // Generation needs a model; reads never do, which is why this is not part of `ready`.
    modelConfigured: Boolean(env.DEEPSEEK_API_KEY || env.OPENROUTER_API_KEY || env.OPENAI_API_KEY),
  };
  // Readiness is about the map's read path. A missing model key leaves published data readable
  // and must not fail the probe.
  const ready = checks.analysisStore;
  return Response.json({ status: ready ? "ready" : "degraded", checks }, {
    status: ready ? 200 : 503,
    headers: { "cache-control": "no-store" },
  });
}

function attachMutationBookmark(response: Response, request: Request, db?: D1Database): Response {
  if (request.method === "GET" || request.method === "HEAD") return response;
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
  const isRead = request.method === "GET" || request.method === "HEAD";
  env = isRead ? withD1ReadSession(env, request) : withD1PrimarySession(env, request);
  if (path === "/admin/traces" || path.startsWith("/admin/traces/")) {
    const { handleTraceAdminRequest } = await import("./api/admin/traces.ts");
    return handleTraceAdminRequest(request, env);
  }
  // The admin's whitelist and AI switch override the deployment's company lists for everything below.
  env = await companyPolicyEnvironment(env);
  let response: Response;
  if (path.startsWith("/admin/material-acceptance/")) {
    const [{ authenticateAdmin }, { handleMaterialAcceptance }] = await Promise.all([
      import("./api/admin/auth.ts"),
      import("./api/admin/material-acceptance.ts"),
    ]);
    if (!await authenticateAdmin(request, env.REPORT_ADMIN_PASSWORD)) return Response.json({ error: "Unauthorized" }, { status: 401 });
    const url = new URL(request.url);
    url.pathname = path.replace("/admin/material-acceptance/", "/acceptance/");
    response = await handleMaterialAcceptance(new Request(url, request), env);
  } else if (path === "/admin/public-research" || path.startsWith("/admin/public-research/")) {
    const { handlePublicResearchAdminRequest } = await import("./api/admin/public-research.ts");
    response = await handlePublicResearchAdminRequest(request, env);
  } else if (path === "/admin/macro" || path.startsWith("/admin/macro/")) {
    const { handleMacroAdminRequest } = await import("./api/admin/macro.ts");
    response = await handleMacroAdminRequest(request, env);
  } else if (path === "/admin/portfolio" || path.startsWith("/admin/portfolio/")) {
    const { handlePortfolioAdminRequest } = await import("./api/admin/portfolio.ts");
    response = await handlePortfolioAdminRequest(request, env, ctx);
  } else if (path.startsWith("/admin/business-map/")) {
    const { handleBusinessMapAdminRequest } = await import("./api/admin/business-map.ts");
    response = await handleBusinessMapAdminRequest(request, env);
  } else if (
    path === "/admin/ai/models" ||
    path.startsWith("/admin/ai/models/") ||
    path === "/admin/ai/endpoints" ||
    path.startsWith("/admin/ai/endpoints/") ||
    path === "/admin/ai/providers" ||
    path.startsWith("/admin/ai/providers/")
  ) {
    const { handleAiModelsAdminRequest } = await import("./api/admin/ai-models.ts");
    response = await handleAiModelsAdminRequest(request, env);
  } else if (path.startsWith("/admin/ai/")) {
    const { handleAiRunsAdminRequest } = await import("./api/admin/ai-runs.ts");
    response = await handleAiRunsAdminRequest(request, env);
  } else if (path === "/admin/library" || path.startsWith("/admin/library/")) {
    const { handleLibraryAdminRequest } = await import("./api/admin/library.ts");
    response = await handleLibraryAdminRequest(request, env);
  } else if (path === "/admin/pipeline" || path.startsWith("/admin/pipeline/")) {
    const { handlePipelineAdminRequest } = await import("./api/admin/pipeline.ts");
    response = await handlePipelineAdminRequest(request, env);
  } else if (path === "/admin/financials" || path.startsWith("/admin/financials/")) {
    const { handleFinancialAdminRequest } = await import("./api/admin/financials.ts");
    response = await handleFinancialAdminRequest(request, env);
  } else if (path === "/admin/transcripts" || path.startsWith("/admin/transcripts/")) {
    const { handleTranscriptAdminRequest } = await import("./api/admin/transcripts.ts");
    response = await handleTranscriptAdminRequest(request, env);
  } else {
    const { handleReportAdminRequest } = await import("./api/admin/reports.ts");
    response = await handleReportAdminRequest(request, env);
  }
  return attachMutationBookmark(response, request, env.DB);
}

const isHtmlNavigation = (request: Request) =>
  (request.method === "GET" || request.method === "HEAD")
  && !request.headers.has("authorization")
  && (request.headers.get("sec-fetch-mode") === "navigate" || (request.headers.get("accept") ?? "").includes("text/html"));

const worker = {
  async fetch(request: Request, env: AnalysisEnv, ctx?: ExecutionContext) {
    const url = new URL(request.url);
    const path = url.pathname;
    const siteCtx = ctx ? { waitUntil: (promise: Promise<unknown>) => { ctx.waitUntil(promise); } } : undefined;
    if (url.hostname === PROFILE_HOST) return handleProfileRequest(request, env, siteCtx);
    if (path === "/health") return healthResponse();
    if (path === "/ready") return readyResponse(env);

    // 1. Public headless iOS read API (`/api/business/v1/*`), signed report preview, and static assets.
    if (isPublicSitePath(path)) {
      const siteEnv = request.method === "GET" || request.method === "HEAD"
        ? withD1ReadSession(env, request)
        : withD1PrimarySession(env, request);
      const publicSiteCtx = { waitUntil: (promise: Promise<unknown>) => { ctx?.waitUntil(promise); } };
      const cache = typeof caches === "undefined" ? undefined : (caches as CacheStorage & { default: Cache }).default;
      const response = await handlePublicSiteRequest(request, siteEnv, publicSiteCtx, undefined, cache);
      return attachMutationBookmark(response, request, siteEnv.DB);
    }

    // 2. Browser Admin API (`/api/admin/*`, requires Cloudflare Access in production).
    if (path.startsWith("/api/admin/")) {
      return handleAdminGatewayRequest(request, env, (req, gatewayEnv) => dispatchBackendAdmin(req, gatewayEnv, siteCtx));
    }

    // 3. Retired or unknown `/api/*` routes must never fall through to control handlers below.
    if (path === "/api" || path.startsWith("/api/")) {
      return new Response("Not found", { status: 404 });
    }

    // 4. Browser Admin SPA pages (`/admin*`, or `/` on dedicated admin hostnames).
    if (isHtmlNavigation(request) && (path === "/admin" || path.startsWith("/admin/") || (path === "/" && /^(?:admin\.|spontra-admin)/.test(url.hostname)))) {
      return serveAdminSpa(request, env);
    }

    // 5. Direct backend `/admin/*` API calls (signed Bearer session or `/admin/session`).
    if (path === "/admin" || path.startsWith("/admin/")) {
      return dispatchBackendAdmin(request, env, siteCtx);
    }

    // 6. Control and refresh routes.
    if (path.startsWith("/sec-financials/refresh/")) {
      const { handleBusinessFlowRefresh } = await import("./agents/company/earnings/index.ts");
      return handleBusinessFlowRefresh(request, await companyPolicyEnvironment(env));
    }
    if (path.startsWith("/fundamentals/refresh/")) {
      const { handleFundamentalsRefreshRequest } = await import("./foundation/financials/fundamentals-refresh.ts");
      return handleFundamentalsRefreshRequest(request, await companyPolicyEnvironment(env));
    }
    if (request.method !== "POST") {
      return new Response("Not found", { status: 404 });
    }
    const { handleSecAnalysisRequest } = await import("./core.ts");
    return handleSecAnalysisRequest(request, await companyPolicyEnvironment(env));
  },

  /**
   * The schedule discovers new SEC filings and refreshes reference closes independently of valuation research. Everything a
   * filing leads to runs on the events and tasks queues. A failed discovery fails the invocation, which is what
   * Cloudflare's error notification watches. The admin's scheduled-analysis switch is applied inside discovery.
   */
  async scheduled(_controller: ScheduledController, env: AnalysisEnv) {
    env = await companyPolicyEnvironment(env);
    const [
      { pipelineEntry },
      { runSecDiscovery },
      { refreshValuationQuotes },
      { refreshMacroTelemetryAndSchedule },
      { refreshPortfolioCacheIfDue },
      { flushOutbox },
    ] = await Promise.all([
      import("./pipeline/consumer.ts"),
      import("./pipeline/discovery.ts"),
      import("./agents/company/valuation/index.ts"),
      import("./agents/market/macro/index.ts"),
      import("./agents/user/portfolio-risk/index.ts"),
      import("./pipeline/outbox.ts"),
    ]);
    await pipelineEntry(env);
    try {
      console.log(JSON.stringify({ event: "sec-discovery", ...await runSecDiscovery(env) }));

    } finally {
      try { console.log(JSON.stringify({ event: "valuation-quotes", ...await refreshValuationQuotes(env) })); }
      catch (error) { console.error(JSON.stringify({ event: "valuation-quotes", error: error instanceof Error ? error.message : String(error) })); }
      try {
        const macroResult = await refreshMacroTelemetryAndSchedule(env);
        console.log(JSON.stringify({ event: "macro-telemetry", ...macroResult, valuationPack: undefined, signals: macroResult.signals?.length ?? 0, notableSignals: macroResult.notableSignals?.length ?? 0 }));
        if (!macroResult.skipped && macroResult.snapshotId && macroResult.asOf && (macroResult.notableSignals?.length || macroResult.valuationPack)) {
          const { dispatchMacroSignalEvents } = await import("./agents/user/chat/index.ts");
          const fanout = await dispatchMacroSignalEvents(env, {
            snapshotId: macroResult.snapshotId,
            asOf: macroResult.asOf,
            signals: macroResult.notableSignals ?? [],
            yieldCurveAnalysis: macroResult.yieldCurveAnalysis ?? null,
            valuationPack: macroResult.valuationPack ?? null,
          });
          if (fanout.dispatched > 0) {
            console.log(JSON.stringify({ event: "user-agent-macro-signals", ...fanout }));
          }
        }
      }
      catch (error) { console.error(JSON.stringify({ event: "macro-telemetry", error: error instanceof Error ? error.message : String(error) })); }
      try {
        const portfolioResult = await refreshPortfolioCacheIfDue(env);
        console.log(JSON.stringify({ event: "portfolio-cache", ...portfolioResult }));
        if (portfolioResult.status === "refreshed" && portfolioResult.payloadHash && portfolioResult.syncedAt) {
          const { dispatchPortfolioSyncEvent } = await import("./agents/user/chat/index.ts");
          const fanout = await dispatchPortfolioSyncEvent(env, {
            payloadHash: portfolioResult.payloadHash,
            syncedAt: portfolioResult.syncedAt,
          });
          if (fanout.dispatched > 0) {
            console.log(JSON.stringify({ event: "user-agent-portfolio-sync", ...fanout }));
          }
        }
      }
      catch (error) { console.error(JSON.stringify({ event: "portfolio-cache", error: error instanceof Error ? error.message : String(error) })); }
      // Filings just discovered go out now rather than at the next invocation.
      await flushOutbox(env).catch((error: unknown) => console.error(JSON.stringify({ event: "pipeline-outbox", error: error instanceof Error ? error.message : String(error) })));
    }
  },

  /** The events, tasks and dead-letter queues of the event-driven pipeline. */
  async queue(batch: MessageBatch<unknown>, env: AnalysisEnv) {
    const { handlePipelineQueue } = await import("./pipeline/consumer.ts");
    await handlePipelineQueue(batch, await companyPolicyEnvironment(env));
  },
} satisfies ExportedHandler<AnalysisEnv>;

export default worker;
