import {
  adaptUserAgentStateForLegacyClient,
  getUserAgentStub,
  registerUserAgentSubscriber,
  type RebalanceActionInput,
  type UserAgentCallerContext,
  type UserChatAttachment,
  type UserRiskGuardrailInput,
} from "../../agents/user/chat/index.ts";
import {
  assertPortfolioOwnerAccess,
  diagnoseLivePortfolio,
  readPortfolioDashboard,
} from "../../agents/user/portfolio-risk/index.ts";
import { verifyAccessClaims } from "../../foundation/auth/cloudflare-access.ts";
import { readUserProfile, updateUserDisplayName, updateUserWatchlist } from "../services/user/profile.ts";
import type { InterfaceReadEnv, SiteContext } from "../types.ts";

const root = "/api/profile/v1";
const headers = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });

function matchesEtag(header: string | null, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  const normalizedTarget = etag.replace(/^W\//, "");
  return header
    .split(",")
    .map((candidate) => candidate.trim())
    .some((candidate) => candidate === etag || candidate.replace(/^W\//, "") === normalizedTarget);
}

const VALID_GUARDRAIL_KINDS = new Set([
  "max_single_weight",
  "max_underlying_weight",
  "min_cash_pct",
  "min_margin_excess",
  "max_option_notional_pct",
  "price_below",
  "price_above",
  "macro_curve_10y_2y_below",
  "macro_curve_10y_3m_below",
  "macro_hy_oas_above",
  "macro_real_10y_above",
]);

const VALID_REBALANCE_ACTIONS = new Set([
  "trim_pct",
  "add_pct",
  "set_target_weight_pct",
  "delta_amount",
  "close_position",
]);

export async function handleProfileRequest(
  request: Request,
  env: InterfaceReadEnv,
  ctx?: SiteContext,
): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  if (pathname === "/" && request.method === "GET") {
    return new Response(null, {
      status: 302,
      headers: { ...headers, location: "com.spontra.ios:/oauth/callback?error=login_interrupted" },
    });
  }

  const item = /^\/api\/profile\/v1\/watchlist\/([A-Z0-9.-]{1,12})$/.exec(pathname);
  const isPortfolioGet = pathname === `${root}/portfolio`;
  const isPortfolioDiagnose = pathname === `${root}/portfolio/diagnose`;
  const isAgentState = pathname === `${root}/agent/state`;
  const isAgentMessages = pathname === `${root}/agent/messages`;
  const isAgentBriefingsReadAll = pathname === `${root}/agent/briefings/read-all`;
  const agentBriefingItem = /^\/api\/profile\/v1\/agent\/briefings\/([A-Za-z0-9_-]{4,64})$/.exec(pathname);
  const isAgentGuardrails = pathname === `${root}/agent/guardrails`;
  const agentGuardrailItem = /^\/api\/profile\/v1\/agent\/guardrails\/([A-Za-z0-9_-]{4,64})$/.exec(pathname);
  const isAgentSimulate = pathname === `${root}/agent/simulate`;

  const isAgentRoute =
    isAgentState ||
    isAgentMessages ||
    isAgentBriefingsReadAll ||
    Boolean(agentBriefingItem) ||
    isAgentGuardrails ||
    Boolean(agentGuardrailItem) ||
    isAgentSimulate;

  if (pathname !== root && !item && !isPortfolioGet && !isPortfolioDiagnose && !isAgentRoute) {
    return json({ error: "Not found" }, 404);
  }

  const method = request.method;
  if (isPortfolioGet || isAgentState) {
    if (method !== "GET") return json({ error: "Method not allowed" }, 405);
  } else if (isPortfolioDiagnose || isAgentMessages || isAgentBriefingsReadAll || isAgentSimulate) {
    if (method !== "POST") return json({ error: "Method not allowed" }, 405);
  } else if (agentBriefingItem) {
    if (method !== "PATCH") return json({ error: "Method not allowed" }, 405);
  } else if (isAgentGuardrails) {
    if (method !== "GET" && method !== "PUT" && method !== "POST") return json({ error: "Method not allowed" }, 405);
  } else if (agentGuardrailItem) {
    if (method !== "DELETE") return json({ error: "Method not allowed" }, 405);
  } else if (item ? method !== "PUT" && method !== "DELETE" : method !== "GET" && method !== "PATCH") {
    return json({ error: "Method not allowed" }, 405);
  }

  const teamDomain = env.ACCESS_TEAM_DOMAIN?.trim();
  const aud = env.PROFILE_ACCESS_AUD?.trim();
  const db = env.DB;
  if (!teamDomain || !aud || !db) return json({ error: "Profile unavailable" }, 503);
  const assertion = await verifyAccessClaims(request, { teamDomain, aud }, fetch);
  if (assertion.status === "unavailable") return json({ error: "Profile unavailable" }, 503);
  if (assertion.status !== "ok") return json({ error: "Sign in required" }, 401);
  const { sub, email } = assertion.claims;
  if (typeof sub !== "string" || !sub || typeof email !== "string" || !email) {
    return json({ error: "An invited email account is required" }, 401);
  }

  const identity = { id: sub, email };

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
      isAgentBriefingsReadAll,
      briefingId: agentBriefingItem?.[1] ?? null,
      isAgentGuardrails,
      guardrailId: agentGuardrailItem?.[1] ?? null,
      isAgentSimulate,
    });
  }

  if (isPortfolioGet || isPortfolioDiagnose) {
    const access = assertPortfolioOwnerAccess(env, email);
    if (!access.allowed) return json({ error: access.reason }, 403);
    try {
      const forceRefresh = url.searchParams.get("refresh") === "1" || url.searchParams.get("refresh") === "true";
      if (isPortfolioGet) {
        const diagnosisId = url.searchParams.get("diagnosisId")?.trim() || undefined;
        const { dashboard, etag } = await readPortfolioDashboard(env, {
          diagnosisId,
          forceRefresh,
          waitUntil: ctx ? (promise) => ctx.waitUntil(promise) : undefined,
        });
        const portfolioHeaders: Record<string, string> = {
          ...headers,
          vary: "Authorization",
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
      return json(await diagnoseLivePortfolio(env, { forceRefresh }));
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  }

  if (item) {
    const result = await updateUserWatchlist(db, identity, item[1]!, method === "PUT" ? "add" : "remove");
    return result === "invalid_ticker" ? json({ error: "Invalid ticker" }, 400) : json(result);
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

async function handleAgentRoute(input: {
  request: Request;
  url: URL;
  env: InterfaceReadEnv;
  ctx?: SiteContext;
  db: D1Database;
  identity: { id: string; email: string };
  isAgentState: boolean;
  isAgentMessages: boolean;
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

  const profile = await readUserProfile(input.db, input.identity);
  const hasPortfolioAccess = assertPortfolioOwnerAccess(input.env, input.identity.email).allowed;
  const caller: UserAgentCallerContext = {
    userId: input.identity.id,
    email: input.identity.email,
    displayName: profile.displayName || input.identity.email.split("@")[0] || "",
    watchlist: profile.watchlist,
    hasPortfolioAccess,
  };

  const registerPromise = registerUserAgentSubscriber(input.db, caller);
  if (input.ctx) input.ctx.waitUntil(registerPromise);
  else await registerPromise;

  const clientCaps = (input.request.headers.get("x-spontra-agent-capabilities") ?? "").toLowerCase();
  const supportsMacroSignalCard = clientCaps.includes("macro_signal");

  try {
    if (input.isAgentState) {
      const afterSeqRaw = Number(input.url.searchParams.get("afterSeq") ?? "0");
      const limitRaw = Number(input.url.searchParams.get("limit") ?? "60");
      const afterSeq = Number.isFinite(afterSeqRaw) && afterSeqRaw > 0 ? Math.floor(afterSeqRaw) : 0;
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(100, Math.floor(limitRaw)) : 60;
      const state = await stub.readState(caller, { afterSeq, limit });
      return json(supportsMacroSignalCard ? state : adaptUserAgentStateForLegacyClient(state));
    }

    if (input.isAgentMessages) {
      const raw = await input.request.text();
      if (raw.length > 32_768) return json({ error: "消息体过大。" }, 400);
      let body: { clientMessageId?: unknown; text?: unknown; attachments?: unknown };
      try {
        body = JSON.parse(raw) as typeof body;
      } catch {
        return json({ error: "请求格式无效。" }, 400);
      }
      const clientMessageId =
        typeof body.clientMessageId === "string" && body.clientMessageId.trim()
          ? body.clientMessageId.trim().slice(0, 96)
          : `msg_${crypto.randomUUID()}`;
      const text = typeof body.text === "string" ? body.text.trim().slice(0, 6000) : "";
      const attachments: UserChatAttachment[] = Array.isArray(body.attachments)
        ? body.attachments
            .filter(
              (a): a is UserChatAttachment =>
                Boolean(a && typeof a === "object" && typeof (a as { kind?: unknown }).kind === "string"),
            )
            .slice(0, 6)
        : [];
      if (!text && attachments.length === 0) {
        return json({ error: "请输入消息内容或选择快捷上下文。" }, 400);
      }

      const doReq = new Request("https://user-agent.internal/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ caller, clientMessageId, text, attachments, supportsMacroSignalCard }),
      });
      return stub.fetch(doReq);
    }

    if (input.isAgentBriefingsReadAll) {
      return json(await stub.markAllBriefingsRead());
    }

    if (input.briefingId) {
      const body = (await input.request.json().catch(() => ({}))) as { read?: unknown; dismiss?: unknown };
      return json(
        await stub.updateBriefing(input.briefingId, {
          read: body.read === true || body.dismiss !== true,
          dismiss: body.dismiss === true,
        }),
      );
    }

    if (input.isAgentGuardrails) {
      if (input.request.method === "GET") {
        return json(await stub.listGuardrailsRpc(caller));
      }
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
      return json(await stub.simulateRebalanceRpc(caller, actions));
    }

    return json({ error: "Not found" }, 404);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : String(error) }, 400);
  }
}
