import {
  REBALANCE_ACTION_TYPES,
  USER_RISK_GUARDRAIL_KINDS,
  adaptUserAgentStateForClient,
  adaptUserBriefingsForLegacyClient,
  getUserAgentStub,
  registerUserAgentSubscriber,
  parseUserChatMessage,
  updateMacroPushDevice,
  type RebalanceActionInput,
  type UserAgentCallerContext,
  type UserRiskGuardrailInput,
} from "../../agents/user/chat/index.ts";
import {
  AI_CONSENT_REQUIRED_CODE,
  AI_CONSENT_REQUIRED_MESSAGE_ZH,
  CURRENT_AI_CONSENT_DISCLOSURE_VERSION,
  hasActiveAiConsent,
  updateUserAiConsent,
  upsertUserInvestmentProfile,
  userAiConsentPatchSchema,
  userInvestmentProfilePatchSchema,
} from "../../foundation/user-profile/index.ts";
import {
  assertPortfolioOwnerAccess,
  diagnoseLivePortfolio,
  readPortfolioDashboard,
} from "../../agents/user/portfolio-risk/index.ts";
import { AiConsentRequiredError } from "../../agents/user/portfolio-risk/diagnose.ts";
import { getInquiryAgent } from "../../agents/research/reader.ts";
import { sha256 } from "../../lib/sha256.ts";
import { authenticateRequest } from "../../foundation/auth/index.ts";
import { readUserProfile, updateUserDisplayName, updateUserWatchlist } from "../services/user/profile.ts";
import type { InterfaceReadEnv, SiteContext } from "../types.ts";
import { matchesEtag } from "./http.ts";

const root = "/api/profile/v1";
const headers = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });
const aiConsentRequiredResponse = () =>
  json(
    {
      error: AI_CONSENT_REQUIRED_MESSAGE_ZH,
      code: AI_CONSENT_REQUIRED_CODE,
      requiredDisclosureVersion: CURRENT_AI_CONSENT_DISCLOSURE_VERSION,
    },
    403,
  );

const VALID_GUARDRAIL_KINDS = new Set<string>(USER_RISK_GUARDRAIL_KINDS);

const VALID_REBALANCE_ACTIONS = new Set<string>(REBALANCE_ACTION_TYPES);

export async function handleProfileRequest(
  request: Request,
  env: InterfaceReadEnv,
  ctx?: SiteContext,
): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;

  const item = /^\/api\/profile\/v1\/watchlist\/([A-Z0-9.-]{1,12})$/.exec(pathname);
  const isInvestmentProfile = pathname === `${root}/investment-profile`;
  const isAiConsent = pathname === `${root}/ai-consent`;
  const isPortfolioGet = pathname === `${root}/portfolio`;
  const isPortfolioDiagnose = pathname === `${root}/portfolio/diagnose`;
  const inquiry = /^\/api\/profile\/v1\/agent\/research\/(pr_[a-f0-9]{32})$/.exec(pathname);
  const isAgentState = pathname === `${root}/agent/state`;
  const isMacroPush = pathname === `${root}/agent/macro-push`;
  const isAgentMessages = pathname === `${root}/agent/messages`;
  const isAgentAbort = pathname === `${root}/agent/abort`;
  const isAgentBriefingsReadAll = pathname === `${root}/agent/briefings/read-all`;
  const agentBriefingItem = /^\/api\/profile\/v1\/agent\/briefings\/([A-Za-z0-9_-]{4,64})$/.exec(pathname);
  const isAgentGuardrails = pathname === `${root}/agent/guardrails`;
  const agentGuardrailItem = /^\/api\/profile\/v1\/agent\/guardrails\/([A-Za-z0-9_-]{4,64})$/.exec(pathname);
  const isAgentSimulate = pathname === `${root}/agent/simulate`;

  const isAgentRoute =
    Boolean(inquiry) ||
    isAgentState ||
    isAgentMessages ||
    isAgentAbort ||
    isAgentBriefingsReadAll ||
    Boolean(agentBriefingItem) ||
    isAgentGuardrails ||
    Boolean(agentGuardrailItem) ||
    isAgentSimulate;

  if (pathname !== root && !item && !isInvestmentProfile && !isAiConsent && !isPortfolioGet && !isPortfolioDiagnose && !isAgentRoute && !isMacroPush) {
    return json({ error: "Not found" }, 404);
  }

  const method = request.method;
  if (isPortfolioGet || isAgentState || inquiry) {
    if (method !== "GET") return json({ error: "Method not allowed" }, 405);
  } else if (isPortfolioDiagnose || isAgentMessages || isAgentAbort || isAgentBriefingsReadAll || isAgentSimulate) {
    if (method !== "POST") return json({ error: "Method not allowed" }, 405);
  } else if (agentBriefingItem || isInvestmentProfile || isAiConsent) {
    if (method !== "PATCH") return json({ error: "Method not allowed" }, 405);
  } else if (isAgentGuardrails) {
    if (method !== "PUT") return json({ error: "Method not allowed" }, 405);
  } else if (agentGuardrailItem) {
    if (method !== "DELETE") return json({ error: "Method not allowed" }, 405);
  } else if ((item || isMacroPush) ? method !== "PUT" && method !== "DELETE" : method !== "GET" && method !== "PATCH") {
    return json({ error: "Method not allowed" }, 405);
  }

  const db = env.DB;
  if (!db) return json({ error: "Profile unavailable" }, 503);
  const auth = await authenticateRequest(request, env, { scope: "user" });
  if (auth.status !== "ok") {
    if (auth.status === "unconfigured") return json({ error: "Profile unavailable" }, 503);
    if (auth.status === "forbidden") return json({ error: "此 Google 账号暂未获得访问权限。" }, 403);
    return json({ error: "Sign in required" }, 401);
  }
  if (auth.user.via === "cookie" && method !== "GET" && request.headers.get("origin") !== url.origin) {
    return json({ error: "请求来源无效" }, 403);
  }

  const identity = { id: auth.user.id, email: auth.user.email };
  if (inquiry) {
    try {
      const agent = await getInquiryAgent(env, inquiry[1]!);
      const report = await agent.inquiryReport((await sha256(identity.id)).slice(0, 24));
      return report ? json(report) : json({ error: "报告不存在或不可访问。" }, 404);
    } catch {
      return json({ error: "研究报告服务暂不可用。" }, 503);
    }
  }

  if (isMacroPush) {
    if (method === "PUT" && env.PUBLIC_READ_LIMIT &&
      !(await env.PUBLIC_READ_LIMIT.limit({ key: `profile:macro-push:${identity.id}` })).success) {
      return json({ error: "请求过于频繁，请稍后重试。" }, 429);
    }
    if (Number(request.headers.get("content-length") ?? 0) > 4096) return json({ error: "请求体过大。" }, 413);
    const raw = await request.arrayBuffer();
    if (raw.byteLength > 4096) return json({ error: "请求体过大。" }, 413);
    let body: unknown;
    try { body = JSON.parse(new TextDecoder().decode(raw)); } catch { return json({ error: "请求格式无效。" }, 400); }
    try {
      const caller = method === "PUT" ? await readAgentCaller(db, env, identity) : null;
      const topics = (body as { topics?: unknown } | null)?.topics;
      if (method === "PUT" && Array.isArray(topics) && topics.includes("portfolio_news") && !caller?.hasPortfolioAccess) {
        return json({ error: "仅持仓账户可以订阅持仓新闻推送。" }, 403);
      }
      const result = await updateMacroPushDevice(env, db, identity.id, method, body);
      if (!result) return json({ error: "推送设备参数无效。" }, 400);
      if (caller) await registerUserAgentSubscriber(db, caller);
      if (caller?.hasPortfolioAccess && (!result.topics || result.topics.includes("macro_signal")) && result.configured && env.USER_AGENTS &&
          (body as { environment?: string }).environment === "production") {
        // Only an already-authorized, completed owner check may be resumed.
        // Registration cannot initiate a review or select a different recipient.
        const resume = resumePendingOwnerPush(db, env, identity.id, (body as { clientBuild?: unknown }).clientBuild).catch(() => undefined);
        if (ctx) ctx.waitUntil(resume);
        else await resume;
      }
      return json(result);
    } catch {
      return json({ error: "推送设备服务暂不可用。" }, 503);
    }
  }

  if (isAiConsent) {
    if (Number(request.headers.get("content-length") ?? 0) > 2048) return json({ error: "请求体过大。" }, 413);
    const raw = await request.text();
    if (raw.length > 2048) return json({ error: "请求体过大。" }, 413);
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return json({ error: "请求格式无效。" }, 400); }
    const parsed = userAiConsentPatchSchema.safeParse(body);
    if (!parsed.success) return json({ error: "AI 数据共享授权参数无效。" }, 400);
    const updated = await updateUserAiConsent(db, identity, parsed.data).catch(() => null);
    if (updated === "stale_disclosure_version") {
      return json(
        {
          error: "第三方 AI 数据共享说明版本已更新，请重新确认后再启用。",
          code: "stale_disclosure_version",
          requiredDisclosureVersion: CURRENT_AI_CONSENT_DISCLOSURE_VERSION,
        },
        400,
      );
    }
    if (!updated) return json({ error: "AI 数据共享设置暂时无法保存，请稍后重试。" }, 503);
    return json(updated);
  }

  if (isInvestmentProfile) {
    if (Number(request.headers.get("content-length") ?? 0) > 8192) return json({ error: "请求体过大。" }, 413);
    const raw = await request.text();
    if (raw.length > 8192) return json({ error: "请求体过大。" }, 413);
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return json({ error: "请求格式无效。" }, 400); }
    const parsed = userInvestmentProfilePatchSchema.safeParse(body);
    if (!parsed.success) return json({ error: "投资画像参数无效。" }, 400);
    const bundle = await upsertUserInvestmentProfile(db, identity, parsed.data).catch(() => null);
    if (!bundle) return json({ error: "投资风格暂时无法保存，请稍后重试。" }, 503);
    const caller: UserAgentCallerContext = {
      userId: identity.id,
      email: identity.email,
      displayName: bundle.displayName || identity.email.split("@")[0] || "",
      watchlist: bundle.watchlist,
      hasPortfolioAccess: assertPortfolioOwnerAccess(env, identity.email).allowed,
    };
    const stub = await getUserAgentStub(env, identity.id);
    if (stub) {
      const syncPromise = stub.syncProfileSchedule(caller).catch(() => undefined);
      if (ctx) ctx.waitUntil(syncPromise);
      else await syncPromise;
    }
    return json(bundle);
  }

  if (isAgentRoute) {
    return handleAgentRoute({
      request,
      url,
      env,
      ctx,
      db,
      identity,
      isAgentState,
      isAgentMessages,
      isAgentAbort,
      isAgentBriefingsReadAll,
      briefingId: agentBriefingItem?.[1] ?? null,
      isAgentGuardrails,
      guardrailId: agentGuardrailItem?.[1] ?? null,
      isAgentSimulate,
    });
  }

  if (isPortfolioGet || isPortfolioDiagnose) {
    const access = assertPortfolioOwnerAccess(env, identity.email);
    if (!access.allowed) return json({ error: access.reason }, 403);
    try {
      const forceRefresh = url.searchParams.get("refresh") === "1" || url.searchParams.get("refresh") === "true";
      if ((isPortfolioDiagnose || forceRefresh) && env.PUBLIC_READ_LIMIT) {
        const rateKey = `profile:${isPortfolioDiagnose ? "portfolio-diagnose" : "portfolio-refresh"}:${identity.id}`;
        if (!(await env.PUBLIC_READ_LIMIT.limit({ key: rateKey })).success) {
          return json({ error: "请求过于频繁，请稍后重试。" }, 429);
        }
      }
      if (isPortfolioGet) {
        const diagnosisId = url.searchParams.get("diagnosisId")?.trim() || undefined;
        const { dashboard, etag } = await readPortfolioDashboard(env, {
          diagnosisId,
          forceRefresh,
          waitUntil: ctx ? (promise) => ctx.waitUntil(promise) : undefined,
        });
        const portfolioHeaders: Record<string, string> = {
          ...headers,
          vary: "Authorization, Cookie",
          etag,
          "x-portfolio-cache-source": dashboard.cache?.source ?? "live",
          "x-portfolio-refreshing": dashboard.cache?.refreshing ? "1" : "0",
          ...(dashboard.cache?.syncedAt ? { "x-portfolio-synced-at": dashboard.cache.syncedAt } : {}),
        };
        if (!forceRefresh && matchesEtag(request.headers.get("if-none-match"), etag)) {
          return new Response(null, { status: 304, headers: portfolioHeaders });
        }
        return Response.json(dashboard, { status: 200, headers: portfolioHeaders });
      }
      if (isPortfolioDiagnose && !(await hasActiveAiConsent(db, identity.id))) {
        return aiConsentRequiredResponse();
      }
      return json(await diagnoseLivePortfolio(env, { forceRefresh, userId: identity.id }));
    } catch (error) {
      if (error instanceof AiConsentRequiredError) {
        return aiConsentRequiredResponse();
      }
      const message = error instanceof Error ? error.message : String(error);
      const isClientErr = /请先配置|没有可供/.test(message);
      return json({ error: message }, isClientErr ? 400 : 502);
    }
  }

  if (item) {
    const result = await updateUserWatchlist(db, identity, item[1]!, method === "PUT" ? "add" : "remove");
    if (result === "invalid_ticker") return json({ error: "Invalid ticker" }, 400);
    if (result === "etf_not_supported") return json({ error: "自选仅支持个股，不支持添加 ETF。" }, 400);
    return json(result);
  }

  if (method === "PATCH") {
    if (Number(request.headers.get("content-length") ?? 0) > 1024) return json({ error: "Invalid display name" }, 400);
    const raw = await request.text();
    if (raw.length > 1024) return json({ error: "Invalid display name" }, 400);
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return json({ error: "Invalid display name" }, 400); }
    const value = body && typeof body === "object" && "displayName" in body ? body.displayName : null;
    if (typeof value !== "string" || value.trim().length > 48) return json({ error: "Invalid display name" }, 400);
    return json(await updateUserDisplayName(db, identity, value));
  }

  return json(await readUserProfile(db, identity));
}

async function readAgentCaller(
  db: D1Database,
  env: InterfaceReadEnv,
  identity: { id: string; email: string },
): Promise<UserAgentCallerContext> {
  const profile = await readUserProfile(db, identity);
  return {
    userId: identity.id,
    email: identity.email,
    displayName: profile.displayName || identity.email.split("@")[0] || "",
    watchlist: profile.watchlist,
    hasPortfolioAccess: assertPortfolioOwnerAccess(env, identity.email).allowed,
  };
}

async function handleAgentRoute(input: {
  request: Request;
  url: URL;
  env: InterfaceReadEnv;
  ctx?: SiteContext;
  db: D1Database;
  identity: { id: string; email: string };
  isAgentState: boolean;
  isAgentMessages: boolean;
  isAgentAbort: boolean;
  isAgentBriefingsReadAll: boolean;
  briefingId: string | null;
  isAgentGuardrails: boolean;
  guardrailId: string | null;
  isAgentSimulate: boolean;
}): Promise<Response> {
  const stub = await getUserAgentStub(input.env, input.identity.id);
  if (!stub) {
    return json({ error: "主页 Agent 服务暂未启用。" }, 503);
  }

  const caller = await readAgentCaller(input.db, input.env, input.identity);
  const incremental = input.isAgentState && Number(input.url.searchParams.get("afterSeq")) > 0;
  const registerPromise = registerUserAgentSubscriber(input.db, caller, new Date().toISOString(), incremental);
  if (input.ctx) input.ctx.waitUntil(registerPromise);
  else await registerPromise;

  const clientCaps = (input.request.headers.get("x-spontra-agent-capabilities") ?? "").toLowerCase().split(/[,\s]+/);
  const supportsMacroSignalCard = clientCaps.includes("macro_signal");
  const supportsPrivateResearch = clientCaps.includes("private_research");
  const supportsCompanionV1 = clientCaps.includes("companion_v1");
  const supportsA2UI = clientCaps.includes("a2ui_v1");
  const supportsCharts = supportsA2UI && clientCaps.includes("a2ui_charts_v1");
  const supportsComposition = supportsA2UI && clientCaps.includes("a2ui_compose_v1");
  const supportsProgress = clientCaps.includes("progress_v1");
  const capabilities = { supportsMacroSignalCard, supportsPrivateResearch, supportsCompanionV1, supportsA2UI, supportsCharts, supportsComposition, supportsProgress };

  try {
    if (input.isAgentState) {
      const afterSeqRaw = Number(input.url.searchParams.get("afterSeq") ?? "0");
      const beforeSeq = input.url.searchParams.has("beforeSeq") ? Number(input.url.searchParams.get("beforeSeq")) : undefined;
      const limitRaw = Number(input.url.searchParams.get("limit") ?? "60");
      const afterSeq = Number.isFinite(afterSeqRaw) && afterSeqRaw > 0 ? Math.floor(afterSeqRaw) : 0;
      if (beforeSeq !== undefined && (afterSeq > 0 || !Number.isSafeInteger(beforeSeq) || beforeSeq < 1)) {
        return json({ error: "beforeSeq 必须为正整数，不能与 afterSeq 同时使用。" }, 400);
      }
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(100, Math.floor(limitRaw)) : 60;
      const threadItemId = input.url.searchParams.get("threadItemId");
      if (threadItemId !== null && !/^[A-Za-z0-9_-]{4,96}$/.test(threadItemId)) {
        return json({ error: "Invalid thread item ID" }, 400);
      }
      if (threadItemId?.startsWith("news_") && !caller.hasPortfolioAccess) {
        return json({ error: "此账户无法查看持仓新闻。" }, 403);
      }
      const state = await stub.readState(caller, threadItemId ? { threadItemId }
        : beforeSeq === undefined ? { afterSeq, limit } : { beforeSeq, limit });
      return json(adaptUserAgentStateForClient(state, capabilities));
    }

    if (input.isAgentMessages) {
      if (!(await hasActiveAiConsent(input.db, input.identity.id))) {
        return aiConsentRequiredResponse();
      }
      if (input.env.PUBLIC_READ_LIMIT) {
        if (!(await input.env.PUBLIC_READ_LIMIT.limit({ key: `profile:agent-messages:${input.identity.id}` })).success) {
          return json({ error: "请求过于频繁，请稍后重试。" }, 429);
        }
      }
      const raw = await input.request.text();
      if (raw.length > 32_768) return json({ error: "消息体过大。" }, 400);
      let body: { clientMessageId?: unknown; text?: unknown; attachments?: unknown; replyToItemId?: unknown };
      try {
        body = JSON.parse(raw) as typeof body;
      } catch {
        return json({ error: "请求格式无效。" }, 400);
      }
      const parsed = parseUserChatMessage(body);
      if ("error" in parsed) return json(parsed, 400);
      const clientMessageId =
        typeof body.clientMessageId === "string" && body.clientMessageId.trim()
          ? body.clientMessageId.trim().slice(0, 96)
          : `msg_${crypto.randomUUID()}`;

      const doReq = new Request("https://user-agent.internal/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ caller, clientMessageId, ...parsed, ...capabilities }),
      });
      return stub.fetch(doReq);
    }

    if (input.isAgentAbort) {
      const body = (await input.request.json().catch(() => null)) as { operationId?: unknown } | null;
      const operationId = typeof body?.operationId === "string" ? body.operationId.trim() : "";
      if (!operationId || operationId.length > 96) return json({ error: "请提供要停止的请求编号。" }, 400);
      return json(await stub.abortTurn(operationId));
    }

    if (input.isAgentBriefingsReadAll) {
      const res = await stub.markAllBriefingsRead();
      return json(supportsMacroSignalCard ? res : { ...res, briefings: adaptUserBriefingsForLegacyClient(res.briefings) });
    }

    if (input.briefingId) {
      const body = (await input.request.json().catch(() => ({}))) as { read?: unknown; dismiss?: unknown };
      const res = await stub.updateBriefing(input.briefingId, {
        read: body.read === true || body.dismiss !== true,
        dismiss: body.dismiss === true,
      });
      return json(supportsMacroSignalCard ? res : { ...res, briefings: adaptUserBriefingsForLegacyClient(res.briefings) });
    }

    if (input.isAgentGuardrails) {
      const body = (await input.request.json().catch(() => null)) as Record<string, unknown> | null;
      if (
        !body ||
        typeof body.kind !== "string" ||
        !VALID_GUARDRAIL_KINDS.has(body.kind) ||
        typeof body.threshold !== "number" ||
        !Number.isFinite(body.threshold)
      ) {
        return json({ error: "风控红线参数无效。" }, 400);
      }
      const ruleInput: UserRiskGuardrailInput = {
        ...(typeof body.ruleId === "string" && body.ruleId.trim() ? { ruleId: body.ruleId.trim() } : {}),
        kind: body.kind as UserRiskGuardrailInput["kind"],
        ticker: typeof body.ticker === "string" && body.ticker.trim() ? body.ticker.trim().toUpperCase() : null,
        ...(typeof body.label === "string" && body.label.trim() ? { label: body.label.trim().slice(0, 120) } : {}),
        threshold: body.threshold,
        enabled: body.enabled !== false,
      };
      return json(await stub.upsertGuardrailRpc(caller, ruleInput));
    }

    if (input.guardrailId) {
      return json(await stub.deleteGuardrailRpc(caller, input.guardrailId));
    }

    if (input.isAgentSimulate) {
      const body = (await input.request.json().catch(() => null)) as { actions?: unknown } | null;
      if (!body || !Array.isArray(body.actions) || body.actions.length === 0 || body.actions.length > 8) {
        return json({ error: "请提供 1–8 条有效的调仓推演动作。" }, 400);
      }
      const actions: RebalanceActionInput[] = [];
      for (const raw of body.actions) {
        if (!raw || typeof raw !== "object") return json({ error: "调仓动作格式无效。" }, 400);
        const rec = raw as Record<string, unknown>;
        if (
          typeof rec.ticker !== "string" ||
          !rec.ticker.trim() ||
          typeof rec.action !== "string" ||
          !VALID_REBALANCE_ACTIONS.has(rec.action) ||
          typeof rec.value !== "number" ||
          !Number.isFinite(rec.value)
        ) {
          return json({ error: "调仓动作参数无效。" }, 400);
        }
        actions.push({
          ticker: rec.ticker.trim().toUpperCase(),
          positionId: typeof rec.positionId === "string" ? rec.positionId : null,
          action: rec.action as RebalanceActionInput["action"],
          value: rec.value,
          note: typeof rec.note === "string" ? rec.note.slice(0, 120) : null,
        });
      }
      const result = await stub.simulateRebalanceRpc(caller, actions);
      return json(supportsCharts ? result : { ...result, appliedSummary: [] });
    }

    return json({ error: "Not found" }, 404);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const isClientErr = /未接入|没有可供|Invalid|参数无效/.test(message);
    return json({ error: message }, isClientErr ? 400 : 502);
  }
}


async function resumePendingOwnerPush(db: D1Database, env: InterfaceReadEnv, userId: string, clientBuild: unknown) {
  if (typeof clientBuild === "string" && /^\d{1,10}$/.test(clientBuild)) {
    const armed = await db.prepare(`SELECT 1 FROM macro_owner_check WHERE id=1 AND action='done'
      AND json_extract(status_json,'$.openCheck.state')='armed'
      AND json_extract(status_json,'$.openCheck.build')=?`).bind(clientBuild).first();
    if (armed) {
      const stub = await getUserAgentStub(env, userId);
      await stub?.macroOwnerTest({ verifyOpenOnBuild: clientBuild });
      return;
    }
  }
  const advanced = await db.prepare(`UPDATE macro_owner_check SET action='push'
    WHERE id=1 AND action='done'
      AND json_extract(status_json, '$.phase')='completed'
      AND json_extract(status_json, '$.pushState')='waiting'
      AND julianday(json_extract(status_json, '$.startedAt')) >= julianday('now', '-24 hours')`).run();
  if (!advanced.meta.changes) return;
  const stub = await getUserAgentStub(env, userId);
  if (!stub) return;
  const status = await stub.macroOwnerTest("push");
  if (status.phase === "completed" && "pushState" in status && status.pushState !== "sending") {
    await db.prepare("UPDATE macro_owner_check SET action='done',status_json=?,updated_at=? WHERE id=1 AND action='push'")
      .bind(JSON.stringify(status), new Date().toISOString()).run();
  }
}
