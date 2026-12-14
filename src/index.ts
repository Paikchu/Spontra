import { WorkerEntrypoint } from "cloudflare:workers";
import * as cloudflareWorkers from "cloudflare:workers";
import { installPiTracer, type PiTracer } from "./ai/pi/tracing.ts";
import type { AnalysisEnv } from "./operations.ts";
import worker from "./worker.ts";

/**
 * The request, queue and Cron handler lives in `./worker.ts` so it can be imported, and therefore tested, without
 * `cloudflare:workers`. The entrypoints and Durable Objects that need that module live here; this is the file
 * Wrangler points `main` at. Every model run is a `TaskRunner` (durable-runs/), one Durable Object per run.
 */
export { TaskRunner } from "./ai/durable-runs/runner.ts";
export { UserAgent } from "./agents/user/chat/durable-agent.ts";

installPiTracer((cloudflareWorkers as unknown as { tracing?: PiTracer }).tracing);

/**
 * The admin site reaches the admin routes over its Service Binding to this named entrypoint. As with MapReads, the
 * binding is the credential: each request carries a fresh admin session, so the admin site asks for no password.
 * The default entrypoint's `/admin/*` still requires a signed session.
 */
export class AdminGateway extends WorkerEntrypoint<AnalysisEnv> {
  async fetch(request: Request) {
    const path = new URL(request.url).pathname;
    if (!path.startsWith("/admin/") || path === "/admin/session") return Response.json({ error: "Not found" }, { status: 404 });
    if (!this.env.REPORT_ADMIN_PASSWORD) return Response.json({ error: "管理后台尚未配置。" }, { status: 503 });
    const { createAdminSession } = await import("./api/admin/auth.ts");
    const headers = new Headers(request.headers);
    headers.set("authorization", `Bearer ${await createAdminSession(this.env.REPORT_ADMIN_PASSWORD)}`);
    return worker.fetch(new Request(request, { headers }), this.env, this.ctx);
  }
}

export default worker;
