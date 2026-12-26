import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

let bundled;
function workerScript() {
  // Bundle only the trusted adapter. Files and model calls cross the boundary as JSON.
  bundled ??= build({
    entryPoints: [fileURLToPath(new URL("./market-workspace-worker.ts", import.meta.url))],
    bundle: true, write: false, format: "esm", platform: "neutral", target: "es2022",
    conditions: ["workerd", "worker", "browser"], mainFields: ["module", "main"],
    external: ["node:*", "cloudflare:*", ...builtinModules],
  }).then(result => result.outputFiles[0].text);
  return bundled;
}

/** One disposable local workerd per trial. Never read wrangler config or attach application bindings. */
export async function openMarketWorkspace(files) {
  const runtime = new Miniflare(convertV4MiniflareOptions({
    script: await workerScript(), modules: true,
    compatibilityDate: "2026-12-08", compatibilityFlags: ["nodejs_compat"],
    host: "127.0.0.1", cf: false, telemetry: { enabled: false },
    workerLoaders: { LOADER: {} },
    durableObjects: { WORKSPACES: { className: "MarketWorkspace", useSQLite: true } },
    outboundService: () => new Response("Offline workspace", { status: 403 }),
  }));
  try {
    const namespace = await runtime.getDurableObjectNamespace("WORKSPACES");
    const stub = namespace.get(namespace.idFromName("market-workspace"));
    const send = async (route, payload) => {
      const res = await stub.fetch(`https://workspace.local/${route}`, {
        method: "POST", body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`workerd ${route} failed (${res.status}): ${(await res.text()).slice(0, 500)}`);
      return res;
    };
    const tools = await (await send("open", files.map(({ path, content }) => ({
      path, content: content instanceof Uint8Array ? Array.from(content) : content,
    })))).json();
    return {
      tools,
      call: async (name, args) => (await send("call", { name, args })).text(),
      readText: async path => (await send("text", { path })).json(),
      close: () => runtime.dispose(),
    };
  } catch (error) {
    await runtime.dispose();
    throw error;
  }
}
