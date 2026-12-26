import { WorkerEntrypoint } from "cloudflare:workers";
import * as cloudflareWorkers from "cloudflare:workers";
import { installPiTracer, type PiTracer } from "./ai/pi/tracing.ts";
import type { AnalysisEnv } from "./operations.ts";
import worker from "./worker.ts";

/**
 * The request, queue and Cron handler lives in `./worker.ts` so it can be imported without
 * `cloudflare:workers`. The Durable Object entrypoints live here (`ResearchAgent` + `UserAgent`).
 */
export { ResearchAgent } from "./agents/research/agent.ts";
export { UserAgent } from "./agents/user/chat/durable-agent.ts";

installPiTracer((cloudflareWorkers as unknown as { tracing?: PiTracer }).tracing);

export class AdminGateway extends WorkerEntrypoint<AnalysisEnv> {
  async fetch(request: Request) {
    const path = new URL(request.url).pathname;
    if (!path.startsWith("/admin/")) return Response.json({ error: "Not found" }, { status: 404 });
    if (!this.env.REPORT_ADMIN_PASSWORD) return Response.json({ error: "管理后台尚未配置。" }, { status: 503 });
    const { createAdminSession } = await import("./api/admin/auth.ts");
    const headers = new Headers(request.headers);
    headers.set("authorization", `Bearer ${await createAdminSession(this.env.REPORT_ADMIN_PASSWORD)}`);
    return worker.fetch(new Request(request, { headers }), this.env, this.ctx);
  }
}

export default worker;
