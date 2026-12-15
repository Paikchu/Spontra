import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { secArchiveRoot } from "../../src/foundation/sec-archive/sec-sources.ts";

// Run against npm run build:web. Only the packaged reader and local fixture are served.
const root = process.argv[2] ?? "dist";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    const { hostname, pathname } = new URL(route.request().url());
    if (hostname !== "reader.test") return route.abort();
    if (pathname === "/") return route.fulfill({
      contentType: "text/html",
      body: '<body style="margin:0"><iframe style="width:100%;height:840px;border:0" sandbox="allow-scripts" src="/artifact-frame.html"></iframe>',
    });
    return route.fulfill({ path: join(root, pathname), headers: { "Access-Control-Allow-Origin": "*" } });
  });
  await page.goto("https://reader.test/");
  const frame = page.frames()[1];
  const call = "n_transcript:Example_123";
  const source = { origin: "source", ref: call, label: "Call", url: "https://example.com/transcript" };
  const formula = {
    origin: "computed", ref: "calc", label: "Margin", value: 25, unit: "percent", verified: true,
    codeSnippet: "operatingIncomeDividedByReportedNetRevenue".repeat(8),
    inputs: [
      { ref: "f", period: "3 months to 2026-09-30", label: "Sales (us-gaap:Axis=" + "Member".repeat(60) + ")", shown: "$100", url: secArchiveRoot(1, "0000000001-26-000001") },
      { ...source, shown: "$25" },
    ],
  };
  const html = `<article data-artifact="filing-report"><section data-block="summary">
    <p><data data-ref="${call}">$25</data> / <data data-ref="calc">25%</data></p>
    <figure data-chart="plot"><svg class="lens-svg" viewBox="0 0 640 320" width="640" height="320">
    <text class="title" y="19">Margin</text><text class="tick" x="14" y="146" text-anchor="end">25%</text>
    <text class="val" x="320" y="140">25%</text></svg></figure></section></article>`;
  for (const [width, lang, dark] of [[390, "zh-CN", false], [1280, "en", true]]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(message => document.querySelector("iframe").contentWindow.postMessage(message, "*"),
      { type: "artifact:render", html, css: "", lang, dark, provenance: { [call]: source, calc: formula } });
    await frame.locator(`html[lang="${lang}"] article`).waitFor();
    const callTrigger = frame.locator(`button[data-ref="${call}"]`);
    await callTrigger.click();
    assert.match(await frame.locator(".sp-prov-kind").textContent(), /电话会记录|Call transcript/);
    assert.equal(await frame.locator(".sp-prov-link").getAttribute("href"), source.url);
    await page.keyboard.press("Escape");
    assert.equal(await callTrigger.getAttribute("aria-expanded"), "false");
    const trigger = frame.locator('button[data-ref="calc"]');
    assert.equal(await trigger.textContent(), "25%");
    assert.ok((await trigger.boundingBox()).height >= 24);
    await trigger.press("Enter");
    assert.match(await frame.locator(".sp-prov-kind").textContent(), /算式已复算|Arithmetic checked/);
    assert.deepEqual(await frame.locator(".sp-prov-inline-link").allTextContents(), ["SEC ↗", dark ? "Call ↗" : "电话会 ↗"]);
    assert.equal(await frame.locator(".sp-prov-meta-val").first().textContent(), "25%");
    assert.equal(await frame.locator(".sp-prov-input-row .sp-prov-meta-key").first().textContent(), "3 months to 2026-09-30");
    await frame.locator(".sp-prov-input-row summary").click();
    assert.ok(await frame.locator(".sp-prov-popover, .sp-prov-input-row, .sp-prov-code").evaluateAll(elements =>
      elements.every(el => el.scrollWidth <= el.clientWidth + 1)));
    await frame.locator(".sp-prov-close").click();
    assert.ok(await frame.locator("svg text").evaluateAll(elements => elements.length === 2 && elements.every(el =>
      parseFloat(getComputedStyle(el).fontSize) * el.getScreenCTM().a >= 11.9)));
    assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  assert.deepEqual(errors, []);
  console.log("Filing reader passed at 390 and 1280 px");
} finally {
  await browser.close();
}
