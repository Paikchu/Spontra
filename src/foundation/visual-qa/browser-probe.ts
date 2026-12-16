import puppeteer, { type Browser, type BrowserWorker, type Frame, type Page } from "@cloudflare/puppeteer";
import { issueKey, type TrackedIssue } from "../publishing/artifact/document.ts";
import { INLINE_FRAME_CSS, INLINE_TOKENS_CSS } from "./inline-frame-styles.ts";
import { DEFAULT_VIEWPORTS, MAX_VISUAL_IMAGES, type ImageInput, type QaMeasured, type QaShot, type QaViewport, type VisualRubric } from "./types.ts";

/** A block is shot whole, in parts no taller than this: no screenshot edge falls inside a block shorter than it. */
const SLICE = 1500;
const LOAD_MS = 45_000;

export const qaErrorMessage = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/([?&](?:token|artifact-preview)=)[^&\s"')]+/g, "$1[redacted]");

const SCROLL_TO = `(offset) => {
  var frame = document.querySelector("iframe[data-artifact-frame]");
  var box = frame.parentElement;
  while (box && box !== document.body) { var cs = getComputedStyle(box); if (/(auto|scroll)/.test(cs.overflowY) && box.scrollHeight > box.clientHeight + 4) break; box = box.parentElement; }
  var scroller = box && box !== document.body ? box : null;
  var before = frame.getBoundingClientRect();
  if (scroller) { var edge = scroller.getBoundingClientRect().top; scroller.scrollTop += before.top + offset - edge; }
  else window.scrollBy(0, before.top + offset);
  var r = frame.getBoundingClientRect();
  var bottom = scroller ? Math.min(window.innerHeight, scroller.getBoundingClientRect().bottom) : window.innerHeight;
  return { left: r.left, top: r.top, bottom: bottom, scrollX: window.scrollX, scrollY: window.scrollY };
}`;

/** Runs inside the artifact frame: geometry, theme colors, charts & diagrams drawn, SVG text collisions, and interactive components. */
export function buildMeasureScript(rubric?: VisualRubric): string {
  const customRules = rubric?.measureBlockRules ?? "";
  return `(async () => {
  var problems = [];
  var article = document.querySelector("article[data-artifact]");
  if (!article) return { stageWidth: 0, blocks: [], problems: [{ block: "*", severity: "blocker", kind: "render", problem: "the artifact did not render" }] };
  var W = document.documentElement.clientWidth;
  var blockOf = function (el) { var s = el.closest("section[data-block]"); return s ? s.getAttribute("data-block") : "*"; };
  var push = function (el, severity, kind, problem) { problems.push({ block: blockOf(el), severity: severity, kind: kind, problem: problem }); };
  var all = Array.prototype.slice.call(article.querySelectorAll("*"));
  // Horizontal overflow: anything reaching past the stage, outside a scroll container the components allow.
  all.forEach(function (el) {
    var r = el.getBoundingClientRect();
    if (r.width && r.right > W + 1 && !el.closest('[data-slot="table-container"],[data-slot="scroll-area"],[data-slot="carousel-content"],[data-slot="tabs-list"]')) push(el, "blocker", "render", "<" + el.tagName.toLowerCase() + "> reaches " + Math.round(r.right) + "px in a " + W + "px stage");
  });
  // Clipped text: content larger than a box that hides its overflow.
  all.forEach(function (el) {
    var cs = getComputedStyle(el);
    if ((cs.overflowX === "hidden" || cs.overflowX === "clip") && el.scrollWidth > el.clientWidth + 2 && el.textContent.trim()) push(el, "blocker", "render", "text is cut off in <" + el.tagName.toLowerCase() + "> (" + el.scrollWidth + "px of content in " + el.clientWidth + "px)");
    if ((cs.overflowY === "hidden" || cs.overflowY === "clip") && el.scrollHeight > el.clientHeight + 2 && el.textContent.trim() && !el.closest('[data-state="closed"]')) push(el, "major", "render", "content is cut off at the bottom of <" + el.tagName.toLowerCase() + ">");
  });
  // Overlapping text: two text boxes, neither inside the other, drawn over each other.
  var texts = all.filter(function (el) { return /^(P|LI|H2|H3|H4|TD|TH|DT|DD|FIGCAPTION|BLOCKQUOTE|SPAN|STRONG|DATA)$/.test(el.tagName) && el.textContent.trim() && el.getClientRects().length; }).slice(0, 400);
  var rects = texts.map(function (el) { return Array.prototype.slice.call(el.getClientRects()); });
  var bounds = texts.map(function (el) { return el.getBoundingClientRect(); });
  var crosses = function (a, b) { return Math.min(a.right, b.right) - Math.max(a.left, b.left) > 4 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 4; };
  for (var i = 0; i < texts.length; i++) for (var j = i + 1; j < texts.length; j++) {
    if (texts[i].contains(texts[j]) || texts[j].contains(texts[i])) continue;
    if (!crosses(bounds[i], bounds[j])) continue;
    if (rects[i].some(function (a) { return rects[j].some(function (b) { return crosses(a, b); }); })) { push(texts[i], "blocker", "render", "\\"" + texts[i].textContent.trim().slice(0, 40) + "\\" overlaps \\"" + texts[j].textContent.trim().slice(0, 40) + "\\""); break; }
  }
  // Charts & custom diagrams: every figure has a drawn SVG.
  Array.prototype.slice.call(article.querySelectorAll("figure[data-chart],figure[data-diagram]")).forEach(function (f) {
    var svg = f.querySelector("svg");
    var r = svg && svg.getBoundingClientRect();
    var kindLabel = f.hasAttribute("data-diagram") ? "a diagram" : "a chart";
    if (!r || r.width < 40 || r.height < 40) push(f, "blocker", "render", kindLabel + " did not draw");
  });
  // Custom diagram SVG label collisions: overlapping <text> labels inside figure[data-diagram].
  Array.prototype.slice.call(article.querySelectorAll("figure[data-diagram] svg")).forEach(function (svg) {
    var labels = Array.prototype.slice.call(svg.querySelectorAll("text")).filter(function (t) {
      if (!t.textContent || !t.textContent.trim()) return false;
      var r = t.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    var lrects = labels.map(function (t) { return t.getBoundingClientRect(); });
    for (var a = 0; a < labels.length; a++) for (var b = a + 1; b < labels.length; b++) {
      if (crosses(lrects[a], lrects[b])) {
        push(svg, "blocker", "render", "diagram labels \\"" + labels[a].textContent.trim().slice(0, 30) + "\\" and \\"" + labels[b].textContent.trim().slice(0, 30) + "\\" overlap");
        break;
      }
    }
  });
  // Colours: every visible colour is a theme token (or a token at reduced opacity).
  var probe = document.createElement("span"); document.body.appendChild(probe);
  var tokens = {}; var rootStyle = getComputedStyle(document.documentElement);
  for (var k = 0; k < rootStyle.length; k++) { var v = rootStyle[k]; if (v.indexOf("--") !== 0) continue; probe.style.color = ""; probe.style.color = "var(" + v + ")"; var c = getComputedStyle(probe).color.match(/\\d+(\\.\\d+)?/g); if (c) tokens[c.slice(0, 3).join(",")] = v; }
  probe.remove();
  var rgb = function (s) { var m = s.match(/\\d+(\\.\\d+)?/g); return m && (m.length < 4 || Number(m[3]) > 0.02) ? m.slice(0, 3).join(",") : null; };
  var off = {};
  all.slice(0, 1500).forEach(function (el) {
    var cs = getComputedStyle(el);
    [["color", cs.color], ["background", cs.backgroundColor], ["border", parseFloat(cs.borderTopWidth) > 0 ? cs.borderTopColor : ""]].forEach(function (p) {
      var c = p[1] && rgb(p[1]); if (c && !tokens[c] && !el.closest("svg") && !off[c]) { off[c] = 1; push(el, "major", "render", p[0] + " rgb(" + c + ") is not a theme colour"); }
    });
  });
  // Interactive components: each is operated the way a reader would, and must change state without hiding other content.
  var visible = function (el) { var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden"; };
  Array.prototype.slice.call(article.querySelectorAll('[data-slot="tabs"]')).forEach(function (tabs) {
    Array.prototype.slice.call(tabs.querySelectorAll('[data-slot="tabs-trigger"]')).forEach(function (t) {
      t.click();
      var v = t.getAttribute("data-value"), panel = tabs.querySelector('[data-slot="tabs-content"][data-value="' + v + '"]');
      if (!panel || !visible(panel) || t.getAttribute("aria-selected") !== "true") push(t, "blocker", "interaction", "selecting the \\"" + t.textContent.trim().slice(0, 30) + "\\" tab does not show its panel");
    });
    var first = tabs.querySelector('[data-slot="tabs-trigger"]'); if (first) first.click();
  });
  Array.prototype.slice.call(article.querySelectorAll('[data-slot="accordion-trigger"],[data-slot="collapsible-trigger"]')).forEach(function (t) {
    var item = t.closest('[data-slot="accordion-item"],[data-slot="collapsible"]'); if (!item) return;
    var content = item.querySelector('[data-slot="accordion-content"],[data-slot="collapsible-content"]'); if (!content) return;
    var was = visible(content); t.click();
    if (visible(content) === was) push(t, "blocker", "interaction", "\\"" + t.textContent.trim().slice(0, 30) + "\\" does not open or close its content");
    t.click();
  });
  Array.prototype.slice.call(article.querySelectorAll('[data-slot="tooltip"],[data-slot="hover-card"]')).forEach(function (t) {
    t.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true })); t.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    var pop = document.querySelector("[data-artifact-popup]");
    var r = pop && pop.getBoundingClientRect();
    if (!pop || !visible(pop)) push(t, "blocker", "interaction", "the tooltip on \\"" + t.textContent.trim().slice(0, 30) + "\\" does not appear");
    else if (r.right > W + 1 || r.left < -1) push(t, "major", "interaction", "the tooltip on \\"" + t.textContent.trim().slice(0, 30) + "\\" runs outside the stage");
    t.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true })); t.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
  Array.prototype.slice.call(article.querySelectorAll("table")).forEach(function (tbl) {
    if (!tbl.closest('[data-slot="table-container"]')) {
      push(tbl, "blocker", "render", "<table> must be wrapped in <div data-slot=\\"table-container\\" data-pattern=\\"compare\\"> so wide tables scroll cleanly on mobile");
    }
  });
  if (W <= 480) {
    Array.prototype.slice.call(article.querySelectorAll("table")).forEach(function (tbl) {
      Array.prototype.slice.call(tbl.querySelectorAll("th, td")).forEach(function (cell) {
        var txt = (cell.textContent || "").replace(/\\s+/g, "");
        var cr = cell.getBoundingClientRect();
        if (txt.length >= 4 && cr.width > 0 && cr.width < 32) {
          push(cell, "blocker", "render", "table cell \\"" + txt.slice(0, 20) + "\\" squeezed to " + Math.round(cr.width) + "px on narrow viewport");
        }
      });
      Array.prototype.slice.call(tbl.querySelectorAll("td data")).forEach(function (dEl) {
        if (dEl.getClientRects().length > 1) {
          push(dEl, "blocker", "render", "numeric figure \\"" + (dEl.textContent || "").trim().slice(0, 24) + "\\" wrapped across lines inside <td>; wrap table in [data-slot=\\"table-container\\"] and keep figures nowrap");
        }
      });
    });
  }
  Array.prototype.slice.call(article.querySelectorAll('[data-slot="accordion"]')).forEach(function (acc) {
    var items = Array.prototype.slice.call(acc.querySelectorAll('[data-slot="accordion-item"]'));
    if (!items.length) {
      push(acc, "blocker", "interaction", "accordion has no [data-slot=\\"accordion-item\\"] elements (do not use class=\\"accordion-item\\")");
      return;
    }
    items.forEach(function (item) {
      var btn = item.querySelector('button[data-slot="accordion-trigger"]');
      var content = item.querySelector('[data-slot="accordion-content"]');
      if (!btn || !content) {
        push(item, "blocker", "interaction", "accordion-item must contain <button data-slot=\\"accordion-trigger\\"> and [data-slot=\\"accordion-content\\"]");
      }
    });
  });
  Array.prototype.slice.call(article.querySelectorAll('[data-slot="collapsible"]')).forEach(function (col) {
    var btn = col.querySelector('button[data-slot="collapsible-trigger"]');
    var content = col.querySelector('[data-slot="collapsible-content"]');
    if (!btn || !content) {
      push(col, "blocker", "interaction", "collapsible must contain <button data-slot=\\"collapsible-trigger\\"> and [data-slot=\\"collapsible-content\\"]");
    }
  });
  ${customRules}
  var blocks = Array.prototype.slice.call(article.querySelectorAll("section[data-block]")).map(function (s) { var r = s.getBoundingClientRect(); return { id: s.getAttribute("data-block"), x: r.left, y: r.top + window.scrollY, width: r.width, height: r.height }; });
  return { stageWidth: W, blocks: blocks, problems: problems.slice(0, 60) };
})()`;
}

export async function openBrowser(binding: BrowserWorker): Promise<Browser> {
  const free = (await puppeteer.sessions(binding).catch(() => [])).filter(s => !s.connectionId);
  for (const s of free) { try { return await puppeteer.connect(binding, s.sessionId); } catch { /* taken meanwhile */ } }
  return puppeteer.launch(binding, { keep_alive: 120_000 });
}

async function artifactFrame(page: Page, expectedHash?: string): Promise<{ frame: Frame; rect: { x: number; y: number; width: number; height: number } } | null> {
  const selector = expectedHash ? `iframe[data-artifact-frame][data-artifact-hash="${expectedHash}"]` : "iframe[data-artifact-frame]";
  await page.waitForSelector(selector, { timeout: LOAD_MS });
  await page.$eval(selector, el => el.scrollIntoView({ block: "start" }));
  await page.waitForSelector(`${selector}[data-rendered]`, { timeout: LOAD_MS });
  const rect = await page.$eval(`${selector}[data-rendered]`, el => { const r = el.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; });
  const frame = page.frames().find(f => f.url().includes("/artifact-frame"));
  return frame ? { frame, rect } : null;
}

export type ProbePass = {
  viewport: QaViewport;
  measured: QaMeasured;
  frameRect: { x: number; y: number; width: number; height: number };
  shots: Array<{ block: string; part: number; height: number; image: ImageInput }>;
};

async function renderPass(
  browser: Browser,
  url: string,
  viewport: QaViewport,
  errors: string[],
  options: { expectedHash?: string; rubric?: VisualRubric; focusBlocks?: readonly string[]; captureScreenshots?: boolean },
): Promise<ProbePass> {
  const page = await browser.newPage();
  page.on("pageerror", (e: unknown) => errors.push(`${viewport.name}: script error ${qaErrorMessage(e)}`.slice(0, 200)));
  try {
    await page.setViewport({ width: viewport.width, height: viewport.height, deviceScaleFactor: 1, isMobile: !!viewport.mobile, hasTouch: !!viewport.mobile });
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: viewport.dark ? "dark" : "light" }]);
    await page.evaluateOnNewDocument(`try { localStorage.setItem("business-map-theme", ${JSON.stringify(viewport.dark ? "dark" : "light")}); } catch (e) {}`);
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: LOAD_MS });
    const found = await artifactFrame(page, options.expectedHash).catch(async (error: unknown) => {
      const seen = await page.evaluate(`(() => ({ lens: !!document.querySelector("section.lens"), frames: document.querySelectorAll("iframe[data-artifact-frame]").length, rendered: document.querySelectorAll("iframe[data-artifact-frame][data-rendered]").length, path: location.pathname, text: (document.body.innerText || "").replace(/\\s+/g, " ").slice(0, 160) }))()`).catch(() => null);
      console.log(JSON.stringify({ event: "artifact-qa-page", viewport: viewport.name, path: new URL(url).pathname, seen, errors: errors.slice(-3) }));
      throw new Error(`${qaErrorMessage(error).slice(0, 80)}; page: ${JSON.stringify(seen)}`);
    });
    if (!found) throw new Error("the artifact frame never drew");
    const measured = await found.frame.evaluate(buildMeasureScript(options.rubric)) as QaMeasured;
    const shots: ProbePass["shots"] = [];
    if (options.captureScreenshots !== false) {
      const focus = options.focusBlocks?.length ? new Set(options.focusBlocks) : null;
      const slice = Math.min(SLICE, viewport.height - 80);
      for (const b of measured.blocks) {
        if (focus && !focus.has(b.id)) continue;
        for (let k = 0; k < viewport.parts; k++) {
          const top = b.y + k * slice;
          if (b.width < 8 || top >= b.y + b.height - 8) break;
          const at = await page.evaluate(`(${SCROLL_TO})(${Math.round(top)})`) as { left: number; top: number; bottom: number; scrollX: number; scrollY: number };
          await new Promise(resolve => setTimeout(resolve, 150));
          const y = Math.max(0, at.top + top);
          const height = Math.min(slice, b.y + b.height - top, at.bottom - y);
          if (height < 24) break;
          const data = await page.screenshot({ type: "jpeg", quality: 65, encoding: "base64", clip: { x: Math.max(0, at.left + at.scrollX + b.x), y: Math.max(0, at.scrollY + y), width: b.width, height }, captureBeyondViewport: true }) as string;
          shots.push({ block: b.id, part: k + 1, height, image: { mediaType: "image/jpeg", base64: data } });
        }
      }
    }
    return { viewport, measured, frameRect: found.rect, shots };
  } finally {
    await page.close().catch(() => undefined);
  }
}

export type ProbeResult = {
  passes: ProbePass[];
  issues: TrackedIssue[];
  covered: Record<string, string[]>;
  measured: Record<string, string[]>;
  metrics: Record<string, QaMeasured>;
  shots: QaShot[];
  errors: string[];
  unavailable: string | null;
};

function emptyProbeResult(unavailable: string | null, errors: string[] = []): ProbeResult {
  return { passes: [], issues: [], covered: {}, measured: {}, metrics: {}, shots: [], errors, unavailable };
}

export function summarizeProbePasses(passes: ProbePass[], blocks: readonly string[], errors: string[]): ProbeResult {
  const known = new Set(blocks);
  const issues: TrackedIssue[] = [];
  const seen = new Set<string>();
  for (const pass of passes) {
    for (const p of pass.measured.problems) {
      const block = known.has(p.block) ? p.block : blocks[0] ?? "*";
      const key = issueKey(block, `${p.kind} ${p.problem}`);
      if (seen.has(key)) continue;
      seen.add(key);
      issues.push({ block, kind: p.kind, severity: p.severity, problem: p.problem, viewport: pass.viewport.name, key });
    }
  }
  const shots: QaShot[] = passes
    .flatMap((p, order) => {
      const blockOrderById = new Map<string, number>();
      let nextBlockOrder = 0;
      return p.shots.map(s => {
        let blockOrder = blockOrderById.get(s.block);
        if (blockOrder === undefined) {
          blockOrder = nextBlockOrder++;
          blockOrderById.set(s.block, blockOrder);
        }
        return { ...s, viewport: p.viewport.name, order, blockOrder };
      });
    })
    .sort((a, b) => a.part - b.part || a.blockOrder - b.blockOrder || a.order - b.order)
    .slice(0, MAX_VISUAL_IMAGES)
    .map(({ block, part, height, viewport, image }) => ({ block, part, height, viewport, image }));
  const covered = Object.fromEntries(passes.map(p => [p.viewport.name, [...new Set(shots.filter(s => s.viewport === p.viewport.name).map(s => s.block))]]));
  const metrics = Object.fromEntries(passes.map(p => [p.viewport.name, p.measured]));
  const measured = Object.fromEntries(passes.map(p => [p.viewport.name, p.measured.blocks.filter(b => [b.x, b.y, b.width, b.height].every(Number.isFinite) && b.width > 0 && b.height > 0).map(b => b.id)]));

  return { passes, issues, covered, measured, metrics, shots, errors, unavailable: null };
}

export type InlinePreviewDoc = {
  html: string;
  css: string;
  lang?: string;
  dark?: boolean;
};

/** Self-contained preview document mirroring `/artifact-frame` semantic tokens and interactive slot scripts for standalone multi-sector QA. */
export function buildInlinePreviewDocument(doc: InlinePreviewDoc): string {
  const lang = (doc.lang ?? "en").replace(/[^a-zA-Z-]/g, "") || "en";
  const themeClass = doc.dark ? "dark" : "light";
  const bodyHtml = /^\s*<article\b/i.test(doc.html) ? doc.html : `<article data-artifact="standalone" lang="${lang}">${doc.html}</article>`;
  return `<!doctype html>
<html lang="${lang}" class="${themeClass}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
${INLINE_TOKENS_CSS}
${INLINE_FRAME_CSS}
html, body { background: var(--background); color: var(--foreground); overflow: auto !important; padding: 12px 16px 32px; }
${doc.css}
</style>
</head>
<body>
${bodyHtml}
<script>
(() => {
  var root = document.body;
  var within = (el, slot) => Array.prototype.slice.call(el.querySelectorAll('[data-slot="' + slot + '"]'));
  within(root, "tabs").forEach(group => {
    var triggers = within(group, "tabs-trigger").filter(t => t.closest('[data-slot="tabs"]') === group);
    var panels = within(group, "tabs-content").filter(p => p.closest('[data-slot="tabs"]') === group);
    var select = v => {
      triggers.forEach(t => { var on = t.dataset.value === v; t.setAttribute("aria-selected", String(on)); t.dataset.state = on ? "active" : "inactive"; });
      panels.forEach(p => { var on = p.dataset.value === v; p.hidden = !on; p.dataset.state = on ? "active" : "inactive"; });
    };
    triggers.forEach(t => t.addEventListener("click", () => select(t.dataset.value || "")));
    select(group.dataset.default || (triggers[0] && triggers[0].dataset.value) || "");
  });
  [["accordion-item","accordion-trigger","accordion-content"],["collapsible","collapsible-trigger","collapsible-content"]].forEach(([iS,tS,cS]) => {
    within(root, iS).forEach(item => {
      var t = within(item, tS)[0], c = within(item, cS)[0];
      if (!t || !c) return;
      var set = open => { t.setAttribute("aria-expanded", String(open)); c.hidden = !open; item.setAttribute("data-state", open ? "open" : "closed"); c.dataset.state = open ? "open" : "closed"; };
      t.addEventListener("click", () => set(t.getAttribute("aria-expanded") !== "true"));
      set(item.getAttribute("data-default") === "open");
    });
  });
  var popup = null;
  within(root, "tooltip").concat(within(root, "hover-card")).forEach(el => {
    var show = () => {
      var text = el.dataset.content || "";
      if (!text) return;
      popup = popup || Object.assign(document.createElement("div"), { role: "tooltip" });
      popup.setAttribute("data-artifact-popup", "");
      popup.textContent = text;
      document.body.appendChild(popup);
      var r = el.getBoundingClientRect();
      popup.style.position = "fixed";
      popup.style.left = Math.max(12, Math.min(r.left, innerWidth - 220)) + "px";
      popup.style.top = (r.bottom + 6) + "px";
    };
    var hide = () => { if (popup) popup.remove(); };
    el.addEventListener("mouseenter", show); el.addEventListener("focusin", show);
    el.addEventListener("mouseleave", hide); el.addEventListener("focusout", hide);
  });
  within(root, "progress").forEach(el => {
    var val = Number(el.dataset.value || 0), max = Number(el.dataset.max || 100) || 100;
    var pct = Math.max(0, Math.min(100, (val / max) * 100));
    var bar = el.querySelector("[data-artifact-progress]") || Object.assign(document.createElement("div"), {});
    bar.setAttribute("data-artifact-progress", "");
    bar.style.width = pct + "%";
    if (!bar.parentElement) el.appendChild(bar);
  });
})();
</script>
</body>
</html>`;
}
/** L1 deterministic headless browser measurement + block screenshot capture (0 LLM tokens). */
export async function probeRenderedArtifact(
  binding: BrowserWorker | undefined,
  url: string,
  blocks: readonly string[],
  options: { viewports?: readonly QaViewport[]; expectedHash?: string; strict?: boolean; rubric?: VisualRubric; focusBlocks?: readonly string[]; captureScreenshots?: boolean } = {},
): Promise<ProbeResult> {
  if (!binding) return emptyProbeResult("no browser binding");
  const errors: string[] = [];
  let browser: Browser;
  try { browser = await openBrowser(binding); } catch (error) { return emptyProbeResult(`browser: ${qaErrorMessage(error)}`); }
  const viewports = options.viewports?.length ? [...options.viewports] : DEFAULT_VIEWPORTS;
  const passes: ProbePass[] = [];
  try {
    for (const viewport of viewports) {
      const attempts = options.strict ? 1 : 2;
      for (let attempt = 0; attempt < attempts; attempt++) {
        const attemptErrors: string[] = [];
        try {
          passes.push(await renderPass(browser, url, viewport, attemptErrors, options));
          errors.push(...attemptErrors);
          break;
        } catch (error) {
          if (options.strict) {
            errors.push(...attemptErrors, `${viewport.name}, attempt ${attempt + 1}: ${qaErrorMessage(error)}`.slice(0, 300));
          }
          if (attempt + 1 < attempts) { await new Promise(resolve => setTimeout(resolve, 2500)); continue; }
          if (!options.strict) {
            errors.push(...attemptErrors, `${viewport.name}: ${qaErrorMessage(error)}`.slice(0, 300));
          }
        }
      }
    }
  } finally {
    browser.disconnect();
  }
  if (!passes.length) return emptyProbeResult(errors.join("; ").slice(0, 1500) || "the page never drew", errors);
  return summarizeProbePasses(passes, blocks, errors);
}

/** Computes document-space Puppeteer screenshot clip rectangles for one rendered block across vertical slices. */
export function computeInlineBlockClips(
  block: { id: string; x: number; y: number; width: number; height: number },
  viewport: Pick<QaViewport, "width" | "height" | "parts">,
  slice = Math.min(SLICE, viewport.height - 80),
): Array<{ part: number; top: number; clip: { x: number; y: number; width: number; height: number } }> {
  const clips: Array<{ part: number; top: number; clip: { x: number; y: number; width: number; height: number } }> = [];
  for (let k = 0; k < viewport.parts; k++) {
    const top = block.y + k * slice;
    if (block.width < 8 || top >= block.y + block.height - 8) break;
    const height = Math.min(slice, block.y + block.height - top);
    if (height < 24) break;
    clips.push({
      part: k + 1,
      top,
      clip: {
        x: Math.max(0, Math.round(block.x)),
        y: Math.max(0, Math.round(top)),
        width: Math.max(1, Math.round(block.width)),
        height: Math.max(1, Math.round(height)),
      },
    });
  }
  return clips;
}

/** Standalone L1 browser probe for any sector producing compiled `{ html, css }` without an R2 preview route. */
export async function probeInlineArtifact(
  binding: BrowserWorker | undefined,
  doc: InlinePreviewDoc,
  blocks: readonly string[],
  options: { viewports?: readonly QaViewport[]; strict?: boolean; rubric?: VisualRubric; focusBlocks?: readonly string[] } = {},
): Promise<ProbeResult> {
  if (!binding) return emptyProbeResult("no browser binding");
  const errors: string[] = [];
  let browser: Browser;
  try { browser = await openBrowser(binding); } catch (error) { return emptyProbeResult(`browser: ${qaErrorMessage(error)}`); }
  const viewports = options.viewports?.length ? [...options.viewports] : DEFAULT_VIEWPORTS;
  const passes: ProbePass[] = [];
  try {
    for (const viewport of viewports) {
      const page = await browser.newPage();
      page.on("pageerror", (e: unknown) => errors.push(`${viewport.name}: script error ${qaErrorMessage(e)}`.slice(0, 200)));
      try {
        await page.setViewport({ width: viewport.width, height: viewport.height, deviceScaleFactor: 1, isMobile: !!viewport.mobile, hasTouch: !!viewport.mobile });
        await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: viewport.dark ? "dark" : "light" }]);
        await page.setContent(buildInlinePreviewDocument({ ...doc, dark: viewport.dark }), { waitUntil: "domcontentloaded", timeout: LOAD_MS });
        const measured = await page.evaluate(buildMeasureScript(options.rubric)) as QaMeasured;
        const shots: ProbePass["shots"] = [];
        const focus = options.focusBlocks?.length ? new Set(options.focusBlocks) : null;
        const slice = Math.min(SLICE, viewport.height - 80);
        for (const b of measured.blocks) {
          if (focus && !focus.has(b.id)) continue;
          for (const entry of computeInlineBlockClips(b, viewport, slice)) {
            await page.evaluate(`window.scrollTo(0, ${Math.round(entry.top)})`);
            await new Promise(resolve => setTimeout(resolve, 80));
            const data = await page.screenshot({ type: "jpeg", quality: 65, encoding: "base64", clip: entry.clip, captureBeyondViewport: true }) as string;
            shots.push({ block: b.id, part: entry.part, height: entry.clip.height, image: { mediaType: "image/jpeg", base64: data } });
          }
        }
        passes.push({ viewport, measured, frameRect: { x: 0, y: 0, width: viewport.width, height: viewport.height }, shots });
      } catch (error) {
        errors.push(`${viewport.name}: ${qaErrorMessage(error)}`.slice(0, 300));
      } finally {
        await page.close().catch(() => undefined);
      }
    }
  } finally {
    browser.disconnect();
  }
  if (!passes.length) return emptyProbeResult(errors.join("; ").slice(0, 1500) || "the inline artifact never drew", errors);
  return summarizeProbePasses(passes, blocks, errors);
}
