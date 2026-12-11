import { parseHtml, type HtmlNode } from "./html.ts";

/**
 * Validates and canonicalizes a designer-authored custom SVG diagram (`<figure data-diagram="id">`).
 * Enforces strict structural, attribute, and theme-color safety so custom visual diagrams work cleanly
 * across Web, iOS WKWebView, light/dark schemes, and automatic zh-CN text localization.
 */

export const DIAGRAM_MAX_CHARS = 32_000;

export const DIAGRAM_SVG_TAGS = new Set([
  "svg", "g", "path", "rect", "line", "polyline", "polygon", "circle", "ellipse",
  "text", "tspan", "title", "desc", "defs", "lineargradient", "radialgradient", "stop", "clippath", "marker",
]);

export const DIAGRAM_SVG_ATTRS = new Set([
  "viewbox", "preserveaspectratio", "width", "height",
  "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry",
  "d", "points", "transform",
  "fill", "stroke", "stroke-width", "stroke-dasharray", "stroke-dashoffset", "stroke-linecap", "stroke-linejoin",
  "opacity", "fill-opacity", "stroke-opacity",
  "text-anchor", "dominant-baseline", "font-size", "font-weight", "font-family", "letter-spacing",
  "id", "clip-path", "marker-end", "marker-start", "markerwidth", "markerheight", "refx", "refy", "orient",
  "offset", "stop-color", "stop-opacity", "gradientunits",
  "class", "role", "aria-label", "xmlns",
]);

const SVG_TAG_CANONICAL: Record<string, string> = {
  lineargradient: "linearGradient",
  radialgradient: "radialGradient",
  clippath: "clipPath",
};

const SVG_ATTR_CANONICAL: Record<string, string> = {
  viewbox: "viewBox",
  preserveaspectratio: "preserveAspectRatio",
  markerwidth: "markerWidth",
  markerheight: "markerHeight",
  refx: "refX",
  refy: "refY",
  gradientunits: "gradientUnits",
};

const PAINT_ATTRS = new Set(["fill", "stroke", "stop-color"]);
const LOCAL_REF_ATTRS = new Set(["clip-path", "marker-end", "marker-start"]);
const SAFE_PAINT_RE = /^(?:none|transparent|currentcolor|var\(--[a-z0-9-]+\)|url\(#[-a-z0-9_]+\))$/i;
const SAFE_LOCAL_URL_RE = /^(?:none|url\(#[-a-z0-9_]+\))$/i;
const VIEWBOX_RE = /^-?\d+(?:\.\d+)?(?:\s+|,)-?\d+(?:\.\d+)?(?:\s+|,)\d+(?:\.\d+)?(?:\s+|,)\d+(?:\.\d+)?$/;

const escText = (s: string) => s.replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
const escAttr = (s: string) => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function serializeDiagramSvg(nodes: HtmlNode[]): string {
  return nodes.map(node => {
    if (node.type === "text") return escText(node.text);
    const tag = SVG_TAG_CANONICAL[node.tag] ?? node.tag;
    const attrs = node.attrs
      .map(([k, v]) => ` ${SVG_ATTR_CANONICAL[k] ?? k}="${escAttr(v)}"`)
      .join("");
    return `<${tag}${attrs}>${serializeDiagramSvg(node.children)}</${tag}>`;
  }).join("");
}

export function validateDiagramSvg(rawSvg: string): { svg: string; errors: string[] } {
  const trimmed = rawSvg.trim();
  if (!trimmed) return { svg: "", errors: ["diagram svg cannot be empty"] };
  if (trimmed.length > DIAGRAM_MAX_CHARS) {
    return { svg: "", errors: [`diagram svg is ${trimmed.length} chars; keep it under ${DIAGRAM_MAX_CHARS}`] };
  }
  const parsed = parseHtml(trimmed);
  const errors = [...parsed.errors];
  const nonEmptyRoots = parsed.nodes.filter(n => n.type === "element" || n.text.trim().length > 0);
  if (nonEmptyRoots.length !== 1 || nonEmptyRoots[0]?.type !== "element" || nonEmptyRoots[0].tag !== "svg") {
    errors.push("diagram svg must contain exactly one root <svg> element");
    return { svg: "", errors: [...new Set(errors)].slice(0, 20) };
  }

  const root = nonEmptyRoots[0];
  const viewBoxAttr = root.attrs.find(([k]) => k === "viewbox")?.[1]?.trim() ?? "";
  if (!viewBoxAttr || !VIEWBOX_RE.test(viewBoxAttr)) {
    errors.push(`root <svg> requires a numeric viewBox="minX minY width height"`);
  } else {
    const parts = viewBoxAttr.split(/[\s,]+/).map(Number);
    if (parts.length !== 4 || !(parts[2]! > 0) || !(parts[3]! > 0)) {
      errors.push("root <svg> viewBox width and height must be positive");
    }
  }

  const walk = (nodes: HtmlNode[]) => {
    for (const node of nodes) {
      if (node.type === "text") continue;
      if (!DIAGRAM_SVG_TAGS.has(node.tag)) {
        errors.push(`<${node.tag}> is not allowed inside a diagram SVG`);
        continue;
      }
      for (const [name, value] of node.attrs) {
        if (name.startsWith("on") || name === "href" || name === "xlink:href" || name === "style") {
          errors.push(`<${node.tag} ${name}> is not allowed in a diagram SVG`);
          continue;
        }
        if (!DIAGRAM_SVG_ATTRS.has(name)) {
          errors.push(`<${node.tag} ${name}>: unsupported SVG attribute`);
          continue;
        }
        const v = value.trim();
        if (/javascript:/i.test(v) || /url\(\s*['"]?\s*(?:https?:|data:|\/\/)/i.test(v)) {
          errors.push(`<${node.tag} ${name}>: external or script URLs are not allowed`);
          continue;
        }
        if (PAINT_ATTRS.has(name) && v && !SAFE_PAINT_RE.test(v)) {
          errors.push(`<${node.tag} ${name}="${v}">: use a CSS variable (var(--...)), currentColor, none, transparent, or local url(#id) instead of hardcoded colors`);
        }
        if (LOCAL_REF_ATTRS.has(name) && v && !SAFE_LOCAL_URL_RE.test(v)) {
          errors.push(`<${node.tag} ${name}="${v}">: only local url(#id) references are allowed`);
        }
      }
      walk(node.children);
    }
  };
  walk([root]);

  const deduped = [...new Set(errors)].slice(0, 20);
  if (deduped.length) return { svg: "", errors: deduped };
  return { svg: serializeDiagramSvg([root]), errors: [] };
}
