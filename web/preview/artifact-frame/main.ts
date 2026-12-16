import "./frame.css";
import { ARTIFACT_ATTRIBUTES, ARTIFACT_ELEMENTS, provenanceSourceKind, type ArtifactFrameMessage, type DataProvenanceEntry } from "@/src/foundation/publishing/artifact-contract";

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
let chartObserver: ResizeObserver | null = null;
let closeProvenancePopover: (() => void) | null = null;

function sourceLabels(ref: string, url: string | null | undefined, zh: boolean) {
  let host = "";
  try {
    const target = new URL(url ?? "");
    if (target.protocol === "https:") host = target.hostname;
  } catch { /* No external source, e.g. another calculation. */ }
  const kind = provenanceSourceKind(ref, url);
  const transcript = kind === "transcript";
  const sec = kind === "sec";
  const label = transcript ? (zh ? "电话会记录" : "Call transcript")
    : sec ? (zh ? "SEC 原文" : "SEC filing") : (zh ? "数据来源" : "Source");
  return { host, label, short: transcript ? (zh ? "电话会" : "Call") : sec ? "SEC" : (zh ? "来源" : "Source") };
}

function provenanceBadges(root: Element, provenance: Record<string, DataProvenanceEntry> | undefined, lang: string) {
  closeProvenancePopover?.();
  if (!provenance) return;
  const zh = lang.toLowerCase().startsWith("zh");
  let activeTrigger: HTMLElement | null = null;
  let activePopover: HTMLElement | null = null;

  const dismiss = (restoreFocus = false) => {
    activePopover?.remove();
    activePopover = null;
    activeTrigger?.setAttribute("aria-expanded", "false");
    if (restoreFocus) activeTrigger?.focus({ preventScroll: true });
    activeTrigger = null;
    document.removeEventListener("keydown", onKeyDown);
    document.removeEventListener("click", onDocClick);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") dismiss(true);
  };
  const onDocClick = (e: MouseEvent) => {
    const target = e.target as Node | null;
    if (!target) return;
    if (activePopover?.contains(target) || activeTrigger?.contains(target)) return;
    dismiss();
  };
  closeProvenancePopover = dismiss;

  const addRow = (parent: Element, labelText: string, valueText: string) => {
    const row = document.createElement("div");
    row.className = "sp-prov-meta-row";
    const key = document.createElement("span");
    key.className = "sp-prov-meta-key";
    key.textContent = labelText;
    const val = document.createElement("span");
    val.className = "sp-prov-meta-val";
    val.textContent = valueText;
    row.append(key, val);
    parent.appendChild(row);
  };

  const openPopover = (trigger: HTMLElement, entry: DataProvenanceEntry) => {
    if (activeTrigger === trigger) {
      dismiss();
      return;
    }
    dismiss();

    const pop = document.createElement("div");
    pop.className = "sp-prov-popover";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", entry.label);
    pop.setAttribute("data-provenance-popover", "");

    const head = document.createElement("div");
    head.className = "sp-prov-head";
    const badge = document.createElement("span");
    badge.className = "sp-prov-kind";
    badge.setAttribute("data-origin", entry.origin);
    const source = entry.origin === "source" ? sourceLabels(entry.ref, entry.url, zh) : null;
    badge.textContent = source?.label ?? (entry.origin === "computed" && entry.verified
      ? (zh ? "算式已复算" : "Arithmetic checked")
      : (zh ? "计算值" : "Calculated value"));
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "sp-prov-close";
    closeBtn.textContent = "×";
    closeBtn.setAttribute("aria-label", zh ? "关闭数据来源" : "Close data provenance");
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      dismiss(true);
    });
    head.append(badge, closeBtn);
    pop.appendChild(head);

    const title = document.createElement("div");
    title.className = "sp-prov-title";
    title.textContent = entry.label;
    pop.appendChild(title);

    if (entry.origin === "source") {
      if (entry.filingLabel) addRow(pop, zh ? "文件" : "Document", entry.filingLabel);
      if (entry.statement) addRow(pop, zh ? "所属报表/章节" : "Section", entry.statement);
      if (entry.period) addRow(pop, zh ? "报告期间" : "Period", entry.period);
      if (entry.shown) addRow(pop, zh ? "原文数值" : "Reported", `${entry.shown}${entry.unit ? ` (${entry.unit})` : ""}`);
      if (entry.locator) addRow(pop, zh ? "定位锚点" : "Locator", entry.locator);
      if (source?.host) {
        addRow(pop, zh ? "来源网站" : "Publisher", source.host);
        const link = document.createElement("a");
        link.className = "sp-prov-link";
        link.href = entry.url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = zh ? `查看 ${source.label} ↗` : `Open ${source.label} ↗`;
        link.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          post({ type: "artifact:link", href: entry.url });
        });
        pop.appendChild(link);
      }
    } else {
      const shown = trigger.textContent?.trim();
      const exact = `${entry.value} ${entry.unit}`;
      addRow(pop, zh ? "计算结果" : "Result", shown || exact);
      if (shown && shown !== exact) {
        const detail = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = zh ? "未舍入的结果" : "Unrounded result";
        detail.append(summary, exact);
        pop.appendChild(detail);
      }
      const codeLabel = document.createElement("div");
      codeLabel.className = "sp-prov-sublabel";
      codeLabel.textContent = zh ? "计算公式" : "Formula";
      const pre = document.createElement("pre");
      pre.className = "sp-prov-code";
      const code = document.createElement("code");
      code.textContent = entry.codeSnippet;
      pre.appendChild(code);
      pop.append(codeLabel, pre);

      if (entry.inputs.length) {
        const inLabel = document.createElement("div");
        inLabel.className = "sp-prov-sublabel";
        inLabel.textContent = zh ? "计算依据" : "Inputs";
        pop.appendChild(inLabel);
        const list = document.createElement("div");
        list.className = "sp-prov-inputs";
        for (const inp of entry.inputs) {
          const row = document.createElement("div");
          row.className = "sp-prov-input-row";
          const name = document.createElement("span");
          const label = inp.label || inp.ref;
          // Keep the raw XBRL dimensions available without letting machine identifiers bury the value.
          const dimensions = label.match(/\s*[(（]([^()（）]*:[^()（）]*=[^()（）]*)[)）]$/);
          name.textContent = dimensions ? label.slice(0, dimensions.index) : label;
          if (inp.shown) {
            const amount = document.createElement("strong");
            amount.textContent = inp.shown;
            name.append(" ", amount);
          }
          const input = document.createElement("div");
          input.appendChild(name);
          if (inp.period) {
            const period = document.createElement("div");
            period.className = "sp-prov-meta-key";
            period.textContent = inp.period;
            input.appendChild(period);
          }
          if (dimensions) {
            const details = document.createElement("details");
            const summary = document.createElement("summary");
            summary.textContent = zh ? "XBRL 维度" : "XBRL dimensions";
            details.append(summary, dimensions[1]!);
            input.appendChild(details);
          }
          row.appendChild(input);
          const origin = sourceLabels(inp.ref, inp.url, zh);
          if (inp.url && origin.host) {
            const a = document.createElement("a");
            a.className = "sp-prov-inline-link";
            a.href = inp.url;
            a.textContent = `${origin.short} ↗`;
            a.title = origin.host;
            a.addEventListener("click", (e) => {
              e.preventDefault();
              e.stopPropagation();
              post({ type: "artifact:link", href: inp.url! });
            });
            row.appendChild(a);
          }
          list.appendChild(row);
        }
        pop.appendChild(list);
      }
    }

    document.body.appendChild(pop);
    activePopover = pop;
    activeTrigger = trigger;
    trigger.setAttribute("aria-expanded", "true");

    const rect = trigger.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const vw = window.innerWidth || document.documentElement.clientWidth || 390;
    const vh = window.innerHeight || document.documentElement.clientHeight || 640;
    const left = Math.min(Math.max(8, rect.left), Math.max(8, vw - popRect.width - 8));
    const preferTop = rect.bottom + 8 + popRect.height > vh - 8 && rect.top - popRect.height - 8 >= 8;
    const top = Math.max(8, Math.min(vh - popRect.height - 8, preferTop ? rect.top - popRect.height - 8 : rect.bottom + 8));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;

    closeBtn.focus({ preventScroll: true });
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("click", onDocClick);
  };

  for (const dataEl of [...root.querySelectorAll("data[data-ref]")]) {
    if (dataEl.querySelector("[data-provenance-trigger]")) continue;
    const ref = dataEl.getAttribute("data-ref")?.trim() ?? "";
    const entry = ref ? provenance[ref] : undefined;
    if (!entry) continue;
    if (!dataEl.getAttribute("data-origin")) dataEl.setAttribute("data-origin", entry.origin);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sp-prov-badge";
    btn.setAttribute("data-provenance-trigger", "");
    btn.setAttribute("data-origin", entry.origin);
    btn.setAttribute("data-ref", ref);
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-haspopup", "dialog");
    const detail = entry.origin === "source" ? sourceLabels(ref, entry.url, zh).label : (zh ? "公式与计算依据" : "Formula and inputs");
    btn.title = zh ? `查看 ${detail}` : `Inspect ${detail}`;
    btn.setAttribute("aria-label", `${dataEl.textContent} · ${btn.title}`);
    btn.append(...dataEl.childNodes);
    // An inline figure inside a disclosure must not toggle the disclosure as well.
    btn.addEventListener("keydown", e => {
      if (e.key === "Enter" || e.key === " ") e.stopPropagation();
    });
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openPopover(btn, entry);
    });
    dataEl.appendChild(btn);
  }
}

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

/** Let a long chart title and colour key wrap independently of the frozen plot. */
function chartHeader(svg: SVGSVGElement, pane: HTMLElement) {
  const header = document.createElement("div");
  header.className = "sp-chart-header";
  const caption = svg.closest("figure")?.querySelector("figcaption");
  const box = svg.viewBox.baseVal;
  let top = box.y;
  for (const label of svg.querySelectorAll<SVGTextElement>("text.title, text.sub, text.legend")) {
    const item = document.createElement("span");
    item.textContent = label.textContent;
    if (label.classList.contains("legend")) {
      const swatch = label.previousElementSibling;
      const color = swatch?.getAttribute("fill");
      if (!swatch?.classList.contains("swatch") || !color || !CSS.supports("color", color)) return;
      item.className = "sp-chart-legend";
      item.style.setProperty("--swatch", color);
    } else {
      item.className = label.classList.contains("title") ? "sp-chart-title" : "sp-chart-sub";
    }
    top = Math.max(top, Number(label.getAttribute("y")) + 4);
    header.append(item);
  }
  if (!header.children.length || !Number.isFinite(top) || top >= box.y + box.height) return;
  if (caption?.textContent?.trim() === header.querySelector(".sp-chart-title")?.textContent?.trim()) caption?.remove();
  svg.querySelectorAll("text.title, text.sub, text.legend, rect.swatch").forEach(el => el.remove());
  const h = box.height + box.y - top;
  svg.setAttribute("viewBox", `${box.x} ${top} ${box.width} ${h}`);
  svg.setAttribute("height", String(h));
  pane.before(header);
}

/** Scale typography independently of the frozen plot. Never move data marks or change values. */
function fitPlot(svg: SVGSVGElement, available: number) {
  const { width, height, y } = svg.viewBox.baseVal;
  if (!width || !height || !available) return;
  const labels = [...svg.querySelectorAll<SVGTextElement>("text")];
  const fit = (target: number) => {
    svg.style.width = `${target}px`;
    for (const label of labels) {
      label.style.fontSize = `${12 * Math.max(1, width / target)}px`;
      label.style.translate = "";
    }
    const placed: DOMRect[] = [];
    const boxes = labels.map(label => DOMRect.fromRect(label.getBBox()));
    let fits = true;
    for (const [i, area] of boxes.entries()) {
      const label = labels[i]!;
      const before = { x: area.x, y: area.y };
      area.x = Math.max(0, Math.min(width - area.width, area.x));
      area.y = Math.max(y, Math.min(y + height - area.height, area.y));
      const overlaps = (p: DOMRect) => Math.min(p.right, area.right) > Math.max(p.left, area.left)
        && Math.min(p.bottom, area.bottom) > Math.max(p.top, area.top) + 1;
      // Paired bars with similar values can put two labels on top of each other.
      const conflict = placed.find(overlaps);
      if (conflict && label.classList.contains("val")) {
        const next = conflict.top - area.height - 2;
        if (next >= y && area.y - next <= area.height * 2) area.y = next;
      }
      if (area.right > width + 1 || placed.some(overlaps)) fits = false;
      placed.push(area);
      label.style.translate = `${area.x - before.x}px ${area.y - before.y}px`;
    }
    return fits;
  };
  // Dense charts keep their normal geometry in a keyboard-scrollable viewport.
  if (!fit(available) && available < width) fit(width);
  const pane = svg.parentElement!;
  if (pane.scrollWidth > pane.clientWidth + 1) pane.tabIndex = 0;
  else pane.removeAttribute("tabindex");
}

function charts(root: Element) {
  chartObserver?.disconnect();
  const sizes = new WeakMap<Element, number>();
  const observer = new ResizeObserver(entries => {
    for (const { target, contentRect } of entries) {
      if (sizes.get(target) === contentRect.width) continue;
      sizes.set(target, contentRect.width);
      const svg = target.querySelector<SVGSVGElement>("svg.lens-svg");
      if (svg) fitPlot(svg, contentRect.width);
    }
  });
  chartObserver = observer;
  const plots = [...root.querySelectorAll<SVGSVGElement>("figure[data-chart] > svg.lens-svg")];
  for (const svg of plots) {
    const pane = document.createElement("div");
    pane.className = "sp-plot";
    pane.dataset.slot = "scroll-area";
    svg.replaceWith(pane);
    pane.appendChild(svg);
    chartHeader(svg, pane);
    observer.observe(pane);
  }
  void document.fonts.ready.then(() => {
    if (observer !== chartObserver) return;
    for (const svg of plots) fitPlot(svg, svg.parentElement!.clientWidth);
  });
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
  tabs(root); disclosures(root); tooltips(root); provenanceBadges(root, m.provenance, m.lang); carousels(root); tables(root); progress(root); charts(root);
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
