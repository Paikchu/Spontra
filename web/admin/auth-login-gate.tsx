/// <reference types="vite/client" />
import { useState, type ReactNode } from "react";
import { Button } from "@/web/shared/ui/button";
import {
  enabledSessionProviders,
  providerLoginUrl,
  type AuthProviderId,
  type AuthSession,
} from "./auth-client";
import spontraIcon from "./spontra-icon.png";

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.29A7.19 7.19 0 0 1 4.9 12c0-.79.14-1.57.37-2.29V6.62H1.29A11.98 11.98 0 0 0 0 12c0 1.93.46 3.77 1.29 5.38l3.98-3.09z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
  );
}

const PROVIDER_REGISTRY: Record<AuthProviderId, { label: string; renderIcon: () => ReactNode }> = {
  google: {
    label: "使用 Google 登录",
    renderIcon: () => <GoogleMark />,
  },
};

export function AuthLoginGate({
  title,
  returnTo,
  session,
  errorMessage,
  onSignOut,
  onRetry,
}: {
  title: string;
  returnTo: string;
  session: AuthSession | null;
  errorMessage?: string;
  onSignOut: () => Promise<void>;
  onRetry?: () => void;
}) {
  const [signingOut, setSigningOut] = useState(false);
  const [actionError, setActionError] = useState("");
  const isSignedIn = Boolean(session?.authenticated && session.user);
  const providers = enabledSessionProviders(session);
  const unconfigured = session !== null && (!session.configured || providers.length === 0);
  const displayError = actionError || errorMessage || "";

  async function handleSignOut() {
    setSigningOut(true);
    setActionError("");
    try {
      await onSignOut();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "退出失败");
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))] text-foreground">
      <section className="w-full max-w-md rounded-xl border border-border bg-card p-6 shadow-sm sm:p-8">
        <div className="mb-6 flex items-center gap-3">
          <img src={spontraIcon} width="32" height="32" alt="" className="size-8 shrink-0 rounded-lg" />
          <div className="min-w-0">
            <h1 className="text-balance text-lg font-semibold tracking-[-0.02em] text-foreground">{title}</h1>
            <p className="text-xs text-muted-foreground">Spontra</p>
          </div>
        </div>

        {displayError && (
          <p
            role="alert"
            className="mb-4 rounded-md border border-[var(--danger)]/30 bg-[var(--danger)]/10 px-3 py-2 text-xs leading-relaxed text-[var(--danger)]"
          >
            {displayError}
          </p>
        )}

        {unconfigured ? (
          <div className="space-y-3 rounded-md border border-border bg-muted/40 p-3.5 text-xs leading-relaxed text-muted-foreground">
            <p className="font-medium text-foreground">登录服务未配置</p>
            <p className="text-pretty font-mono text-[11px] text-muted-foreground">
              GOOGLE_CLIENT_ID · GOOGLE_CLIENT_SECRET · AUTH_SESSION_SECRET · AUTH_ALLOWED_EMAILS
            </p>
            {onRetry && (
              <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={onRetry}>
                重新检查
              </Button>
            )}
          </div>
        ) : isSignedIn && session?.user ? (
          <div className="space-y-4">
            <div className="rounded-md border border-border bg-muted/40 px-3.5 py-2.5 text-xs">
              <p className="text-muted-foreground">当前账号</p>
              <p className="mt-0.5 truncate font-medium text-foreground" title={session.user.email}>
                {session.user.email}
              </p>
            </div>
            <p className="text-xs text-muted-foreground">无访问权限</p>
            <Button
              type="button"
              variant="outline"
              className="h-auto min-h-11 w-full py-2.5"
              disabled={signingOut}
              onClick={() => void handleSignOut()}
            >
              {signingOut ? "正在退出…" : "切换账号"}
            </Button>
          </div>
        ) : session ? (
          <ul role="list" className="space-y-2.5">
            {providers.map((providerId) => {
              const provider = PROVIDER_REGISTRY[providerId];
              return (
                <li key={providerId}>
                  <Button
                    asChild
                    variant="outline"
                    className="h-auto min-h-11 w-full justify-center gap-2.5 py-2.5 text-sm font-medium"
                  >
                    <a href={providerLoginUrl(providerId, returnTo)}>
                      {provider.renderIcon()}
                      <span>{provider.label}</span>
                    </a>
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : (
          onRetry && (
            <Button type="button" variant="outline" className="h-auto min-h-11 w-full py-2.5" onClick={onRetry}>
              重新检查
            </Button>
          )
        )}
      </section>
    </main>
  );
}
