import { DurableObject } from "cloudflare:workers";
import type { DurableObjectStorageLike, WorkspaceRuntimeLoader } from "@cloudflare/computer";
import { createPiTools } from "@cloudflare/computer/tools/pi-ai";
import { createResearchWorkspace, UTILS_CODEMODE_BACKEND_ID } from "../../src/agents/research/tools/index.ts";
import { mountWorkspaceFiles, resetWorkspacePaths } from "../../src/ai/computer/fs-helpers.ts";

export class MarketWorkspace extends DurableObject<{ LOADER: WorkspaceRuntimeLoader }> {
  private readonly workspace = createResearchWorkspace({
    storage: this.ctx.storage as unknown as DurableObjectStorageLike,
    loader: this.env.LOADER,
    sessionId: this.ctx.id.toString(),
  });

  private readonly pi = createPiTools({
    workspace: this.workspace,
    read: { maxLines: 1000, maxBytes: 128 * 1024 },
    write: { maxBytes: 2 * 1024 * 1024 },
    edit: { maxBytes: 2 * 1024 * 1024 },
    exec: {
      backends: {
        [UTILS_CODEMODE_BACKEND_ID]: {
          description:
            "在隔离 V8 中执行 export default async function() {} 形式的 JS 模块。支持 node:fs/promises 与 codemode:utils，仅可使用工作区快照，无网络权限。",
        },
      },
    },
  });

  async fetch(request: Request) {
    const route = new URL(request.url).pathname;
    if (route === "/open") {
      const files = await request.json<{ path: string; content: string | number[] }[]>();
      await resetWorkspacePaths(this.workspace.fs, ["/workspace/in", "/workspace/out"]);
      await mountWorkspaceFiles(this.workspace.fs, files.map(({ path, content }) => ({
        path, content: Array.isArray(content) ? new Uint8Array(content) : content,
      })));
      return Response.json(this.pi.tools.map(({ name, description, parameters }) => ({
        type: "function", function: { name, description, parameters },
      })));
    }
    if (route === "/text") {
      const { path } = await request.json<{ path: string }>();
      return Response.json(await this.workspace.fs.readFile(path, "utf8").catch(() => null));
    }
    const { name, args } = await request.json<{ name: string; args: unknown }>();
    try {
      const result = await this.pi.execute({ id: crypto.randomUUID(), name, arguments: args });
      const text = result.content.map(part => part.type === "text" ? part.text : "[非文本内容]").join("\n");
      return new Response((result.isError ? "工具错误：" : "") + text);
    } catch (error) {
      return new Response("工具错误：" + (error instanceof Error ? error.message : String(error)));
    }
  }
}

const worker = { fetch: () => new Response(null, { status: 404 }) };
export default worker;
