import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

const [origin, ticker, output, legacyTicker] = process.argv.slice(2);
if (!origin || !ticker || !output || !legacyTicker) {
  throw new Error("Usage: node scripts/acceptance/business-guide.mjs ORIGIN TICKER EVIDENCE_DIRECTORY LEGACY_TICKER");
}
await mkdir(output, { recursive: true });
const route = symbol => new URL("/api/business/v1/companies/" + encodeURIComponent(symbol) + "/business-map", origin).href;
async function get(url) {
  const response = await fetch(url);
  assert.equal(response.status, 200, url);
  return response.json();
}
const directory = await get(route(ticker));
const directoryUrl = route(ticker);
const entries = directory.businesses;
assert.equal(directory.ticker, ticker);
assert.ok(entries.some(entry => entry.businessId === directory.defaultBusinessId));
if (directory.companyOutlook) {
  assert.ok(directory.companyOutlook.verdict);
  assert.ok(directory.companyOutlook.keyDrivers.length > 0);
  assert.ok(directory.companyOutlook.keyRisks.length > 0);
  assert.ok(directory.companyOutlook.watchItems.length > 0);
  if (directory.companyOutlook.whatChanged) {
    assert.ok(directory.companyOutlook.whatChanged.length > 0);
  }
  if (directory.companyOutlook.variantPerception !== undefined) {
    assert.ok(directory.companyOutlook.variantPerception.length > 0);
  }
}
assert.equal((await fetch(route(legacyTicker))).status, 404, "Company without a published business guide should return 404");
await writeFile(join(output, "directory.json"), JSON.stringify(directory, null, 2));
const browser = await chromium.launch({ channel: "chrome" });
const checks = [];
try {
  for (const entry of entries) {
    const doc = await get([directoryUrl, directory.publicationVersion, entry.documentId].join("/"));
    assert.equal(doc.documentId, entry.documentId);
    assert.equal(doc.ticker, ticker);
    assert.ok(doc.sources.length > 0);
    assert.equal(/十亿美元|十亿\s*USD/i.test(doc.html), false, `${entry.businessId} must use 亿美元/百万美元`);
    await writeFile(join(output, entry.businessId + ".json"), JSON.stringify(doc, null, 2));
    for (const [theme, fontSize] of [["light", 17], ["dark", 17], ["light", 25]]) {
      const page = await browser.newPage({ viewport: { width: 402, height: 874 }, colorScheme: theme });
      try {
        await page.setContent('<meta name="viewport" content="width=device-width, initial-scale=1"><style>html{color-scheme:' + theme + '}body{font:' + fontSize + 'px system-ui;margin:16px}'+doc.css+'</style>'+doc.html);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        for (const bookmark of entry.bookmarks) {
          const heading = page.locator('[id="' + bookmark.anchor + '"]');
          assert.equal(await heading.count(), 1);
          await heading.scrollIntoViewIfNeeded();
        }
        const steps = page.locator("details");
        for (const step of await steps.all()) {
          const previous = await step.evaluate(el => el.open);
          await step.locator("summary").click();
          assert.equal(await step.evaluate(el => el.open), !previous);
        }
        for (const label of await page.locator("label[for]").all()) {
          await label.click();
          assert.ok(await label.evaluate(el => el.control.checked));
        }
        const peerRows = await page.locator(".peer-row").count();
        const version = directory.publicationVersion;
        const filename = entry.businessId + "-" + theme + "-" + fontSize;
        await page.evaluate(() => scrollTo(0, 0));
        await page.screenshot({ path: join(output, filename + "-top.png") });
        await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
        const bottom = await page.evaluate(() => Math.abs(scrollY + innerHeight - document.documentElement.scrollHeight) <= 2 || document.documentElement.scrollHeight <= innerHeight);
        assert.ok(bottom, filename);
        await page.screenshot({ path: join(output, filename + "-end.png") });
        checks.push({ businessId: entry.businessId, documentId: doc.documentId, version, theme, fontSize, bookmarks: entry.bookmarks.length, sources: doc.sources.length, investmentRole: entry.investmentRole ?? null, momentumSignal: entry.momentumSignal ?? null, outlookSignal: entry.outlookSignal ?? null, yoyGrowthPct: entry.yoyGrowthPct ?? null, operatingMarginPct: entry.operatingMarginPct ?? null, peerRows, bottom, htmlSHA256: createHash("sha256").update(doc.html).digest("hex") });
      } finally { await page.close(); }
    }
  }
} finally { await browser.close(); }
await writeFile(join(output, "render-checks.json"), JSON.stringify(checks, null, 2));
console.log(JSON.stringify({ ticker, publicationVersion: directory.publicationVersion, checks: checks.length }));
