import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { chromium } from "playwright-core";

// Run after npm run build:web. Serve the real Admin bundle, production CSP, and synthetic company reads.
const csp = (await readFile("dist/_headers", "utf8")).match(/Content-Security-Policy:\s*([^\r\n]+)/)?.[1];
assert.ok(csp);
const types = { html: "text/html", js: "text/javascript", css: "text/css", png: "image/png", woff2: "font/woff2" };
const layers = { map: true, filings: true, tree: true, valuation: true };
const rows = [["AVGO", "Broadcom Inc."], ["NVDA", "NVIDIA Corp."]].map(([ticker, name]) => ({ ticker, name, classes: [], layers }));
const statuses = { map: ["running","运行中"], filings: ["queued","排队中"], tree: ["failed","失败"], valuation: ["ready","已完成"] };
const companies = rows.map(row => ({ ...row, dataEnabled: true, scheduledAnalysis: false, task: null, collection: null,
  features: {
    filings: { on: true, run: row.ticker === "AVGO" ? "queued" : null, failure: null },
    tree: { on: row.ticker !== "AVGO", run: null, failure: row.ticker === "AVGO" ? { detail: "测试失败原因" } : null },
    valuation: { on: true, run: null, failure: null },
  },
  layerStatuses: Object.fromEntries(Object.entries(statuses).map(([layer, [code,label]]) =>
    [layer, row.ticker === "AVGO" ? { code, label } : { code:"ready",label:"已完成" }])),
}));
companies[1].layerStatuses.map = { code: "partial", label: "待核验", detail: "季度报告未通过金额核验，保留业绩公告数据。" };
companies[1].layerStatuses.tree = { code: "retrying", label: "等待重试", detail: "公司业务未通过发布校验。已失败 2 次。", retryAt: "2026-12-16T15:27:05Z" };
companies[1].features.tree.retries = [
  {task:"business-guide", at:"2026-12-16T15:25:57Z", attempts:3, reason:"公司业务上次运行时，申报原文尚未就绪。"},
  {task:"business-guide", at:"2026-12-16T15:27:05Z", attempts:2, reason:"公司业务上次未通过发布校验。"},
];
companies[1].layerStatuses.valuation = { code: "outdated", label: "待更新", detail: "保留上一季估值。" };
const writes = [];
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (path.startsWith("/api/")) {
    if (req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      writes.push({ path, body: JSON.parse(body) });
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
      return;
    }
    const fixture = path.endsWith("/directory") ? { rows, page: 1, pages: 1, total: rows.length }
      : { companies, generation: { filings: true, tree: true, valuation: true }, automaticCollection: true, scheduledAnalysis: false };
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
  const page = await browser.newPage({ colorScheme: "dark", viewport: { width: 1512, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const origin = `http://127.0.0.1:${server.address().port}`;
  await page.goto(origin + "/admin/directory");
  const row = page.locator(".dir-row").filter({ hasText: "AVGO" });
  const idle = page.locator(".dir-row").filter({ hasText: "NVDA" });
  await row.waitFor();
  assert.equal(await page.getByText("任务动态", { exact: true }).count(), 0);
  assert.equal((await row.boundingBox()).height, (await idle.boundingBox()).height);
  const running = row.locator('[data-layer="map"]').getByRole("img", { name: "AVGO 财务报表：运行中" });
  assert.ok(await running.isVisible());
  assert.equal(await running.locator("svg").evaluate(el => getComputedStyle(el).animationName), "dir-state-spin");
  assert.ok(await row.locator('[data-layer="filings"]').getByRole("img", { name: "AVGO 财报解读：排队中" }).isVisible());
  const failed = row.locator('[data-layer="tree"]').getByRole("img", { name: "AVGO 公司业务：失败" });
  await failed.focus();
  await page.getByRole("tooltip").filter({ hasText: "测试失败原因" }).waitFor();
  await page.keyboard.press("Escape");
  const toggler = row.getByRole("checkbox", { name: "AVGO 估值评估" });
  assert.equal(await toggler.getAttribute("aria-checked"), "true");
  await Promise.all([page.waitForResponse(r => r.request().method() === "POST" && r.url().includes("/features/valuation")), toggler.click()]);
  assert.deepEqual(writes, [{ path: "/api/admin/business-map/companies/AVGO/features/valuation", body: { on: false } }]);
  const filter = page.getByRole("button", { name: "失败 1" });
  await filter.click(); assert.equal(await page.locator(".dir-row").count(), 1);
  await filter.click(); assert.equal(await page.locator(".dir-row").count(), 2);
  await page.getByRole("button", { name: /AVGO.*Broadcom/ }).click();
  const panel = page.locator(".dir-panel");
  await panel.getByRole("button", { name: "重新开启并重试" }).waitFor();
  assert.equal(await panel.locator(".dir-job").count(), 3);
  await panel.getByRole("button", { name: "返回总览" }).click();
  const attention = page.getByRole("button", { name: "需关注 2" });
  await attention.click();
  assert.equal(await page.locator(".dir-row").count(), 1);
  await idle.locator('[data-layer="map"]').getByRole("img", { name: "NVDA 财务报表：待核验" }).focus();
  await page.getByRole("tooltip").filter({ hasText: "保留业绩公告数据" }).waitFor();
  await page.keyboard.press("Escape");
  await idle.locator('[data-layer="tree"]').getByRole("img", { name: "NVDA 公司业务：等待重试" }).focus();
  await page.getByRole("tooltip").filter({ hasText: /23:27.*北京时间/ }).waitFor();
  await page.keyboard.press("Escape");
  await idle.locator("button.dir-name").click();
  await panel.getByText("保留上一季估值。", { exact:true }).waitFor();
  assert.match(await panel.innerText(), /公司业务上次运行时.*23:25/);
  assert.match(await panel.innerText(), /公司业务上次.*已失败 2 次.*23:27/);
  assert.equal(await panel.getByRole("button", { name:/重试/ }).count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
  await panel.getByRole("button", { name: "返回总览" }).click();
  await attention.click();
  await page.setViewportSize({ width: 1512, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await running.locator("svg").evaluate(el => getComputedStyle(el).animationName), "none");
  await page.setViewportSize({ width: 390, height: 844 });
  const compact = row.locator(".dir-compact-states");
  assert.ok(await compact.getByRole("img", { name: "AVGO 财务报表：运行中" }).isVisible());
  assert.equal((await row.boundingBox()).height, (await idle.boundingBox()).height);
  for (const viewport of [390, 800, 1280, 1512]) {
    await page.setViewportSize({ width: viewport, height: 844 });
    assert.ok(await page.locator(".dir-list").evaluate(el => el.scrollWidth <= el.clientWidth), `List overflow at ${viewport}px`);
  }
  assert.equal(writes.length, 1);
  assert.deepEqual(errors, []);
  console.log("PASS: directory status cells, fixed row height, accessible hover/focus, filters, toggles, split detail, responsive and reduced motion.");
} finally {
  await browser?.close();
  server.close();
}
