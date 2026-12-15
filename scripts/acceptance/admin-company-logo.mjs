import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { chromium } from "playwright-core";

// Run after npm run build:web. Serve the real Admin bundle, production CSP, and synthetic company reads.
const csp = (await readFile("dist/_headers", "utf8")).match(/Content-Security-Policy:\s*([^\r\n]+)/)?.[1];
assert.ok(csp);
const logo = await readFile("web/admin/spontra-icon.png");
const imageReads = [];
const types = { html: "text/html", js: "text/javascript", css: "text/css", png: "image/png", woff2: "font/woff2" };
const rows = [["AVGO", "Broadcom Inc."], ["TSLA", "Tesla Inc."], ["NEW", "New listing"], ["NONE", "Unavailable Test"]].map(([ticker, name]) => ({
  ticker, name, classes: [], layers: { map: false, filings: false, tree: false, valuation: false },
}));
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (path.startsWith("/api/admin/company-logo/")) {
    const ticker = path.split("/").at(-1);
    imageReads.push(ticker);
    if (ticker === "NONE") res.writeHead(404).end();
    else res.writeHead(200, { "content-type": "image/png" }).end(logo);
    return;
  }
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
  const foreignImages = [];
  await page.route("https://images.financialmodelingprep.com/**", async route => {
    foreignImages.push(route.request().url());
    await route.abort();
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  await page.goto(origin + "/admin/directory");
  for (const ticker of ["AVGO", "TSLA", "NEW"]) {
    await page.waitForFunction(value => {
      const logo = document.querySelector(`.dir-name .company-logo img[src$="/${value}"]`);
      return logo?.naturalWidth > 0 && !logo.parentElement.dataset.failed;
    }, ticker);
  }
  await page.waitForFunction(() => {
    const image = document.querySelector('img[src$="/NONE"]');
    return image?.complete && image.style.display === "none" && image.parentElement.dataset.failed === "true";
  });
  assert.ok(imageReads.includes("AVGO") && imageReads.includes("TSLA") && imageReads.includes("NEW"));
  await page.goto(origin + "/admin/company?ticker=AVGO");
  await page.waitForFunction(() => document.querySelector('.company-logo img[src$="/AVGO"]')?.naturalWidth > 0);
  assert.deepEqual(foreignImages, []);
  console.log("PASS: API-driven logos for AVGO, TSLA and a new listing, plus initials fallback; no direct upstream requests.");

} finally {
  await browser?.close();
  server.close();
}
