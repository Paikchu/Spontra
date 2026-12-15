import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { chromium } from "playwright-core";

// Run after npm run build:web. Serve the real Admin bundle, production CSP, and synthetic company reads.
const csp = (await readFile("dist/_headers", "utf8")).match(/Content-Security-Policy:\s*([^\r\n]+)/)?.[1];
assert.ok(csp);
const logo = await readFile("web/admin/logos/AVGO.png");
const types = { html: "text/html", js: "text/javascript", css: "text/css", png: "image/png", woff2: "font/woff2" };
const rows = [["AVGO", "Broadcom Inc."], ["TEST", "Remote Test"], ["NONE", "Unavailable Test"]].map(([ticker, name]) => ({
  ticker, name, classes: [], layers: { map: false, filings: false, tree: false, valuation: false },
}));
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (path.startsWith("/api/")) {
    const fixture = path.endsWith("/directory") ? { rows, page: 1, pages: 1, total: rows.length }
      : { companies: [], generation: {}, automaticCollection: true, scheduledAnalysis: false };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(fixture));
    return;
  }
  const relative = path.startsWith("/admin") ? "admin.html" : path.slice(1);
  try {
    const body = await readFile(join("dist", relative));
    res.writeHead(200, { "content-type": types[relative.split(".").at(-1)] ?? "application/octet-stream", "content-security-policy": csp }).end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ colorScheme: "dark" });
  const remote = [];
  await page.route("https://images.financialmodelingprep.com/**", async route => {
    remote.push(route.request().url().split("/").at(-1));
    return remote.at(-1) === "TEST.png"
      ? route.fulfill({ status: 200, contentType: "image/png", body: logo })
      : route.fulfill({ status: 404 });
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  await page.goto(origin + "/admin/directory");
  const avgo = page.getByRole("button", { name: /AVGO.*Broadcom/ }).locator("img");
  await avgo.waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll(".dir-name img")].some(image => image.src.startsWith("data:image/png") && image.naturalWidth === 96));
  assert.ok(await avgo.evaluate(img => img.complete && img.naturalWidth === 96));
  await page.waitForFunction(() => document.querySelector('img[src$="/TEST.png"]')?.naturalWidth === 96);
  await page.waitForFunction(() => (() => { const image = document.querySelector('img[src$="/NONE.png"]'); return image?.complete && image.style.display === "none" && image.parentElement.dataset.failed === "true"; })());
  assert.ok(remote.includes("TEST.png"));
  assert.ok(!remote.includes("AVGO.png"));
  await page.goto(origin + "/admin/company?ticker=AVGO");
  await page.waitForFunction(() => document.querySelector(".company-logo img")?.naturalWidth === 96);
  assert.ok(!remote.includes("AVGO.png"));
  console.log("PASS: bundled AVGO in Admin directory and company detail; CSP-compatible native remote image and fallback.");
} finally {
  await browser?.close();
  server.close();
}
