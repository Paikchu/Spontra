import "./frame.css";
import { ARTIFACT_ATTRIBUTES, ARTIFACT_ELEMENTS, type ArtifactFrameMessage } from "@/src/foundation/publishing/artifact-contract";

/**
 * The artifact frame. The page loads it with sandbox="allow-scripts" and no
 * allow-same-origin, so it runs at an opaque origin with no network, storage or access to the page. It receives one
 * report, checks its markup against the specification once more, and gives the shadcn components their behaviour:
 * tabs, accordions, collapsibles, tooltips, carousels, sortable tables and progress bars. Nothing in a report runs code.
 */
const post = (message: ArtifactFrameMessage) => window.parent.postMessage(message, "*");
const ELEMENTS = new Set<string>([...ARTIFACT_ELEMENTS, "article", "section"]);
// The harness draws charts as SVG with their own <style>; custom diagrams allow safe SVG without <style>.
const SVG = new Set(["svg", "g", "path", "rect", "line", "polyline", "polygon", "circle", "ellipse", "text", "tspan", "title", "defs", "lineargradient", "radialgradient", "stop", "clippath", "marker", "desc", "style"]);
let renderSeq = 0;
let clickWired = false;
let resizeObserver: ResizeObserver | null = null;

/** Removes anything the specification does not allow; the server checked the same, so this only guards the sandbox. */
function sanitize(root: Element) {
  for (const el of [...root.querySelectorAll("*")]) {
    const tag = el.tagName.toLowerCase();
    const inChart = !!el.closest("figure[data-chart]");
    const inDiagram = !!el.closest("figure[data-diagram]");
    const svgAllowed = SVG.has(tag) && (inChart || (inDiagram && tag !== "style"));
    if (!ELEMENTS.has(tag) && !svgAllowed) { el.remove(); continue; }
    const allowed = new Set([...(ARTIFACT_ATTRIBUTES["*"] ?? []), ...(ARTIFACT_ATTRIBUTES[tag] ?? []), "data-block", "data-state", "data-sources", "data-artifact", "data-ticker", "data-subject", "data-version"]);
    for (const { name, value } of [...el.attributes]) {
      const lower = name.toLowerCase();
      const svgAttr = svgAllowed && !lower.startsWith("on") && !/^(href|xlink:href|style)$/.test(lower);
      if (!allowed.has(lower) && !svgAttr) el.removeAttribute(name);
      if (lower === "href" && !/^https:\/\//.test(value)) el.removeAttribute(name);
    }
  }
}

/** An embedded report keeps the host's title once; a standalone report keeps its own opening heading. */
function removeRepeatedTitle(root: Element, hostTitle?: string) {
  if (!hostTitle) return;
  const titleKey = (value: string) => value.normalize("NFKC").replace(/[\s\u200b-\u200d\ufeff]+/gu, "").replace(/[.!?。！？]+$/u, "").toLowerCase();
  const heading = root.querySelector("h2");
  if (!heading || !titleKey(hostTitle) || titleKey(heading.textContent ?? "") !== titleKey(hostTitle)) return;
  // Only a title before all report content qualifies. A matching heading later in the report is a section heading.
  const before = document.createRange();
  before.selectNodeContents(root);
  before.setEndBefore(heading);
  const opening = before.cloneContents();
  if (opening.textContent?.trim() || opening.querySelector("h2,h3,h4,figure,table,dl,ul,ol,blockquote,button")) return;
  let container = heading.parentElement;
  heading.remove();
  // A title may occupy its own section; an empty section would still add a gap and separator.
  while (container && container !== root && container.matches("div,section") && !container.children.length && !container.textContent?.trim()) {
    const parent = container.parentElement;
    container.remove();
    container = parent;
  }
}

const height = () => Math.ceil(document.documentElement.getBoundingClientRect().height);
const within = (root: Element, name: string) => [...root.querySelectorAll(`[data-slot="${name}"]`)];

function tabs(root: Element) {
  for (const group of within(root, "tabs")) {
    const triggers = within(group, "tabs-trigger").filter(t => t.closest('[data-slot="tabs"]') === group) as HTMLElement[];
    const panels = within(group, "tabs-content").filter(p => p.closest('[data-slot="tabs"]') === group) as HTMLElement[];
    const list = within(group, "tabs-list")[0];
    list?.setAttribute("role", "tablist");
    const select = (value: string, focus = false) => {
      triggers.forEach(t => { const on = t.dataset.value === value; t.setAttribute("aria-selected", String(on)); t.tabIndex = on ? 0 : -1; t.dataset.state = on ? "active" : "inactive"; if (on && focus) t.focus(); });
      panels.forEach(p => { const on = p.dataset.value === value; p.hidden = !on; p.dataset.state = on ? "active" : "inactive"; });
    };
    triggers.forEach((t, i) => {
      t.setAttribute("role", "tab");
      t.addEventListener("click", () => { select(t.dataset.value ?? ""); post({ type: "artifact:size", height: height() }); });
      t.addEventListener("keydown", e => {
        const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (step) { e.preventDefault(); select(triggers[(i + step + triggers.length) % triggers.length]!.dataset.value ?? "", true); post({ type: "artifact:size", height: height() }); }
      });
    });
    panels.forEach(p => p.setAttribute("role", "tabpanel"));
    select((group as HTMLElement).dataset.default ?? triggers[0]?.dataset.value ?? "");
  }
}

function disclosures(root: Element) {
  for (const [itemSlot, triggerSlot, contentSlot] of [["accordion-item", "accordion-trigger", "accordion-content"], ["collapsible", "collapsible-trigger", "collapsible-content"]] as const) {
    for (const item of within(root, itemSlot)) {
      const trigger = within(item, triggerSlot)[0] as HTMLElement | undefined, content = within(item, contentSlot)[0] as HTMLElement | undefined;
      if (!trigger || !content) continue;
      const accordion = item.closest('[data-slot="accordion"]') as HTMLElement | null;
      const set = (open: boolean) => { trigger.setAttribute("aria-expanded", String(open)); content.hidden = !open; item.setAttribute("data-state", open ? "open" : "closed"); content.dataset.state = open ? "open" : "closed"; };
      trigger.setAttribute("role", "button");
      if (trigger.tagName !== "BUTTON") trigger.tabIndex = 0;
      trigger.addEventListener("click", () => {
        const open = trigger.getAttribute("aria-expanded") !== "true";
        if (open && accordion?.dataset.type !== "multiple") within(accordion ?? item, triggerSlot).forEach(other => { if (other !== trigger && other.getAttribute("aria-expanded") === "true") (other as HTMLElement).click(); });
        set(open);
        post({ type: "artifact:size", height: height() });
      });
      trigger.addEventListener("keydown", e => { if ((e.key === "Enter" || e.key === " ") && trigger.tagName !== "BUTTON") { e.preventDefault(); trigger.click(); } });
      set(item.getAttribute("data-default") === "open" || (accordion?.dataset.default ?? "") === (item as HTMLElement).dataset.value);
    }
  }
}

let popup: HTMLElement | null = null;
function tooltips(root: Element) {
  const show = (el: HTMLElement) => {
    const text = el.dataset.content ?? within(el, "hover-card-content")[0]?.textContent ?? "";
    if (!text) return;
    popup ??= Object.assign(document.createElement("div"), { role: "tooltip" });
    popup.setAttribute("data-artifact-popup", "");
    popup.textContent = text;
    document.body.appendChild(popup);
    const r = el.getBoundingClientRect(), w = Math.min(popup.offsetWidth, innerWidth - 24);
    popup.style.left = `${Math.max(12, Math.min(r.left, innerWidth - w - 12))}px`;
    popup.style.top = `${r.bottom + 6 + popup.offsetHeight > innerHeight ? r.top - popup.offsetHeight - 6 : r.bottom + 6}px`;
  };
  const hide = () => popup?.remove();
  for (const el of [...within(root, "tooltip"), ...within(root, "hover-card")] as HTMLElement[]) {
    el.tabIndex = 0;
    el.addEventListener("mouseenter", () => show(el)); el.addEventListener("focusin", () => show(el));
    el.addEventListener("mouseleave", hide); el.addEventListener("focusout", hide);
  }
}

function carousels(root: Element) {
  for (const c of within(root, "carousel")) {
    const track = within(c, "carousel-content")[0] as HTMLElement | undefined;
    if (!track) continue;
    const step = (dir: number) => track.scrollBy({ left: dir * track.clientWidth, behavior: "smooth" });
    within(c, "carousel-previous").forEach(b => b.addEventListener("click", () => step(-1)));
    within(c, "carousel-next").forEach(b => b.addEventListener("click", () => step(1)));
  }
}

function tables(root: Element) {
  // Every table sits in a container that scrolls sideways on a narrow column.
  for (const table of [...root.querySelectorAll("table")]) {
    if (table.closest('[data-slot="table-container"]')) continue;
    const box = document.createElement("div");
    box.setAttribute("data-slot", "table-container");
    table.replaceWith(box);
    box.appendChild(table);
  }
  for (const th of [...root.querySelectorAll("th[data-sort]")] as HTMLTableCellElement[]) {
    th.tabIndex = 0;
    const sort = () => {
      const table = th.closest("table"), body = table?.tBodies[0];
      if (!body) return;
      const index = [...th.parentElement!.children].indexOf(th);
      const dir = th.getAttribute("aria-sort") === "ascending" ? -1 : 1;
      table!.querySelectorAll("th[data-sort]").forEach(h => h.removeAttribute("aria-sort"));
      th.setAttribute("aria-sort", dir === 1 ? "ascending" : "descending");
      const key = (row: HTMLTableRowElement) => { const cell = row.cells[index]; const v = cell?.dataset.sortValue ?? cell?.textContent ?? ""; const n = Number(v.replace(/[^0-9.-]/g, "")); return th.dataset.sort === "text" || Number.isNaN(n) || !/\d/.test(v) ? v.trim().toLowerCase() : n; };
      [...body.rows].sort((a, b) => { const x = key(a), y = key(b); return (x < y ? -1 : x > y ? 1 : 0) * dir; }).forEach(r => body.appendChild(r));
    };
    th.addEventListener("click", sort);
    th.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); sort(); } });
  }
}

function progress(root: Element) {
  for (const bar of within(root, "progress") as HTMLElement[]) {
    const value = Number(bar.dataset.value), max = Number(bar.dataset.max ?? 100) || 100;
    if (!Number.isFinite(value)) continue;
    const fill = within(bar, "progress-indicator")[0] as HTMLElement | undefined ?? bar.appendChild(document.createElement("div"));
    fill.setAttribute("data-artifact-progress", "");
    fill.style.width = `${Math.max(0, Math.min(100, value / max * 100))}%`;
    bar.setAttribute("role", "progressbar"); bar.setAttribute("aria-valuenow", String(value)); bar.setAttribute("aria-valuemax", String(max));
  }
}

function render(m: Extract<ArtifactFrameMessage, { type: "artifact:render" }>) {
  const seq = ++renderSeq;
  document.documentElement.lang = m.lang.replace(/[^a-zA-Z-]/g, "") || "en";
  document.documentElement.classList.toggle("dark", m.dark);
  document.documentElement.classList.toggle("light", !m.dark);
  let style = document.getElementById("artifact-css") as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement("style");
    style.id = "artifact-css";
    document.head.appendChild(style);
  }
  style.textContent = m.css;
  const holder = document.createElement("div");
  holder.innerHTML = m.html;
  sanitize(holder);
  removeRepeatedTitle(holder, m.hostTitle);
  document.body.replaceChildren(...holder.childNodes);
  const root = document.body;
  if (m.filing) {
    const toolbar = document.createElement("div");
    toolbar.className = "filing-tools";
    const byline = document.createElement("span");
    byline.textContent = m.filing.byline;
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "×";
    close.setAttribute("aria-label", m.filing.close);
    close.addEventListener("click", () => post({ type: "artifact:close" }));
    toolbar.appendChild(byline);
    toolbar.appendChild(close);
    if (m.filing.notice) {
      const notice = document.createElement("p");
      notice.setAttribute("role", "status");
      notice.textContent = m.filing.notice;
      toolbar.appendChild(notice);
    }
    root.insertBefore(toolbar, root.firstChild);
  }
  tabs(root); disclosures(root); tooltips(root); carousels(root); tables(root); progress(root);
  if (!clickWired) {
    clickWired = true;
    root.addEventListener("click", e => {
      const link = (e.target as Element).closest("a[href]");
      if (!link) return;
      e.preventDefault();
      post({ type: "artifact:link", href: (link as HTMLAnchorElement).href });
    });
  }
  if (!resizeObserver) {
    resizeObserver = new ResizeObserver(() => post({ type: "artifact:size", height: height() }));
    resizeObserver.observe(document.documentElement);
  }
  // Emit initial rendered height immediately after layout so the stage does not block on webfont completion;
  // follow up with a size adjustment once fonts finish loading.
  let reported = false;
  const reportInitial = () => {
    if (reported || seq !== renderSeq) return;
    reported = true;
    post({ type: "artifact:rendered", height: height() });
  };
  requestAnimationFrame(reportInitial);
  setTimeout(reportInitial, 60);
  void document.fonts.ready.then(() => {
    if (seq !== renderSeq) return;
    if (!reported) reportInitial();
    else post({ type: "artifact:size", height: height() });
  });
}

const initialTheme = new URLSearchParams(location.search).get("theme");
if (initialTheme === "light" || initialTheme === "dark") {
  document.documentElement.classList.toggle("dark", initialTheme === "dark");
  document.documentElement.classList.toggle("light", initialTheme === "light");
}

window.addEventListener("message", (event: MessageEvent<ArtifactFrameMessage>) => {
  if (event.source !== window.parent || !event.data || typeof event.data !== "object") return;
  const m = event.data;
  if (m.type === "artifact:ping") post({ type: "artifact:ready" });
  if (m.type === "artifact:render") render(m);
  if (m.type === "artifact:theme") { document.documentElement.classList.toggle("dark", m.dark); document.documentElement.classList.toggle("light", !m.dark); }
});
post({ type: "artifact:ready" });
