import type { MacroSignalCategory } from "../../../foundation/macro/index.ts";
import { sha256 } from "../../../lib/sha256.ts";
import type { AnalysisEnv, MacroPushEnv } from "../../../operations.ts";

type Environment = "sandbox" | "production";
type Device = {
  device_token: string;
  environment: Environment;
  binding_id: string;
  registered_at: number;
};

type PushTopic = "macro_signal" | "portfolio_news";
type PushTarget = {
  userId: string;
  briefingId: string;
  threadItemId: string;
};
type MacroPushInput = PushTarget & {
  category: MacroSignalCategory;
  ownerTest?: boolean;
  verifyOpen?: boolean;
};
type PushInput = (MacroPushInput & { kind: "macro_signal" }) | (PushTarget & { kind: "portfolio_news" });

type PushResult = { accepted: number; failed: number; removed: number; skipped: number };

const titles: Record<MacroSignalCategory, string> = {
  yield_curve: "美债收益率曲线",
  credit_stress: "信用利差",
  real_rates: "实际利率与美债收益率",
  liquidity: "美元流动性",
  inflation: "通胀",
  growth_labor: "就业与增长",
  volatility_positioning: "市场波动",
};

function credentials(env: MacroPushEnv, environment: Environment) {
  const sandbox = environment === "sandbox";
  const teamId = env.APNS_TEAM_ID?.trim();
  const keyId = (sandbox ? env.APNS_SANDBOX_KEY_ID : env.APNS_KEY_ID)?.trim();
  const key = (sandbox ? env.APNS_SANDBOX_PRIVATE_KEY : env.APNS_PRIVATE_KEY)?.trim();
  if (!teamId || !keyId || !key || !/^[A-Z0-9]{10}$/.test(teamId) || !/^[A-Z0-9]{10}$/.test(keyId)) return null;
  return { teamId, keyId, key, environment };
}

export async function updateMacroPushDevice(
  env: MacroPushEnv,
  db: D1Database,
  userId: string,
  method: string,
  data: unknown,
): Promise<{ ok: true; configured: boolean; accountTag: string; topics?: PushTopic[] } | null> {
  if (!userId || !data || typeof data !== "object") return null;
  const { installationId, deviceToken, environment, topics } = data as Record<string, unknown>;
  let selected: PushTopic[] | undefined;
  if (typeof installationId !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(installationId)) return null;
  const installation = installationId.toLowerCase();
  if (method === "DELETE") {
    await db.prepare("DELETE FROM macro_push_devices WHERE user_sub = ? AND installation_id = ?")
      .bind(userId, installation).run();
  } else if (method === "PUT") {
    if ((environment !== "sandbox" && environment !== "production")
      || typeof deviceToken !== "string" || !/^(?:[0-9a-f]{2})+$/i.test(deviceToken)) return null;
    if (topics !== undefined) {
      if (!Array.isArray(topics) || topics.length < 1 || topics.length > 2 || new Set(topics).size !== topics.length
        || !topics.every((topic): topic is PushTopic => topic === "macro_signal" || topic === "portfolio_news")) return null;
      selected = topics;
    }
    // Both the installation and the APNs token are unique. Replace both previous owners atomically.
    await db.prepare(
      `INSERT OR REPLACE INTO macro_push_devices
         (installation_id, device_token, environment, user_sub, binding_id, registered_at, macro_enabled, portfolio_news_enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(installation, deviceToken.toLowerCase(), environment, userId, crypto.randomUUID(), Date.now(),
      Number(!selected || selected.includes("macro_signal")), Number(!!selected?.includes("portfolio_news"))).run();
  } else {
    return null;
  }
  const configured = environment === "sandbox" || environment === "production"
    ? Boolean(credentials(env, environment))
    : Boolean(credentials(env, "sandbox") || credentials(env, "production"));
  return { ok: true, configured, accountTag: await sha256(userId), ...(selected ? { topics: selected } : {}) };
}

type Credentials = NonNullable<ReturnType<typeof credentials>>;
const providerTokens = new Map<Environment, { identity: string; issuedAt: number; token: Promise<string> }>();
const encoder = new TextEncoder();

function base64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

async function signToken(auth: Credentials, issuedAt: number) {
  const body = auth.key.replaceAll("\\n", "\n").replace(/-----(?:BEGIN|END) PRIVATE KEY-----|\s/g, "");
  const key = await crypto.subtle.importKey(
    "pkcs8", Uint8Array.from(atob(body), (char) => char.charCodeAt(0)),
    { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"],
  );
  const header = base64Url(encoder.encode(JSON.stringify({ alg: "ES256", kid: auth.keyId })));
  const claims = base64Url(encoder.encode(JSON.stringify({ iss: auth.teamId, iat: issuedAt })));
  const data = `${header}.${claims}`;
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(data));
  return `${data}.${base64Url(new Uint8Array(signature))}`;
}

async function providerToken(auth: Credentials) {
  const identity = await sha256(`${auth.teamId}:${auth.keyId}:${auth.key}`);
  const now = Math.floor(Date.now() / 1000);
  const cached = providerTokens.get(auth.environment);
  if (cached?.identity === identity && now >= cached.issuedAt && now - cached.issuedAt < 45 * 60) return cached.token;
  const token = signToken(auth, now);
  providerTokens.set(auth.environment, { identity, issuedAt: now, token });
  try {
    return await token;
  } catch (error) {
    if (providerTokens.get(auth.environment)?.token === token) providerTokens.delete(auth.environment);
    throw error;
  }
}

async function deliver(
  db: D1Database, device: Device, input: PushTarget, payload: string, auth: Credentials, fetcher: typeof fetch,
): Promise<keyof PushResult> {
  const host = auth.environment === "sandbox" ? "api.sandbox.push.apple.com" : "api.push.apple.com";
  const response = await fetcher(`https://${host}/3/device/${device.device_token}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `bearer ${await providerToken(auth)}`,
      "apns-topic": "com.spontra.ios",
      "apns-push-type": "alert",
      "apns-priority": "10",
      "apns-expiration": "0",
      "apns-collapse-id": input.briefingId,
    },
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
    body: payload,
  });
  if (response.status === 200) return "accepted";
  const error = await response.json<{ reason?: string; timestamp?: number }>().catch(() => null);
  const invalid = response.status === 410 && (!error?.timestamp || error.timestamp >= device.registered_at);
  const badToken = response.status === 400 && (error?.reason === "BadDeviceToken" || error?.reason === "DeviceTokenNotForTopic");
  if (invalid || badToken) {
    // A late rejection must never delete a new registration, even if the token is identical.
    const removed = await db.prepare("DELETE FROM macro_push_devices WHERE user_sub = ? AND device_token = ? AND binding_id = ?")
      .bind(input.userId, device.device_token, device.binding_id).run();
    if (removed.meta.changes) return "removed";
  }
  return "failed";
}

export function sendMacroPush(env: AnalysisEnv, input: MacroPushInput, fetcher: typeof fetch = fetch) {
  return sendPush(env, { ...input, kind: "macro_signal" }, fetcher);
}

export function sendPortfolioNewsPush(env: AnalysisEnv, input: PushTarget, fetcher: typeof fetch = fetch) {
  return sendPush(env, { ...input, kind: "portfolio_news" }, fetcher);
}

async function sendPush(
  env: AnalysisEnv,
  input: PushInput,
  fetcher: typeof fetch = fetch,
): Promise<PushResult> {
  const result = { accepted: 0, failed: 0, removed: 0, skipped: 0 };
  const db = env.DB;
  const production = credentials(env, "production");
  const sandbox = credentials(env, "sandbox");
  const macro = input.kind === "macro_signal";
  if (!db || (!production && !sandbox) || !input.userId
    || (macro ? !Object.hasOwn(titles, input.category) : !input.threadItemId?.startsWith("news_"))
    || !/^[\w-]{4,64}$/.test(input.briefingId) || !/^[\w-]{4,96}$/.test(input.threadItemId)) {
    return { ...result, skipped: 1 };
  }
  try {
    const payload = JSON.stringify({
      aps: {
        alert: !macro
          ? { title: "持仓新闻", body: "有新的核查结果，点开查看分析。" }
          : input.ownerTest
          ? { title: "【测试】" + titles[input.category], body: input.verifyOpen ? "点开查看已生成的逐公司分析。" : "宏观通知测试已完成，点开查看分析。" }
          : { title: titles[input.category], body: "宏观提醒已更新，点开查看分析。" },
        sound: "default",
        "thread-id": macro ? "macro" : "portfolio-news",
      },
      kind: input.kind,
      accountTag: await sha256(input.userId),
      briefingId: input.briefingId,
      threadItemId: input.threadItemId,
    });
    const { results } = await db.prepare(
      `SELECT device_token, environment, binding_id, registered_at FROM macro_push_devices
       WHERE user_sub = ? AND ${macro ? "macro_enabled" : "portfolio_news_enabled"} = 1
       ORDER BY registered_at DESC`,
    ).bind(input.userId).all<Device>();
    if (macro && input.verifyOpen && (results.length !== 1 || results[0]?.environment !== "production")) {
      return { ...result, skipped: 1 };
    }
    const devices = macro && input.ownerTest ? results.slice(0, 1) : results;
    if (!devices.length && (!macro || input.ownerTest)) result.skipped++;
    for (let i = 0; i < devices.length; i += 4) {
      await Promise.all(devices.slice(i, i + 4).map(async (device) => {
        const auth = device.environment === "sandbox" ? sandbox : production;
        if (!auth) {
          result.skipped++;
          return;
        }
        const status = await deliver(db, device, input, payload, auth, fetcher).catch(() => "failed" as const);
        result[status]++;
      }));
    }
  } catch {
    result.failed++;
  }
  return result;
}
