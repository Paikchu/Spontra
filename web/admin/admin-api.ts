export class AdminApiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

let latestD1Bookmark: string | null = null;

export function getD1Bookmark(): string | null {
  return latestD1Bookmark;
}

async function adminRequest(path: string, options: RequestInit) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (latestD1Bookmark) headers["x-d1-bookmark"] = latestD1Bookmark;
  if (options.headers) {
    const incoming = new Headers(options.headers);
    incoming.forEach((value, key) => { headers[key] = value; });
  }
  const response = await fetch(`/api/admin/${path}`, {
    ...options,
    cache: options.cache ?? "no-store",
    credentials: "same-origin",
    headers,
  });
  const nextBookmark = response.headers.get("x-d1-bookmark");
  if (nextBookmark) latestD1Bookmark = nextBookmark;
  return response;
}

export async function adminText(path: string, signal: AbortSignal) {
  const response = await adminRequest(path, { signal });
  if (response.ok && response.headers.get("content-type")?.startsWith("text/plain")) return response.text();
  return parseAdminResponse<never>(response);
}

export async function adminApi<T>(path: string, options: RequestInit = {}): Promise<T> {
  return parseAdminResponse<T>(await adminRequest(path, options));
}

async function parseAdminResponse<T>(response: Response): Promise<T> {
  const text = await response.text();
  let payload: (T & { error?: string }) | null = null;
  if (text.trim()) {
    try {
      payload = JSON.parse(text) as T & { error?: string };
    } catch {
      payload = null;
    }
  }
  if (!response.ok) {
    const fallback =
      response.status === 401 || response.status === 403
        ? "管理会话已过期或未授权，请刷新重新通过 Cloudflare Access 验证。"
        : response.status === 429
          ? "管理接口请求过于频繁（触发限流），请稍候几秒再试。"
          : response.status >= 500
            ? `管理服务暂时不可用（HTTP ${response.status}）`
            : `操作失败（HTTP ${response.status}）`;
    throw new AdminApiError(payload?.error ?? fallback, response.status);
  }
  if (payload === null) {
    throw new AdminApiError(
      "管理接口返回非预期格式（可能触发了登录跳转），请刷新页面重新认证。",
      response.status === 200 ? 401 : response.status,
    );
  }
  return payload;
}
