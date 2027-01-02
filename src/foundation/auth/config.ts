import { PROFILE_HOST, isSiteHostname } from "../../lib/site.ts";

export type AuthEnv = {
  DB?: D1Database;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REDIRECT_URI?: string;
  AUTH_SESSION_SECRET?: string;
  AUTH_ALLOWED_EMAILS?: string;
  ADMIN_ALLOWED_EMAILS?: string;
  AUTH_ALLOW_OPEN_SIGNUP?: string;
  PORTFOLIO_OWNER_EMAIL?: string;
  SPONTRA_PUBLIC_ORIGIN?: string;
  PUBLIC_READ_LIMIT?: { limit(options: { key: string }): Promise<{ success: boolean }> };
};

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function parseEmailList(raw?: string): Set<string> {
  const result = new Set<string>();
  if (!raw) return result;
  for (const part of raw.split(/[,;\s]+/)) {
    const normalized = normalizeEmail(part);
    if (normalized && normalized.includes("@")) result.add(normalized);
  }
  return result;
}

export function isOpenSignupEnabled(env: AuthEnv): boolean {
  return env.AUTH_ALLOW_OPEN_SIGNUP?.trim().toLowerCase() === "true";
}

export function isEmailAllowedForUser(env: AuthEnv, email: string): boolean {
  const normalized = normalizeEmail(email);
  if (!normalized || !normalized.includes("@")) return false;
  if (isOpenSignupEnabled(env)) return true;
  return parseEmailList(env.AUTH_ALLOWED_EMAILS).has(normalized);
}

export function isEmailAllowedForAdmin(env: AuthEnv, email: string): boolean {
  const normalized = normalizeEmail(email);
  if (!normalized || !normalized.includes("@")) return false;
  const explicitAdmins = parseEmailList(env.ADMIN_ALLOWED_EMAILS);
  if (explicitAdmins.size > 0) return explicitAdmins.has(normalized);
  if (!isOpenSignupEnabled(env)) return parseEmailList(env.AUTH_ALLOWED_EMAILS).has(normalized);
  return parseEmailList(env.PORTFOLIO_OWNER_EMAIL).has(normalized);
}

export function isEmailPortfolioOwner(env: AuthEnv, email: string): boolean {
  const owner = env.PORTFOLIO_OWNER_EMAIL?.trim().toLowerCase();
  return Boolean(owner) && normalizeEmail(email) === owner;
}

export function isAuthRuntimeConfigured(env: AuthEnv): boolean {
  return Boolean(env.AUTH_SESSION_SECRET?.trim());
}

export function isGoogleOAuthConfigured(env: AuthEnv): boolean {
  return Boolean(
    env.DB &&
      env.AUTH_SESSION_SECRET?.trim() &&
      env.GOOGLE_CLIENT_ID?.trim() &&
      env.GOOGLE_CLIENT_SECRET?.trim(),
  );
}

export type AuthProviderId = "google";
export type AuthProviderDescriptor = {
  id: AuthProviderId;
  enabled: boolean;
};

export function configuredAuthProviders(env: AuthEnv): AuthProviderDescriptor[] {
  return [{ id: "google", enabled: isGoogleOAuthConfigured(env) }];
}

export function resolveGoogleRedirectUri(requestUrl: URL, env: AuthEnv): string {
  const configured = env.GOOGLE_REDIRECT_URI?.trim();
  if (configured) return configured;
  if (isSiteHostname(requestUrl.hostname)) {
    return `https://${PROFILE_HOST}/api/auth/google/callback`;
  }
  return `${requestUrl.origin}/api/auth/google/callback`;
}

export function isAllowedReturnOrigin(origin: string, requestUrl: URL, env: AuthEnv): boolean {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.origin !== origin) return false;
  if (origin === requestUrl.origin) return true;
  const publicOrigin = env.SPONTRA_PUBLIC_ORIGIN?.trim();
  if (publicOrigin) {
    try {
      if (new URL(publicOrigin).origin === origin) return true;
    } catch {
      // Ignore malformed public origin setting.
    }
  }
  if (parsed.protocol === "https:" && !parsed.port && isSiteHostname(parsed.hostname)) {
    return true;
  }
  if (parsed.protocol === "http:" && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")) {
    return true;
  }
  return false;
}

export function sanitizeReturnTo(raw: string | null | undefined, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const value = raw.trim();
  if (!value || value.length > 512) return fallback;
  if (!value.startsWith("/") || value.startsWith("//")) return fallback;
  if (/[\\\r\n]/.test(value)) return fallback;
  return value;
}

export function isSecureRequest(url: URL): boolean {
  return url.protocol === "https:";
}
