export type AuthSessionUser = {
  id: string;
  email: string;
  displayName: string;
  isAllowedUser: boolean;
  isAdmin: boolean;
  isPortfolioOwner: boolean;
};

export type AuthProviderId = "google";

export type AuthProviderDescriptor = {
  id: AuthProviderId;
  enabled: boolean;
};

export type AuthSession = {
  configured: boolean;
  googleConfigured: boolean;
  providers?: AuthProviderDescriptor[];
  authenticated: boolean;
  user: AuthSessionUser | null;
};

const AUTH_ERROR_MESSAGES: Record<string, string> = {
  account_not_allowed: "当前账号未授权",
  cancelled: "已取消登录",
  auth_unavailable: "登录服务暂不可用",
  invalid_state: "登录状态失效",
  account_conflict: "账号冲突",
  session_expired: "登录已过期",
};

export function authErrorMessage(code: string | null | undefined): string {
  if (!code) return "";
  return AUTH_ERROR_MESSAGES[code] ?? "登录失败";
}

export function readAuthErrorFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  const code = params.get("authError");
  return code?.trim() || null;
}

export function clearAuthErrorFromUrl(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (!url.searchParams.has("authError")) return;
  url.searchParams.delete("authError");
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

export function currentReturnTo(fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const url = new URL(window.location.href);
  url.searchParams.delete("authError");
  const candidate = url.pathname + url.search;
  if (!candidate.startsWith("/") || candidate.startsWith("//")) return fallback;
  return candidate;
}

export function googleLoginUrl(returnTo: string): string {
  const params = new URLSearchParams({
    client: "web",
    returnTo,
  });
  return `/api/auth/google/start?${params.toString()}`;
}

export function providerLoginUrl(provider: AuthProviderId, returnTo: string): string {
  switch (provider) {
    case "google":
      return googleLoginUrl(returnTo);
  }
}

export function enabledSessionProviders(session: AuthSession | null): AuthProviderId[] {
  if (!session) return [];
  if (Array.isArray(session.providers)) {
    return session.providers
      .filter((provider) => provider.enabled && provider.id === "google")
      .map((provider) => provider.id);
  }
  return session.googleConfigured ? ["google"] : [];
}

export async function fetchAuthSession(signal?: AbortSignal): Promise<AuthSession> {
  const response = await fetch("/api/auth/session", {
    method: "GET",
    cache: "no-store",
    credentials: "same-origin",
    headers: { accept: "application/json" },
    signal,
  });
  if (!response.ok) {
    throw new Error(`无法检查登录状态（HTTP ${response.status}）`);
  }
  return (await response.json()) as AuthSession;
}

export async function logoutSession(): Promise<void> {
  const response = await fetch("/api/auth/logout", {
    method: "POST",
    cache: "no-store",
    credentials: "same-origin",
    headers: { accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(`退出登录失败（HTTP ${response.status}）`);
  }
}
