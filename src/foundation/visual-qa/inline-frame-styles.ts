/**
 * Parity copy of `web/preview/tokens.css` (sans @font-face) and `web/preview/artifact-frame/frame.css`
 * (sans @import) so Worker-side `buildInlinePreviewDocument` renders identical colours, tables,
 * accordions, and links without importing across the Worker/browser boundary.
 */
export const INLINE_TOKENS_CSS = `/* The map's design tokens and fonts. The page imports them through style.css; the artifact frame imports them too, so a
   report drawn in the sandbox uses the same colours and type as the page around it. */

:root {
  color-scheme: dark;
  --report-measure: 760px;
  /* Black theme: true black paper, neutral greys for surfaces, and hairlines rather than shadows to separate them. */
  --background: #000000;
  --surface: #0d0d0d;
  --surface-raised: #161616;
  --border: #2a2a2a;
  --hairline: #ffffff14;
  --foreground: #ededed;
  --muted-foreground: #a1a1a1;
  /* Secondary text. 5.3:1 on --surface-raised, 6.1:1 on --background. */
  --faint: #8b8b8b;
  --fill: #141414;
  --card: #0d0d0d;
  --brand: #eff457;
  --sp-accent: #eff457;
  --focus-ring: #eff457;
  --up: #79d9cd;
  --loss: #f08e83;
  --chart-1: #93b799;
  --chart-2: #79d9cd;
  --chart-3: #e8b777;
  --chart-4: #96aeca;
  --flow-revenue: #d6d6d6;
  --flow-profit: #79d9cd;
  --flow-expense: #e8b777;
  /* Business slots, validated as a set against the dark surface (CVD ΔE ≥ 10, normal ≥ 17). */
  --biz-0: #7d8f88;
  --biz-1: #4489e0;
  --biz-2: #d2578c;
  --biz-3: #8a7ae8;
  --biz-4: #2ea6b8;
  --sans: "Geist", "PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif;
  --mono: "Geist Mono", ui-monospace, monospace;
  font-family: var(--sans);
  background: var(--background);
  color: var(--foreground);
  -webkit-font-smoothing: antialiased;
}
:root.light {
  color-scheme: light;
  --background: #f3f5f2;
  --surface: #ffffff;
  --surface-raised: #ffffff;
  --border: #dbe3dd;
  --hairline: #0b1f1a12;
  --foreground: #13231f;
  --muted-foreground: #55685f;
  /* 4.63:1 on --fill, 4.93:1 on --background (was #84958d, 2.87:1 and 3.15:1 on white). */
  --faint: #606d68;
  --fill: #e9efea;
  --card: #ffffff;
  --brand: #5e6510;
  --sp-accent: #5e6510;
  --focus-ring: #0e8b7c;
  /* Positive and negative figures. Darkened so 12px text stays ≥4.5:1 on a tinted row (#e3e5e4): up was #0b7a6d at 4.13:1, loss was #b2453b at 4.36:1. */
  --up: #096b5f;
  --loss: #a33d34;
  --chart-1: #637f9e;
  --chart-2: #0e8b7c;
  --chart-3: #b96a26;
  --chart-4: #68875d;
  --flow-revenue: #33443f;
  --flow-profit: #0e8b7c;
  --flow-expense: #c07a35;
  --biz-0: #8a9a93;
  --biz-1: #2a78d6;
  --biz-2: #c44b80;
  --biz-3: #6a58d0;
  --biz-4: #1a8cab;
}`;

export const INLINE_FRAME_CSS = `/*
 * The artifact frame: the map's own tokens and fonts, the shadcn names an artifact's
 * classes use mapped onto them, the report's default typography (what a block written without classes, or in the safe
 * layout, looks like), and the states the component script sets. The artifact's own compiled CSS arrives with it.
 */

:root {
  color-scheme: light dark;
  background: transparent;
}
:root.dark { color-scheme: dark; }
:root.light { color-scheme: light; background: transparent; }

:root, :root.light {
  --card-foreground: var(--foreground);
  --popover: var(--surface-raised);
  --popover-foreground: var(--foreground);
  --primary: var(--brand);
  --primary-foreground: var(--background);
  --secondary: var(--fill);
  --secondary-foreground: var(--foreground);
  --muted: var(--fill);
  --accent: var(--fill);
  --accent-foreground: var(--foreground);
  --destructive: var(--loss);
  --input: var(--border);
  --ring: var(--focus-ring);
  --chart-5: var(--biz-0);
  --gain: var(--up);
  --gain-soft: color-mix(in srgb, var(--up) 16%, transparent);
  --loss-soft: color-mix(in srgb, var(--loss) 16%, transparent);
  --caution: var(--chart-3);
  --caution-soft: color-mix(in srgb, var(--chart-3) 16%, transparent);
  --brand-soft: color-mix(in srgb, var(--brand) 16%, transparent);
  --sp-accent-soft: color-mix(in srgb, var(--sp-accent) 20%, transparent);
  --radius: 10px;
  --font-sans: var(--sans);
}

html, body { margin: 0; padding: 0; background: transparent; overflow: hidden; }
* { box-sizing: border-box; }
body { color: var(--foreground); font: 16px/1.75 var(--sans); -webkit-font-smoothing: antialiased; }

/* Reading geometry belongs to the reader, regardless of a generated report's layout utilities. */
article[data-artifact] { width: 100%; max-width: var(--report-measure); min-width: 0; margin-inline: auto; overflow-wrap: anywhere; }
article[data-artifact] > *, article[data-artifact] :where(section, header, footer, aside, figure, div, dl) { min-width: 0; max-width: 100%; }
article[data-artifact] [data-slot="table-container"] { width: 100%; max-width: 100%; min-width: 0; overflow-x: auto; overscroll-behavior-inline: contain; }
article[data-artifact] pre { max-width: 100%; overflow-x: auto; }

/* The report's defaults sit below the artifact's own utilities, so a class always wins over a default. */
@layer base {
article[data-artifact] { container-type: inline-size; display: flex; flex-direction: column; gap: 28px; padding: 4px 2px 24px; }
/* One reading column: prose, tables, charts and grids share the same edges. */
article[data-artifact] > section { min-width: 0; width: 100%; }
article[data-artifact] > section + section { border-top: 1px solid var(--hairline); padding-top: 24px; }
article[data-artifact] > section[data-block="summary"] { padding-bottom: 4px; }
article[data-artifact] > section[data-block="summary"] > h2 { font: 650 22px/1.28 var(--sans); letter-spacing: -0.015em; margin-bottom: 12px; }
article[data-artifact] > section[data-block="summary"] + section { border-top-color: var(--border); padding-top: 26px; }
article[data-artifact] > section[data-block="overlooked"] > h2 { font-size: 16.5px; color: var(--foreground); }
article[data-artifact] h2 { font: 600 20px/1.3 var(--sans); letter-spacing: -0.01em; margin: 0 0 10px; }
article[data-artifact] h3 { font: 600 16px/1.4 var(--sans); margin: 18px 0 6px; }
article[data-artifact] h4 { font: 600 14px/1.4 var(--sans); margin: 14px 0 4px; color: var(--muted-foreground); }
article[data-artifact] p { margin: 0 0 10px; }
article[data-artifact] ul, article[data-artifact] ol { margin: 0 0 10px; padding-left: 1.25em; }
article[data-artifact] li + li { margin-top: 4px; }
article[data-artifact] a { color: var(--foreground); text-decoration: underline; text-decoration-color: var(--border); text-underline-offset: 3px; }
article[data-artifact] a:hover { text-decoration-color: var(--foreground); }
article[data-artifact] blockquote { margin: 10px 0; padding-left: 14px; border-left: 2px solid var(--border); color: var(--muted-foreground); }
article[data-artifact] data, article[data-artifact] td, article[data-artifact] th { font-variant-numeric: tabular-nums; }
article[data-artifact] table { width: 100%; border-collapse: collapse; font-size: 14px; }
article[data-artifact] th { text-align: left; font-weight: 500; color: var(--muted-foreground); padding: 6px 10px; border-bottom: 1px solid var(--border); }
article[data-artifact] td { padding: 7px 10px; border-bottom: 1px solid var(--hairline); vertical-align: top; }
article[data-artifact] [data-slot="table-container"] { overflow-x: auto; margin: 8px 0 12px; }
article[data-artifact] [data-slot="table-container"] th:first-child,
article[data-artifact] [data-slot="table-container"] td:first-child { min-width: 7.5rem; overflow-wrap: normal; word-break: normal; }
article[data-artifact] [data-slot="table-container"] td:has(data),
article[data-artifact] [data-slot="table-container"] td data { white-space: nowrap; }
/* On a narrow column a table keeps readable columns and scrolls sideways, its first column held in place. */
@container (max-width: 560px) {
  article[data-artifact] [data-slot="table-container"] :is(td, th) { padding-inline: 6px; }
  article[data-artifact] [data-slot="table-container"] th:first-child, article[data-artifact] [data-slot="table-container"] td:first-child { position: sticky; left: 0; z-index: 1; background: var(--background); max-width: 11.5rem; }
}
article[data-artifact] figure { margin: 12px 0; }
article[data-artifact] figure svg { display: block; width: 100%; height: auto; max-width: 100%; }
article[data-artifact] figcaption { font-size: 13px; color: var(--muted-foreground); margin-top: 6px; }
article[data-artifact] [data-slot="separator"] { height: 1px; background: var(--hairline); margin: 16px 0; }
:where(article[data-artifact] button) { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; text-align: left; }

[data-slot="tabs-list"] { display: flex; gap: 6px; border-bottom: 1px solid var(--hairline); margin-bottom: 14px; overflow-x: auto; scrollbar-width: none; }
[data-slot="tabs-trigger"] { min-height: 36px; padding: 7px 12px; font-size: 13.5px; font-weight: 500; color: var(--muted-foreground); border-bottom: 2px solid transparent; margin-bottom: -1px; white-space: nowrap; }
[data-slot="tabs-trigger"][aria-selected="true"] { color: var(--foreground); border-bottom-color: var(--foreground); }
[data-slot="accordion-item"] { border-bottom: 1px solid var(--hairline); }
[data-slot="accordion-trigger"], [data-slot="collapsible-trigger"] { display: flex; width: 100%; align-items: center; justify-content: space-between; gap: 12px; min-height: 44px; padding: 10px 0; font-weight: 500; }
[data-slot="accordion-trigger"]::after, [data-slot="collapsible-trigger"]::after { content: "+"; color: var(--muted-foreground); flex-shrink: 0; font-variant-numeric: tabular-nums; }
[data-slot="accordion-trigger"][aria-expanded="true"]::after, [data-slot="collapsible-trigger"][aria-expanded="true"]::after { content: "−"; }
[data-slot="tooltip"], [data-slot="hover-card"] { text-decoration: underline dotted var(--muted-foreground); text-underline-offset: 3px; cursor: help; }
[data-slot="progress"] { position: relative; height: 6px; border-radius: 999px; background: var(--fill); overflow: hidden; }
[data-slot="carousel"] { position: relative; }
[data-slot="carousel-content"] { display: flex; overflow-x: auto; scroll-snap-type: x mandatory; gap: 12px; }
[data-slot="carousel-item"] { flex: 0 0 100%; scroll-snap-align: start; min-width: 0; }
/* Layouts the theme owns: a block names one with data-pattern and writes plain children. */
[data-pattern="metrics"] { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px 24px; margin: 12px 0 16px; padding: 12px 0; border-top: 1px solid var(--hairline); border-bottom: 1px solid var(--hairline); }
[data-pattern="metrics"] > div { min-width: 0; }
[data-pattern="metrics"] dt { font-size: 12.5px; line-height: 1.4; color: var(--muted-foreground); }
[data-pattern="metrics"] dd { margin: 0; font-size: 12.5px; line-height: 1.45; color: var(--muted-foreground); }
[data-pattern="metrics"] dt + dd { margin-top: 2px; font: 600 20px/1.25 var(--sans); letter-spacing: -0.01em; color: var(--foreground); font-variant-numeric: tabular-nums; }
@container (min-width: 520px) { [data-pattern="metrics"]:not(:has(> div:nth-child(4):last-child)) { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@container (min-width: 670px) { [data-pattern="metrics"]:has(> div:nth-child(4)) { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
[data-pattern="focus-grid"] { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px 24px; margin: 12px 0 8px; padding: 12px 0; border-bottom: 1px solid var(--hairline); }
[data-pattern="focus-grid"] > div { min-width: 0; }
[data-pattern="focus-grid"] h3 { font: 600 12.5px/1.35 var(--sans); text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted-foreground); margin: 0 0 8px; }
[data-pattern="focus-grid"] ul { margin: 0; padding-left: 1.15em; font-size: 14.5px; line-height: 1.55; }
[data-pattern="focus-grid"] li + li { margin-top: 6px; }
@container (min-width: 600px) {
  [data-pattern="focus-grid"] { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  [data-pattern="focus-grid"] > div + div { border-left: 1px solid var(--hairline); padding-left: 22px; }
}
[data-pattern="progress-row"] { display: flex; flex-direction: column; gap: 6px; margin: 10px 0 14px; padding: 10px 0; border-bottom: 1px solid var(--hairline); }
[data-pattern="progress-row"] > div:first-child { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; font-size: 13.5px; font-weight: 500; }
[data-pattern="progress-row"] > div:first-child data { font: 600 13.5px/1.3 var(--sans); font-variant-numeric: tabular-nums; color: var(--foreground); white-space: nowrap; }
[data-pattern="progress-row"] > small { font-size: 12.5px; line-height: 1.45; color: var(--muted-foreground); }
[data-pattern="disclosure-list"] { margin: 8px 0 4px; border-top: 1px solid var(--hairline); }
[data-pattern="disclosure-list"] [data-slot="accordion-trigger"] { padding: 11px 0; font-size: 14.5px; flex-wrap: wrap; align-items: baseline; }
[data-pattern="disclosure-list"] [data-slot="accordion-trigger"] > span { flex: 1 1 200px; min-width: 0; }
[data-pattern="disclosure-list"] [data-slot="accordion-trigger"] > small { flex: 0 1 auto; max-width: 100%; font-size: 12.5px; font-weight: 500; color: var(--muted-foreground); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
[data-pattern="disclosure-list"] [data-slot="accordion-content"] { padding: 0 0 14px; font-size: 14.5px; line-height: 1.65; color: var(--muted-foreground); }
[data-pattern="disclosure-list"] [data-slot="accordion-content"] :is(strong, data) { color: var(--foreground); }
[data-pattern="compare"] th:not(:first-child), [data-pattern="compare"] td:not(:first-child) { text-align: right; white-space: nowrap; }
[data-pattern="compare"] td:first-child { color: var(--foreground); }
[data-pattern="compare"] tbody tr:last-child td { border-bottom-color: var(--border); }
[data-pattern="figure-note"] { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px 24px; align-items: start; margin: 12px 0; }
[data-pattern="figure-note"] > figure { margin: 0; }
[data-pattern="figure-note"] > div { font-size: 14px; color: var(--muted-foreground); }
@container (min-width: 640px) { [data-pattern="figure-note"] { grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); } }
article[data-artifact] ol[data-pattern="timeline"] { list-style: none; margin: 12px 0; padding: 0 0 0 16px; border-left: 1px solid var(--border); }
[data-pattern="timeline"] > li { position: relative; padding: 0 0 12px; }
article[data-artifact] [data-pattern="timeline"] > li + li { margin-top: 0; }
[data-pattern="timeline"] > li::before { content: ""; position: absolute; left: -20px; top: 8px; width: 7px; height: 7px; border-radius: 50%; background: var(--muted-foreground); }
[data-pattern="timeline"] > li > strong { display: block; font-size: 12.5px; font-weight: 500; color: var(--muted-foreground); }
[data-pattern="timeline"] > li > p { margin: 2px 0 0; }
[data-pattern="qa"] { margin: 12px 0; }
[data-pattern="qa"] dt { font-weight: 600; padding-top: 12px; border-top: 1px solid var(--hairline); }
[data-pattern="qa"] dt:first-child { border-top: 0; padding-top: 0; }
[data-pattern="qa"] dd { margin: 4px 0 12px; }
[data-pattern="qa"] dd + dd { margin-top: -6px; color: var(--muted-foreground); font-size: 14px; }
th[data-sort] { cursor: pointer; user-select: none; }
th[data-sort][aria-sort="ascending"]::after { content: " ↑"; }
th[data-sort][aria-sort="descending"]::after { content: " ↓"; }
}

/* States the component script sets: they hold whatever the classes say. */
[data-slot="tabs-content"][hidden], [data-slot="accordion-content"][hidden], [data-slot="collapsible-content"][hidden] { display: none; }
[data-artifact-popup] { position: fixed; z-index: 10; max-width: min(320px, calc(100vw - 24px)); padding: 8px 10px; border-radius: 8px; background: var(--popover); color: var(--popover-foreground); border: 1px solid var(--border); font-size: 13px; line-height: 1.5; pointer-events: none; }
[data-slot="progress"] > [data-artifact-progress] { position: absolute; inset: 0 auto 0 0; background: var(--foreground); border-radius: inherit; }

/* Narrow charts keep every point. Only a dense plot scrolls inside its own pane. */
article[data-artifact] .sp-chart-header { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; margin-bottom: 8px; color: var(--muted-foreground); font-size: 12px; line-height: 1.45; }
.sp-chart-header .sp-chart-title { color: var(--foreground); font-size: 15px; font-weight: 600; }
.sp-chart-header :is(.sp-chart-title, .sp-chart-sub) { width: 100%; }
.sp-chart-legend::before { content: ""; display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 2px; background: var(--swatch); }
article[data-artifact] .sp-plot { max-width: 100%; overflow-x: auto; overscroll-behavior-inline: contain; }
article[data-artifact] .sp-plot > svg.lens-svg { max-width: none; }
article[data-artifact] .sp-plot:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }

/* The figure itself opens its source or formula. Keep its typography and position. */
article[data-artifact] button.sp-prov-badge {
  display: inline-block; vertical-align: baseline; max-width: 100%; min-width: 24px; min-height: 24px;
  padding: 0; margin: 0; border: none; background: transparent; color: inherit; font: inherit;
  font-variant-numeric: tabular-nums; letter-spacing: inherit; cursor: pointer; overflow-wrap: anywhere;
  text-decoration: underline dotted color-mix(in srgb, currentColor 45%, transparent) 1px;
  text-underline-offset: .21em; border-radius: 3px;
}
article[data-artifact] button.sp-prov-badge:is(:hover, :focus-visible, [aria-expanded="true"]) {
  background: var(--fill); text-decoration-color: currentColor; text-decoration-style: solid;
}
article[data-artifact] button.sp-prov-badge:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
[data-provenance-popover].sp-prov-popover {
  position: fixed; z-index: 20; width: min(360px, calc(100vw - 16px)); max-height: min(72vh, 440px); overflow-y: auto;
  overflow-wrap: anywhere; padding: 10px 14px 14px; border-radius: var(--radius); background: var(--popover); color: var(--popover-foreground);
  border: 1px solid var(--border); font-size: 12.5px; line-height: 1.45;
}
.sp-prov-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
.sp-prov-kind { display: inline-flex; align-items: center; padding: 2px 7px; border-radius: 999px; font-size: 11px; font-weight: 600; background: var(--fill); color: var(--muted-foreground); }
.sp-prov-close { width: 32px; height: 32px; border: 0; border-radius: 6px; background: transparent; color: var(--muted-foreground); font-size: 16px; line-height: 1; cursor: pointer; text-align: center; }
.sp-prov-title { font-weight: 600; font-size: 13.5px; color: var(--foreground); margin-bottom: 8px; }
.sp-prov-meta-row { display: flex; justify-content: space-between; gap: 12px; padding: 3px 0; border-top: 1px solid var(--hairline); }
.sp-prov-meta-key { color: var(--muted-foreground); flex-shrink: 0; }
.sp-prov-meta-val { color: var(--foreground); text-align: right; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.sp-prov-link { display: inline-flex; min-height: 32px; align-items: center; gap: 4px; margin-top: 8px; padding: 5px 9px; border-radius: 7px; background: var(--fill); border: 1px solid var(--border); color: var(--foreground); font-size: 12px; font-weight: 500; text-decoration: none; }
.sp-prov-sublabel { margin: 8px 0 4px; font-size: 11px; font-weight: 600; color: var(--muted-foreground); text-transform: uppercase; letter-spacing: 0.03em; }
.sp-prov-code { margin: 0; padding: 8px 10px; border-radius: 7px; background: var(--fill); border: 1px solid var(--hairline); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--foreground); }
.sp-prov-inputs { display: flex; flex-direction: column; gap: 4px; }
.sp-prov-input-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 8px; border-radius: 6px; background: var(--fill); font-size: 12px; }
.sp-prov-input-row > div { min-width: 0; }
.sp-prov-input-row details { font-size: 11px; color: var(--muted-foreground); }
.sp-prov-input-row summary { cursor: pointer; line-height: 24px; }
.sp-prov-inline-link { display: inline-flex; align-items: center; min-height: 32px; color: var(--brand); font-weight: 500; text-decoration: none; flex-shrink: 0; }`;
