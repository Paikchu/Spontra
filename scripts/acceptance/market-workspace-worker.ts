import { DurableObject } from "cloudflare:workers";
import type { DurableObjectStorageLike, WorkspaceRuntimeLoader } from "@cloudflare/computer";
import { createPiTools } from "@cloudflare/computer/tools/pi-ai";
import { createResearchWorkspace } from "../../src/agents/research/tools/index.ts";
import { buildResearchHostModules, emptyWorkspaceWebState } from "../../src/agents/research/tools/host.ts";
import { buildDefaultSkillConfig } from "../../src/agents/research/store/skills.ts";
import type { ResearchPlan, ResearchSourceRead } from "../../src/agents/research/contract.ts";
import { mountWorkspaceFiles, resetWorkspacePaths, writeWorkspaceFile } from "../../src/ai/computer/fs-helpers.ts";
import type { AnalysisEnv } from "../../src/operations.ts";

const planPath = "/workspace/plan.json";
const offline = async () => { throw new Error("本次测试只使用工作区快照，未连接外部网页或 SEC 服务。"); };

export class MarketWorkspace extends DurableObject<{ LOADER: WorkspaceRuntimeLoader }> {
  private readonly workspace = createResearchWorkspace({
    storage: this.ctx.storage as unknown as DurableObjectStorageLike,
    loader: this.env.LOADER,
    sessionId: this.ctx.id.toString(),
    dispatch: async () => {
      const storage = this.ctx.storage;
      const fs = this.workspace.fs;
      const [text, round] = await Promise.all([
        fs.readFile(planPath, "utf8").catch(() => null), storage.get<number>("round"),
      ]);
      const plan: ResearchPlan = text ? JSON.parse(text) : { summary: "", items: [] };
      const env = {} as AnalysisEnv;
      const { research } = buildResearchHostModules({
        env,
        skill: { ...buildDefaultSkillConfig(env, "expectations"), webSearchEnabled: false, maxSearches: 0 },
        ticker: "", runId: this.ctx.id.toString(), webState: emptyWorkspaceWebState(),
        getPlan: () => plan,
        getFollowupRound: () => round ?? 0,
        workspaceWrite: (path, content) => writeWorkspaceFile(fs, path, content),
        onUpdatePlan: async (_, summary) => storage.put("progress", summary),
        onReportProgress: async summary => storage.put("progress", summary),
        onRecordSource: async source => {
          const seen = await storage.get<ResearchSourceRead[]>("sources") ?? [];
          if (!seen.some(s => (s.url || s.title) === (source.url || source.title))) {
            await storage.put("sources", [...seen, source].slice(-100));
          }
        },
        onStartFollowup: async (next, reason, questions) => {
          const items = questions.map((goal, index) => ({
            id: `f${next}_${index + 1}`, goal, status: "pending", findings: [], openQuestions: [], sources: [], addedInRound: next,
          }));
          await writeWorkspaceFile(fs, planPath, JSON.stringify({ ...plan, items: [...plan.items, ...items] }, null, 2));
          await storage.put({ round: next, progress: reason });
        },
        onWebSearchUsed: offline,
      });
      return {
        research,
        web: { read: offline, search: offline },
        sec: { readFiling: offline, readOriginal: offline, readTranscript: offline, readPriorFiling: offline },
      };
    },
  });

  private readonly pi = createPiTools({
    workspace: this.workspace,
    read: { maxLines: 1000, maxBytes: 128 * 1024 },
    write: { maxBytes: 2 * 1024 * 1024 },
    edit: { maxBytes: 2 * 1024 * 1024 },
    exec: { backends: { codemode: {
      description: "在隔离 V8 中执行 export default async function() {} 形式的 JS 模块。支持 node:fs/promises、codemode:utils 和 codemode:research。仅可使用工作区快照，codemode:web 和 codemode:sec 在本次测试中不可用。",
    } } },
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
