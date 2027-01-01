import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) throw Error("Spontra requires Node.js >= 22.13");

function run(command, ...args) {
  console.log(`[cloud] ${command} ${args.join(" ")}`);
  execFileSync(command, args, { stdio: "inherit", env: { ...process.env, CI: "true" } });
}

// Keep the stamp with the installation so npm ci removes it even on failure.
const stamp = "node_modules/.spontra-cloud";
const hash = createHash("sha256").update(JSON.stringify([
  process.version, process.platform, process.arch, execFileSync("npm", ["--version"], { encoding: "utf8" }).trim(),
]));
const { workspaces } = JSON.parse(readFileSync("package.json", "utf8"));
for (const path of ["package.json", "package-lock.json", ...workspaces.map(dir => dir + "/package.json")]) {
  hash.update(path).update(readFileSync(path));
}
const key = hash.digest("hex");
const tools = ["vite", "wrangler", "tsc"].map(name => "node_modules/.bin/" + name);
function reusable() {
  if (![stamp, "node_modules/.package-lock.json", ...tools].every(path => existsSync(path))) return false;
  if (readFileSync(stamp, "utf8") !== key) return false;
  try {
    execFileSync("npm", ["ls", "--depth=0", "--include=dev", "--workspaces", "--include-workspace-root"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

if (!process.argv.includes("--reinstall") && reusable()) {
  console.log("[cloud] Reusing dependencies");
} else {
  run("npm", "ci", "--include=dev", "--prefer-offline", "--no-audit", "--no-fund");
  writeFileSync(stamp, key);
}

// Wrangler serves dist. Refresh it even when only application sources changed.
run("npm", "run", "build");
run("npm", "run", "check:chat-ui");
run("node_modules/.bin/wrangler", "d1", "migrations", "apply", "DB", "--local", "--config", "wrangler.jsonc");
console.log("[cloud] Ready. Start the local Worker with npm run dev.");
