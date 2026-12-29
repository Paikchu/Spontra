import { createHash } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { createRequire } from "node:module";
import { build } from "esbuild";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";

const here = dirname(fileURLToPath(import.meta.url));
const path = resolve(here, "../SpontraApp/Resources/ChatVisuals.deflate");
const cssFile = resolve(here, "theme.css");
const localRequire = createRequire(import.meta.url);

// Xcode can build the app without Node or a network connection. Regenerate the
// resource when the read-only catalog, theme, shared components or SDK change.
const bundled = await build({
  absWorkingDir: here,
  entryPoints: ["index.tsx"],
  bundle: true,
  write: false,
  format: "iife",
  jsx: "automatic",
  minify: true,
  legalComments: "inline",
  target: "safari17",
  define: { "process.env.NODE_ENV": '"production"' },
  // The web SDK and the workspace use Zod 3. Keep a single instance so that
  // schema detection works, without changing the Worker's Zod 4 installation.
  alias: { zod: dirname(localRequire.resolve("zod/package.json")) },
});
const script = bundled.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const css = (
  await postcss([tailwind({ base: here, optimize: true })]).process(readFileSync(cssFile, "utf8"), {
    from: cssFile,
  })
).css;
const hash = createHash("sha256").update(script).digest("base64");
const policy =
  "default-src 'none'; script-src 'sha256-" +
  hash +
  "'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-src 'none'; connect-src 'none'";
const html =
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
  policy +
  '"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' +
  css +
  '</style></head><body><div id="root"></div><script>' +
  script +
  "</script></body></html>";
if (process.argv.includes("--check")) {
  if (!existsSync(path) || inflateRawSync(readFileSync(path)).toString("utf8") !== html) {
    throw Error("The iOS component resource is stale. Run npm run build:chat-ui.");
  }
} else {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, deflateRawSync(html, { level: 9 }));
}
console.log("Offline A2UI renderer", readFileSync(path).length, "bytes");
