import { PUBLIC_SITE_ORIGIN } from "../../src/lib/site.ts";

const checks = [
  ["/health", body => body.status === "ok"],
  ["/ready", body => body.status === "ready" && body.checks.analysisStore],
  ["/api/business/v1/home", body => body.schemaVersion === "home-digest.v1" && Array.isArray(body.companies) && body.status !== "unavailable"],
];

await Promise.all(checks.map(async ([path, valid]) => {
  const response = await fetch(new URL(path, PUBLIC_SITE_ORIGIN), { redirect: "error", signal: AbortSignal.timeout(15000) });
  if (!response.ok || !valid(await response.json())) throw new Error(`Post-deploy check failed: ${path} (${response.status})`);
  console.log(`${path} OK`);
}));
