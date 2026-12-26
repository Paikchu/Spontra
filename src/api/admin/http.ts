export const json = (body: unknown, status = 200, extraHeaders?: Record<string, string>) =>
  Response.json(body, { status, headers: { "cache-control": "private, no-store", ...extraHeaders } });
