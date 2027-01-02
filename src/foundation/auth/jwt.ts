import { normalizeEmail } from "./config.ts";

export const ACCESS_TOKEN_TTL_SECONDS = 3600;
export const JWT_SKEW_SECONDS = 60;
const ACCESS_ISSUER = "spontra-auth";
const ACCESS_AUDIENCE = "spontra-api";
const HS256 = { name: "HMAC", hash: "SHA-256" } as const;
const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export type AccessTokenClaims = {
  sub: string;
  email: string;
  sid: string;
};

export function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function decodeBase64Url(part: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(part) || part.length % 4 === 1) {
    throw new Error("Invalid base64url");
  }
  const padded = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function decodeJsonPart(part: string): unknown {
  return JSON.parse(decoder.decode(decodeBase64Url(part)));
}

export function randomToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return encodeBase64Url(bytes);
}

export function constantTimeEqual(a: string, b: string): boolean {
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left[i]! ^ right[i]!;
  }
  return diff === 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(secret), HS256, false, ["sign", "verify"]);
}

export async function signAccessToken(
  secret: string,
  claims: AccessTokenClaims,
  nowMs = Date.now(),
): Promise<{ token: string; expiresIn: number }> {
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + ACCESS_TOKEN_TTL_SECONDS;
  const header = encodeBase64Url(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = encodeBase64Url(
    encoder.encode(
      JSON.stringify({
        iss: ACCESS_ISSUER,
        aud: ACCESS_AUDIENCE,
        typ: "access",
        sub: claims.sub,
        email: normalizeEmail(claims.email),
        sid: claims.sid,
        iat,
        exp,
      }),
    ),
  );
  const signingInput = `${header}.${payload}`;
  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(signingInput));
  return {
    token: `${signingInput}.${encodeBase64Url(new Uint8Array(signature))}`,
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
  };
}

export async function verifyAccessToken(
  token: string,
  secret: string,
  nowMs = Date.now(),
): Promise<AccessTokenClaims | null> {
  if (!secret || !token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];
  let header: unknown;
  let payload: unknown;
  let signature: Uint8Array<ArrayBuffer>;
  try {
    header = decodeJsonPart(encodedHeader);
    payload = decodeJsonPart(encodedPayload);
    signature = decodeBase64Url(encodedSignature);
  } catch {
    return null;
  }
  if (!isRecord(header) || header.alg !== "HS256" || !isRecord(payload)) return null;
  const key = await importHmacKey(secret);
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    signature,
    encoder.encode(`${encodedHeader}.${encodedPayload}`),
  );
  if (!valid) return null;
  const nowSec = nowMs / 1000;
  if (payload.iss !== ACCESS_ISSUER || payload.aud !== ACCESS_AUDIENCE || payload.typ !== "access") return null;
  if (typeof payload.iat !== "number" || !Number.isFinite(payload.iat) || payload.iat > nowSec + JWT_SKEW_SECONDS) {
    return null;
  }
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp <= nowSec - JWT_SKEW_SECONDS) {
    return null;
  }
  if (payload.nbf !== undefined && (typeof payload.nbf !== "number" || payload.nbf > nowSec + JWT_SKEW_SECONDS)) {
    return null;
  }
  if (typeof payload.sub !== "string" || !payload.sub.trim()) return null;
  if (typeof payload.email !== "string" || !payload.email.trim()) return null;
  if (typeof payload.sid !== "string" || !payload.sid.trim()) return null;
  return {
    sub: payload.sub,
    email: normalizeEmail(payload.email),
    sid: payload.sid,
  };
}

export async function verifyPkceS256(verifier: string, challenge: string): Promise<boolean> {
  if (!PKCE_VERIFIER_RE.test(verifier) || !challenge || !/^[A-Za-z0-9_-]+$/.test(challenge)) {
    return false;
  }
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(verifier));
  const computed = encodeBase64Url(new Uint8Array(digest));
  return constantTimeEqual(computed, challenge);
}
