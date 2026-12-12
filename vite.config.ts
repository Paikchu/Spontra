import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const local = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const BENCHMARK_ASSETS_STUB_ID = "\0virtual:report-benchmark-assets-stub";

/** Keep internal benchmark PNGs (~13 MB) and JSON (~307 KB) out of production dist/ while keeping local vite dev intact. */
function stubBenchmarkAssetsOnBuild(): Plugin {
  return {
    name: "stub-benchmark-assets-on-build",
    apply: "build",
    enforce: "pre",
    resolveId(source) {
      if (/(?:^|\/)report-benchmark-assets(?:\.ts)?$/.test(source)) {
        return BENCHMARK_ASSETS_STUB_ID;
      }
      return null;
    },
    load(id) {
      if (id === BENCHMARK_ASSETS_STUB_ID) {
        return [
          "export const BENCHMARK_SCREENSHOTS = {};",
          "export async function loadRawBenchmarkDataset() { return null; }",
        ].join("\n");
      }
      return null;
    },
  };
}

export default defineConfig({
  root: local("./web"),
  publicDir: local("./web/public"),
  plugins: [stubBenchmarkAssetsOnBuild(), react()],
  resolve: {
    alias: [{ find: "@", replacement: local("./") }],
  },
  build: {
    outDir: local("./dist"),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        admin: local("./web/admin.html"),
        preview: local("./web/preview.html"),
        "artifact-frame": local("./web/artifact-frame.html"),
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 4190,
    proxy: { "/api": "http://127.0.0.1:8787" },
  },
});
