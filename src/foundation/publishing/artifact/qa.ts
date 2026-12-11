import puppeteer, { type Browser, type BrowserWorker, type Frame, type Page } from "@cloudflare/puppeteer";
import { judgeConfigured, JudgeUnavailable, judge, type JudgeEnv, type ImageInput } from "./openai.ts";
import { issueKey, type TrackedIssue } from "./document.ts";

/**
 * The visual review: the draft is opened in the real company page through a signed
 * preview link, at several widths and both themes, inside the same `/artifact-frame` sandbox readers get. Programmatic
 * checks find what can be measured; the interactive components are exercised; screenshots go to the configured OpenAI model for
 * the design review. Every finding names a block, so the composer fixes only that block.
 */
/** `parts`: how many screenshots a tall block may take at this width, each `SLICE` pixels at most. */
export type Viewport = { name: string; width: number; height: number; dark: boolean; mobile?: boolean; parts: number };
export const VIEWPORTS: Viewport[] = [
  { name: "1440x900 light", width: 1440, height: 900, dark: false, parts: 3 },
  { name: "390x844 light", width: 390, height: 844, dark: false, mobile: true, parts: 3 },
  { name: "1280x800 dark", width: 1280, height: 800, dark: true, parts: 1 },
];
/** A block is shot whole, in parts no taller than this: no screenshot edge falls inside a block shorter than it. */
const SLICE = 1500;
/**
 * Runs in the page: brings a point `offset` pixels down the artifact frame to the top of what scrolls it, and returns
 * where the frame then stands in the window and where the visible part of the report ends.
 */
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
  return { left: r.left, top: r.top, bottom: bottom };
}`;
/** The most screenshots one design review reads; every width covers every block before a second part of any is taken. */
const MAX_IMAGES = 24;
export type QaResult = {
  issues: TrackedIssue[];
  scores: Record<string, number> | null;
  /** The review could not complete; ordinary composition may settle its layout, strict validation must fail. */
  unavailable: string | null;
  shots: number;
  /** The blocks the design review saw, by width. */
  covered?: Record<string, string[]>;
  /** Widths that could not be looked at while others could: the page's fault or the browser's, not a block's. */
  errors?: string[];
  /** Actual browser geometry, kept independently from screenshots selected for the visual provider. */
  measured?: Record<string, string[]>;
  metrics?: Record<string, Measured>;
  /** True only after a configured visual provider returned a complete review. */
  visualReviewed?: boolean;
  /** The complete parsed provider verdict, retained even when its identifiers fail the contract. */
  visualVerdict?: unknown;
  visualIdentifiersValid?: boolean;
  invalidVisualIdentifiers?: Array<{ issue: number; block: unknown; viewport: unknown; unknownBlock: boolean; unknownViewport: boolean }>;
  screenshots?: Array<{ viewport: string; block: string; part: number; mimeType: string; base64: string }>;
};
type Measured = { stageWidth: number; blocks: Array<{ id: string; x: number; y: number; width: number; height: number }>; problems: Array<{ block: string; severity: "blocker" | "major" | "minor"; kind: "render" | "interaction"; problem: string }> };
export type RenderingReviewOptions = {
  visual?: boolean;
  expectedHash?: string;
  /** The operator must inspect every block at every viewport, with no page or viewport errors. */
  strict?: boolean;
  /** A missing, disabled or unavailable visual provider cannot stand in for a completed visual review. */
  requireVisual?: boolean;
  /** When true, return sampled rendered screenshots in `QaResult.screenshots` for multimodal repair feedback. */
  captureScreenshots?: boolean;
};

const LOAD_MS = 45_000;
const qaErrorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))
  .replace(/([?&](?:token|artifact-preview)=)[^&\s"')]+/g, "$1[redacted]");

/** Runs inside the artifact frame: geometry, colours from the theme, charts drawn, and the interactive components exercised. */
const MEASURE = `(async () => {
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
  // An inline element that wraps is judged by its line boxes: its bounding box covers the lines between, where other text rightly sits.
  var rects = texts.map(function (el) { return Array.prototype.slice.call(el.getClientRects()); });
  var bounds = texts.map(function (el) { return el.getBoundingClientRect(); });
  var crosses = function (a, b) { return Math.min(a.right, b.right) - Math.max(a.left, b.left) > 4 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 4; };
  for (var i = 0; i < texts.length; i++) for (var j = i + 1; j < texts.length; j++) {
    if (texts[i].contains(texts[j]) || texts[j].contains(texts[i])) continue;
    if (!crosses(bounds[i], bounds[j])) continue;
    if (rects[i].some(function (a) { return rects[j].some(function (b) { return crosses(a, b); }); })) { push(texts[i], "blocker", "render", "\\"" + texts[i].textContent.trim().slice(0, 40) + "\\" overlaps \\"" + texts[j].textContent.trim().slice(0, 40) + "\\""); break; }
  }
  // Charts: every figure the harness filled has a drawn picture.
  Array.prototype.slice.call(article.querySelectorAll("figure[data-chart]")).forEach(function (f) { var svg = f.querySelector("svg"); var r = svg && svg.getBoundingClientRect(); if (!r || r.width < 40 || r.height < 40) push(f, "blocker", "render", "a chart did not draw"); });
  // Colours: every visible colour is a theme token (or a token at reduced opacity).
  var probe = document.createElement("span"); document.body.appendChild(probe);
  // The page's own custom properties are the theme: every one that resolves to a colour is allowed.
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
  Array.prototype.slice.call(article.querySelectorAll('[data-provenance-trigger]')).slice(0, 4).forEach(function (btn) {
    btn.click();
    var pop = document.querySelector('[data-provenance-popover]');
    var pr = pop && pop.getBoundingClientRect();
    if (!pop || !visible(pop)) {
      push(btn, "major", "interaction", "provenance badge \\"" + btn.textContent.trim().slice(0, 20) + "\\" does not open its popover");
    } else if (pr.right > W + 1 || pr.left < -1 || pr.top < -1) {
      push(btn, "major", "interaction", "provenance popover runs outside the stage bounds");
    }
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  Array.prototype.slice.call(article.querySelectorAll("section[data-block]")).forEach(function (sec) {
    var bid = sec.getAttribute("data-block");
    if (bid === "summary") {
      var directP = Array.prototype.filter.call(sec.children, function (c) { return c.tagName === "P"; }).length;
      if (directP >= 4 && !sec.querySelector('[data-pattern="metrics"],[data-pattern="focus-grid"]')) {
        push(sec, "major", "render", "summary stacks " + directP + " narrative paragraphs with no metrics strip or focus-grid; open with 1 concise verdict paragraph, <dl data-pattern=\\"metrics\\">, and <div data-pattern=\\"focus-grid\\">");
      }
    }
    if (bid === "overlooked") {
      var hasInteractive = !!sec.querySelector('[data-slot="accordion"],[data-slot="collapsible"],[data-slot="tabs"],table,figure[data-chart]');
      var directItems = Array.prototype.filter.call(sec.querySelectorAll("p, li"), function (el) { return !el.closest('[data-slot="accordion-content"],[data-slot="collapsible-content"]'); });
      if (!hasInteractive && directItems.length >= 5) {
        push(sec, "major", "render", "overlooked renders " + directItems.length + " uncollapsed prose items; group detailed footnotes into <div data-slot=\\"accordion\\" data-type=\\"multiple\\" data-pattern=\\"disclosure-list\\"> so non-core detail stays progressive");
      }
    }
  });
  var blocks = Array.prototype.slice.call(article.querySelectorAll("section[data-block]")).map(function (s) { var r = s.getBoundingClientRect(); return { id: s.getAttribute("data-block"), x: r.left, y: r.top + window.scrollY, width: r.width, height: r.height }; });
  return { stageWidth: W, blocks: blocks, problems: problems.slice(0, 60) };
})()`;

async function openBrowser(binding: BrowserWorker): Promise<Browser> {
  const free = (await puppeteer.sessions(binding).catch(() => [])).filter(s => !s.connectionId);
  for (const s of free) { try { return await puppeteer.connect(binding, s.sessionId); } catch { /* taken meanwhile */ } }
  return puppeteer.launch(binding, { keep_alive: 120_000 });
}

async function artifactFrame(page: Page, expectedHash?: string): Promise<{ frame: Frame; rect: { x: number; y: number; width: number; height: number } } | null> {
  // The frame is brought into view first: a browser paints an off-screen cross-origin frame late or not at all.
  const selector = expectedHash ? `iframe[data-artifact-frame][data-artifact-hash="${expectedHash}"]` : "iframe[data-artifact-frame]";
  await page.waitForSelector(selector, { timeout: LOAD_MS });
  await page.$eval(selector, el => el.scrollIntoView({ block: "start" }));
  await page.waitForSelector(`${selector}[data-rendered]`, { timeout: LOAD_MS });
  const rect = await page.$eval(`${selector}[data-rendered]`, el => { const r = el.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; });
  const frame = page.frames().find(f => f.url().includes("/artifact-frame"));
  return frame ? { frame, rect } : null;
}

type Pass = { viewport: Viewport; measured: Measured; frameRect: { x: number; y: number; width: number; height: number }; shots: Array<{ block: string; part: number; height: number; image: ImageInput }> };

async function renderPass(browser: Browser, url: string, viewport: Viewport, errors: string[], expectedHash?: string): Promise<Pass> {
  const page = await browser.newPage();
  page.on("pageerror", (e: unknown) => errors.push(`${viewport.name}: script error ${qaErrorMessage(e)}`.slice(0, 200)));
  try {
    await page.setViewport({ width: viewport.width, height: viewport.height, deviceScaleFactor: 1, isMobile: !!viewport.mobile, hasTouch: !!viewport.mobile });
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: viewport.dark ? "dark" : "light" }]);
    await page.evaluateOnNewDocument(`try { localStorage.setItem("business-map-theme", ${JSON.stringify(viewport.dark ? "dark" : "light")}); } catch (e) {}`);
    // The drawn frame is what the review waits for; other parts of the page may keep loading (pictures, scripts).
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: LOAD_MS });
    const found = await artifactFrame(page, expectedHash).catch(async (error: unknown) => {
      // What the page showed instead, so a frame that never drew says why.
      const seen = await page.evaluate(`(() => ({ lens: !!document.querySelector("section.lens"), frames: document.querySelectorAll("iframe[data-artifact-frame]").length, rendered: document.querySelectorAll("iframe[data-artifact-frame][data-rendered]").length, path: location.pathname, text: (document.body.innerText || "").replace(/\\s+/g, " ").slice(0, 160) }))()`).catch(() => null);
      console.log(JSON.stringify({ event: "artifact-qa-page", viewport: viewport.name, path: new URL(url).pathname, seen, errors: errors.slice(-3) }));
      throw new Error(`${qaErrorMessage(error).slice(0, 80)}; page: ${JSON.stringify(seen)}`);
    });
    if (!found) throw new Error("the artifact frame never drew");
    const measured = await found.frame.evaluate(MEASURE) as Measured;
    const shots: Pass["shots"] = [];
    // Every block is shot by itself (§4.7), so the review sees each one whole and names the one it is looking at.
    const slice = Math.min(SLICE, viewport.height - 80);
    for (const b of measured.blocks) for (let k = 0; k < viewport.parts; k++) {
      const top = b.y + k * slice;
      if (b.width < 8 || top >= b.y + b.height - 8) break;
      // The part is scrolled to the top of whatever scrolls the report (the stage's own column, or the window), and
      // shot where it then stands on screen: only what is on screen has been painted.
      const at = await page.evaluate(`(${SCROLL_TO})(${Math.round(top)})`) as { left: number; top: number; bottom: number };
      await new Promise(resolve => setTimeout(resolve, 150));
      const y = Math.max(0, at.top + top), height = Math.min(slice, b.y + b.height - top, at.bottom - y);
      if (height < 24) break;
      const data = await page.screenshot({ type: "jpeg", quality: 65, encoding: "base64", clip: { x: at.left + b.x, y, width: b.width, height } }) as string;
      shots.push({ block: b.id, part: k + 1, height, image: { mediaType: "image/jpeg", base64: data } });
    }
    return { viewport, measured, frameRect: found.rect, shots };
  } finally { await page.close().catch(() => undefined); }
}

const VISUAL_SYSTEM = `You are the design reviewer of an equity research platform. You see screenshots of one research report as readers see it, rendered at several widths: each screenshot is one section (block) of the report at one width, or one part of a tall section, and the map names the block and width of every screenshot. Judge the design only, never the investment view or the figures.
The house style: a research report, not a dashboard. Sections are separated by headings, body text, thin rules and space; data is shown with tables, charts, tabs and other components wherever they make the point clearer. Avoid piles of rounded, bordered boxes, decorative badges, gradients and large colour fills; the highlight colour and gain/loss colours are used sparingly.
Score each dimension from 0 to 10: layout (grid, alignment, white space, balance), hierarchy (top verdict, KPI metrics strip, focus-grid Highlights vs Risks, visual middle, and collapsed appendix read in clear priority order without a flat wall of bottom prose), density (neither cramped nor an uncollapsed wall of text), consistency (house style: components serve the content, few bordered boxes, restrained colour), readability (type size, line length, contrast).
List concrete problems, each tied to the block id of the screenshot where it appears, with a fix that can be made with the report's components and classes, such as "show these four figures as one two-column table" or "drop the border around these paragraphs". Do not report a problem you cannot point to.`;
export const ARTIFACT_VISUAL_SYSTEM = VISUAL_SYSTEM;
export const ARTIFACT_VISUAL_LIMITS = {
  maxImages: MAX_IMAGES,
  viewports: VIEWPORTS.map(v => v.name),
  passRule: "加权 ≥ 80 且各维度 ≥ 7",
} as const;
export const visualReviewSchema = (blocks: readonly string[]) => ({
  type: "object", additionalProperties: false, required: ["scores", "issues"],
  properties: {
    scores: { type: "object", additionalProperties: false, required: ["layout", "hierarchy", "density", "consistency", "readability"], properties: Object.fromEntries(["layout", "hierarchy", "density", "consistency", "readability"].map(k => [k, { type: "number" }])) },
    issues: { type: "array", items: { type: "object", additionalProperties: false, required: ["block", "severity", "viewport", "problem", "suggestion"], properties: {
      block: { type: "string", enum: [...blocks] }, severity: { type: "string", enum: ["major", "minor"] }, viewport: { type: "string", enum: VIEWPORTS.map(viewport => viewport.name) }, problem: { type: "string" }, suggestion: { type: "string" } } } },
  },
});
const WEIGHTS: Record<string, number> = { layout: 0.25, hierarchy: 0.25, density: 0.2, consistency: 0.15, readability: 0.15 };
/** Initial pass mark (§7.4): weighted 80, every dimension at least 7. */
export const visualPasses = (scores: Record<string, number> | null) => !!scores && Object.entries(WEIGHTS).reduce((sum, [k, w]) => sum + (scores[k] ?? 0) * 10 * w, 0) >= 80 && Object.keys(WEIGHTS).every(k => (scores[k] ?? 0) >= 7);

/**
 * One review of a draft. `url` opens it in the real stage; `blocks` are the ids the review may name. The design review
 * is skipped when its provider is not configured unless strict/requireVisual requests a completed visual review.
 */
export async function reviewRendering(env: JudgeEnv & { BROWSER?: BrowserWorker }, url: string, blocks: readonly string[], ledger: { ticker: string; runId?: string }, options: RenderingReviewOptions = {}): Promise<QaResult> {
  if (!env.BROWSER) return { issues: [], scores: null, unavailable: "no browser binding", shots: 0 };
  const errors: string[] = [];
  let browser: Browser;
  try { browser = await openBrowser(env.BROWSER); } catch (error) { return { issues: [], scores: null, unavailable: `browser: ${qaErrorMessage(error)}`, shots: 0 }; }
  const passes: Pass[] = [];
  try {
    for (const viewport of VIEWPORTS) {
      // The stage reloads its frame when the company's data moves under it; a width that lost its frame is tried once more.
      // Strict completion records the first failure instead of spending another attempt that cannot clear it.
      const attempts = options.strict ? 1 : 2;
      for (let attempt = 0; attempt < attempts; attempt++) {
        try { passes.push(await renderPass(browser, url, viewport, errors, options.expectedHash)); break; }
        catch (error) {
          if (options.strict) errors.push(`${viewport.name}, attempt ${attempt + 1}: ${qaErrorMessage(error)}`.slice(0, 300));
          if (attempt + 1 < attempts) { await new Promise(resolve => setTimeout(resolve, 2500)); continue; }
          if (!options.strict) errors.push(`${viewport.name}: ${qaErrorMessage(error)}`.slice(0, 300));
        }
      }
    }
  } finally { browser.disconnect(); }
  if (!passes.length) return { issues: [], scores: null, unavailable: errors.join("; ").slice(0, 1500) || "the page never drew", shots: 0 };
  const known = new Set(blocks);
  const issues: TrackedIssue[] = [];
  const seen = new Set<string>();
  for (const pass of passes) for (const p of pass.measured.problems) {
    const block = known.has(p.block) ? p.block : blocks[0] ?? "*";
    const key = issueKey(block, `${p.kind} ${p.problem}`);
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push({ block, kind: p.kind, severity: p.severity, problem: p.problem, viewport: pass.viewport.name, key });
  }
  // A width that never drew is on record but is held against no block: what was seen at the other widths is what is judged.
  let scores: Record<string, number> | null = null;
  // First parts before second parts, so every width shows every block before the limit is reached.
  const images = passes.flatMap((p, order) => p.shots.map(s => ({ ...s, viewport: p.viewport.name, order }))).sort((a, b) => a.part - b.part || a.order - b.order).slice(0, MAX_IMAGES);
  const covered = Object.fromEntries(passes.map(p => [p.viewport.name, [...new Set(images.filter(s => s.viewport === p.viewport.name).map(s => s.block))]]));
  const metrics = Object.fromEntries(passes.map(p => [p.viewport.name, p.measured]));
  const measured = Object.fromEntries(passes.map(p => [p.viewport.name, p.measured.blocks.filter(b => [b.x, b.y, b.width, b.height].every(Number.isFinite) && b.width > 0 && b.height > 0).map(b => b.id)]));
  const requireVisual = options.strict || options.requireVisual;
  if (options.strict) for (const viewport of VIEWPORTS) {
    if (!metrics[viewport.name] || !Number.isFinite(metrics[viewport.name]!.stageWidth) || metrics[viewport.name]!.stageWidth <= 0) errors.push(`${viewport.name}: no valid browser measurements`);
    for (const id of blocks) {
      if (!measured[viewport.name]?.includes(id)) errors.push(`${viewport.name}: block "${id}" has no valid browser geometry`);
      if (!covered[viewport.name]?.includes(id)) errors.push(`${viewport.name}: block "${id}" was not captured for the visual reviewer`);
    }
  }
  const coverage = { shots: images.length, covered, measured, metrics };
  if (options.strict && errors.length) return { issues, scores, unavailable: errors.join("; ").slice(0, 2000), ...coverage, visualReviewed: false, errors };
  let visualReviewed = false, visualUnavailable: string | null = null, visualVerdict: unknown;
  let visualIdentifiersValid: boolean | undefined;
  const invalidVisualIdentifiers: NonNullable<QaResult["invalidVisualIdentifiers"]> = [];
  if (requireVisual && (options.visual === false || !judgeConfigured(env, "artifact-visual") || !images.length)) visualUnavailable = options.visual === false ? "the required visual review is disabled" : !judgeConfigured(env, "artifact-visual") ? "the required visual provider is not configured" : "no screenshots reached the required visual review";
  if (options.visual !== false && judgeConfigured(env, "artifact-visual") && images.length) {
    const map = images.map((s, i) => ({ screenshot: i + 1, viewport: s.viewport, block: s.block, part: s.part, height: Math.round(s.height) }));
    const filingLayout = new URL(url).searchParams.has("report")
      ? "\nIn a filing report, investment and valuation implications belong beside the findings they explain. Flag standalone impact panels and company valuation panels as major layout issues."
      : "";
    try {
      const verdict = await judge<{ scores: Record<string, number>; issues: Array<{ block: string; severity: "major" | "minor"; viewport: string; problem: string; suggestion: string }> }>(env, {
        tool: "artifact-visual",
        stage: "artifact-visual", system: `${VISUAL_SYSTEM}${filingLayout}\nEvery issue.block must be exactly one of ${JSON.stringify([...blocks])}. Every issue.viewport must be exactly one of ${JSON.stringify(VIEWPORTS.map(viewport => viewport.name))}. Use only those exact identifiers; never use all, *, aliases or combined identifiers. If a problem affects multiple blocks or widths, report separate issues with one valid block and one valid viewport each.`, schema: visualReviewSchema(blocks), effort: "medium", images: images.map(s => s.image),
        ...(options.strict ? { maxRetries: 0 } : {}),
        text: JSON.stringify({ blockMap: map, measuredProblems: issues.slice(0, 20).map(i => ({ block: i.block, problem: i.problem })) }),
        ledger: { kind: "artifact-visual", ticker: ledger.ticker, ...(ledger.runId ? { runId: ledger.runId } : {}) },
      });
      visualVerdict = verdict;
      if (!verdict || typeof verdict !== "object") { visualIdentifiersValid = false; throw new JudgeUnavailable("the required visual review returned an invalid verdict"); }
      scores = verdict.scores ?? null;
      if (!Array.isArray(verdict.issues)) { visualIdentifiersValid = false; throw new JudgeUnavailable("the required visual review returned an invalid issues result"); }
      for (const [index, issue] of verdict.issues.entries()) {
        const value = issue && typeof issue === "object" ? issue as Record<string, unknown> : {};
        const unknownBlock = typeof value.block !== "string" || !known.has(value.block);
        const unknownViewport = typeof value.viewport !== "string" || !VIEWPORTS.some(viewport => viewport.name === value.viewport);
        if (unknownBlock || unknownViewport) invalidVisualIdentifiers.push({ issue: index, block: value.block ?? null, viewport: value.viewport ?? null, unknownBlock, unknownViewport });
      }
      visualIdentifiersValid = invalidVisualIdentifiers.length === 0;
      if (requireVisual && (!scores || Object.keys(WEIGHTS).some(key => !Number.isFinite(scores![key]) || scores![key]! < 0 || scores![key]! > 10))) throw new JudgeUnavailable("the required visual review returned incomplete or invalid design scores");
      if (options.strict && !visualIdentifiersValid) throw new JudgeUnavailable("the required visual review named an unknown block or viewport");
      for (const v of options.strict ? verdict.issues : verdict.issues.slice(0, 16)) {
        const block = known.has(v.block) ? v.block : null;
        if (!block) continue;
        issues.push({ block, kind: "visual", severity: v.severity, problem: v.problem, suggestion: v.suggestion, viewport: v.viewport, key: issueKey(block, `visual ${v.problem}`) });
      }
      visualReviewed = true;
    } catch (error) {
      if (!(error instanceof JudgeUnavailable)) throw error;
      if (requireVisual) visualUnavailable = `the required visual review was unavailable: ${qaErrorMessage(error)}`;
    }
  }
  const screenshots = options.captureScreenshots
    ? images.map((s) => ({
        viewport: s.viewport,
        block: s.block,
        part: s.part,
        mimeType: s.image.mediaType,
        base64: s.image.base64.replace(/^data:[^;]+;base64,/, ""),
      }))
    : undefined;
  return {
    issues,
    scores,
    unavailable: visualUnavailable,
    ...coverage,
    visualReviewed,
    ...(visualVerdict !== undefined ? { visualVerdict, visualIdentifiersValid, invalidVisualIdentifiers } : {}),
    ...(errors.length ? { errors } : {}),
    ...(screenshots ? { screenshots } : {}),
  };
}
