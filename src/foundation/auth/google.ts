import { normalizeEmail } from "./config.ts";
import { JWT_SKEW_SECONDS, constantTimeEqual, decodeBase64Url, decodeJsonPart } from "./jwt.ts";

const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const DEFAULT_GOOGLE_CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const RS256 = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const;
const KEYS_TTL_MS = 10 * 60_000;
const KEYS_REFRESH_MS = 60_000;

const jwksCache = new Map<string, { fetchedAt: number; keys: Map<string, CryptoKey> }>();

export type GoogleVerifiedClaims = {
  sub: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function buildGoogleAuthorizationUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
}): string {
  const url = new URL(GOOGLE_AUTH_ENDPOINT);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("prompt", "select_account");
  url.searchParams.set("state", input.state);
  url.searchParams.set("nonce", input.nonce);
  return url.toString();
}

export async function exchangeGoogleCode(input: {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetcher?: typeof fetch;
}): Promise<{ idToken: string }> {
  const fetcher = input.fetcher ?? fetch;
  const body = new URLSearchParams({
    code: input.code,
    client_id: input.clientId,
    client_secret: input.clientSecret,
    redirect_uri: input.redirectUri,
    grant_type: "authorization_code",
  });
  const response = await fetcher(GOOGLE_TOKEN_ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: body.toString(),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`Google token endpoint returned ${response.status}`);
  }
  const payload: unknown = await response.json();
  if (!isRecord(payload) || typeof payload.id_token !== "string" || !payload.id_token.trim()) {
    throw new Error("Google token response missing id_token");
  }
  return { idToken: payload.id_token };
}

async function fetchGoogleKeys(certsUrl: string, fetcher: typeof fetch): Promise<Map<string, CryptoKey>> {
  const response = await fetcher(certsUrl, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) {
    throw new Error(`Google certs returned ${response.status}`);
  }
  const body: unknown = await response.json();
  if (!isRecord(body) || !Array.isArray(body.keys)) {
    throw new Error("Google certs carry no keys");
  }
  const keys = new Map<string, CryptoKey>();
  for (const jwk of body.keys) {
    if (
      !isRecord(jwk) ||
      jwk.kty !== "RSA" ||
      typeof jwk.kid !== "string" ||
      typeof jwk.n !== "string" ||
      typeof jwk.e !== "string"
    ) {
      continue;
    }
    const key = await crypto.subtle.importKey(
      "jwk",
      { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
      RS256,
      false,
      ["verify"],
    );
    keys.set(jwk.kid, key);
  }
  return keys;
}

async function googleKeyFor(
  certsUrl: string,
  kid: string,
  fetcher: typeof fetch,
  nowMs: number,
): Promise<CryptoKey | undefined> {
  const cached = jwksCache.get(certsUrl);
  const age = cached ? nowMs - cached.fetchedAt : Infinity;
  if (cached && age < KEYS_TTL_MS && (cached.keys.has(kid) || age < KEYS_REFRESH_MS)) {
    return cached.keys.get(kid);
  }
  const keys = await fetchGoogleKeys(certsUrl, fetcher);
  jwksCache.set(certsUrl, { fetchedAt: nowMs, keys });
  return keys.get(kid);
}

function validHttpsAvatar(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? trimmed : null;
  } catch {
    return null;
  }
}

export async function verifyGoogleIdToken(input: {
  idToken: string;
  clientId: string;
  expectedNonce: string;
  fetcher?: typeof fetch;
  nowMs?: number;
  certsUrl?: string;
}): Promise<GoogleVerifiedClaims> {
  const parts = input.idToken.split(".");
  if (parts.length !== 3) throw new Error("Malformed Google ID token");
  const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];
  const header = decodeJsonPart(encodedHeader);
  const payload = decodeJsonPart(encodedPayload);
  const signature = decodeBase64Url(encodedSignature);
  if (!isRecord(header) || header.alg !== "RS256" || typeof header.kid !== "string" || !isRecord(payload)) {
    throw new Error("Unsupported Google ID token header");
  }
  const issuer = typeof payload.iss === "string" ? payload.iss : "";
  if (!GOOGLE_ISSUERS.has(issuer)) {
    throw new Error("Invalid Google ID token issuer");
  }
  if (Array.isArray(payload.aud)) {
    if (!payload.aud.includes(input.clientId) || payload.azp !== input.clientId) {
      throw new Error("Invalid Google ID token audience");
    }
  } else if (payload.aud !== input.clientId || (payload.azp !== undefined && payload.azp !== input.clientId)) {
    throw new Error("Invalid Google ID token audience");
  }
  const nowSec = (input.nowMs ?? Date.now()) / 1000;
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp <= nowSec - JWT_SKEW_SECONDS) {
    throw new Error("Google ID token expired");
  }
  if (payload.nbf !== undefined && (typeof payload.nbf !== "number" || payload.nbf > nowSec + JWT_SKEW_SECONDS)) {
    throw new Error("Google ID token not yet valid");
  }
  if (typeof payload.nonce !== "string" || !constantTimeEqual(payload.nonce, input.expectedNonce)) {
    throw new Error("Google ID token nonce mismatch");
  }
  if (payload.email_verified !== true) {
    throw new Error("Google email is not verified");
  }
  if (typeof payload.sub !== "string" || !payload.sub.trim()) {
    throw new Error("Google ID token missing sub");
  }
  if (typeof payload.email !== "string" || !payload.email.trim()) {
    throw new Error("Google ID token missing email");
  }
  const key = await googleKeyFor(
    input.certsUrl ?? DEFAULT_GOOGLE_CERTS_URL,
    header.kid,
    input.fetcher ?? fetch,
    input.nowMs ?? Date.now(),
  );
  if (!key) {
    throw new Error("Unknown Google signing key");
  }
  const verified = await crypto.subtle.verify(
    RS256,
    key,
    signature,
    new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`),
  );
  if (!verified) {
    throw new Error("Invalid Google ID token signature");
  }
  return {
    sub: payload.sub.trim(),
    email: normalizeEmail(payload.email),
    displayName: typeof payload.name === "string" ? payload.name.trim().slice(0, 120) : "",
    avatarUrl: validHttpsAvatar(payload.picture),
  };
}
