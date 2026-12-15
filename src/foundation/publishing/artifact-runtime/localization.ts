import type { ArtifactDocument } from "../artifact-contract.ts";
import { nodeText, parseHtml, serializeHtml, type HtmlNode } from "./html.ts";
import { chartTranslationUnits, diagramTranslationUnits, localizeArtifactChart, localizeArtifactDiagram, localizeBoundFigure, localizeFinancialLabel } from "./chart-localization.ts";

/** A complete phrase, with its inline markup and figures represented by immutable tokens. */
export type ArtifactTranslationUnit = { id: string; text: string; context: string; values: Readonly<Record<string, string>> };
export type ArtifactTranslationPlan = {
  units: ArtifactTranslationUnit[];
  /** Every unit is required; a partial translation is never a published sourceDoc. */
  apply(translations: ReadonlyMap<string, string>): ArtifactDocument;
};

const TOKEN = /\{[ocx]\d+\}/g;
const SCALE = String.raw`(?:trillion|billion|million|thousand|bn|mn|[TBMKtbmk])(?![A-Za-z])`;
const SYMBOL = String.raw`(?:HK\$|NT\$|[$€£¥])`;
const SIGN = String.raw`(?:[+−]|(?<![A-Za-z0-9])[-])`;
const DIGITS = String.raw`(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)`;
// Keep accounting parentheses, scale and sign together in the same literal.
const NUMBER = new RegExp([
  String.raw`\b(?:10-[KQ]|8-K|20-F|6-K)\b`,
  String.raw`${SYMBOL}\(${DIGITS}\)(?:\s?${SCALE})?`,
  String.raw`\(${SYMBOL}${DIGITS}(?:\s?${SCALE})?\)`,
  String.raw`(?:${SIGN}?${SYMBOL}\s*|${SYMBOL}\s*${SIGN}|${SIGN})?${DIGITS}(?:\s?(?:${SCALE}|(?:%|bps|pp|x|×)(?![A-Za-z])))?`,
].join("|"), "g");
const INLINE = new Set(["span", "strong", "em", "small", "sub", "sup", "a", "cite", "data", "kbd", "mark", "abbr", "br"]);
const PROTECTED = new Set(["kbd", "data"]);
const TEXT_ATTRIBUTES = new Set(["title", "data-content"]);
const SEGMENT_CHARS = 3500;
const ORIGINAL_TERMS = new Set("gaap non-gaap rpo eps ebitda fcf arr ttm usd eur gbp cny hkd twd ai api cpu gpu cdn ceo cfo sec fy q".split(" "));

const tokens = (text: string) => text.match(TOKEN) ?? [];
const tokenSet = (text: string) => tokens(text).sort().join(" ");
const prose = (text: string) => text.replace(TOKEN, "");
function inlineStructure(text: string): string | null {
  const stack: string[] = [], parents: string[] = [], external: string[] = [];
  for (const token of tokens(text)) {
    if (token[1] !== "c") {
      parents.push(`${token}:${stack.at(-1) ?? "root"}`);
      if (token[1] === "o") stack.push(token);
    } else if (stack.length) {
      if (stack.pop() !== token.replace("{c", "{o")) return null;
    } else external.push(token);
  }
  return `${parents.sort().join("|")} / ${stack.join("|")} / ${external.join("|")}`;
}
const FILENAME_TOKEN = /^[A-Za-z0-9._:/-]+\.(?:htm|html|xml|xsd|csv|json|txt|pdf)$/i;
const needsTranslation = (text: string, ticker: string) => {
  if (/^Item\s*(?:\{x\d+\}\s*)+$/i.test(text)) return false;
  const words = prose(text).trim();
  if (FILENAME_TOKEN.test(words)) return false;
  return /[A-Za-z]{2,}/.test(words) && words !== ticker && !ORIGINAL_TERMS.has(words.toLowerCase()) && !/^(?:Q|FY)(?:\s+(?:Q|FY))*$/.test(words);
};

const MONTH_NUMBERS: Record<string, number> = {
  january: 1, jan: 1,
  february: 2, feb: 2,
  march: 3, mar: 3,
  april: 4, apr: 4,
  may: 5,
  june: 6, jun: 6,
  july: 7, jul: 7,
  august: 8, aug: 8,
  september: 9, sep: 9, sept: 9,
  october: 10, oct: 10,
  november: 11, nov: 11,
  december: 12, dec: 12,
};
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};

/** Calendar names and spelled durations are prose, not protected numeric figures.
 * Admit only their exact counted numeral/unit equivalents; money, identifiers and other new digits remain forbidden. */
function legitimateProseNumerals(source: string, target: string): boolean {
  const available = new Map<string, number>();
  const add = (key: string) => available.set(key, (available.get(key) ?? 0) + 1);
  for (const match of source.matchAll(/\b[A-Za-z]+\b/g)) {
    const word = match[0].toLowerCase(), month = MONTH_NUMBERS[word];
    if (!month) continue;
    if (word === "may" || word === "march" || word === "mar") {
      // These words also name a modal/verb. Keep raw placeholders here so “May {x0}”
      // remains a date while “may refinance” cannot authorize an invented 5月.
      const before = source.slice(0, match.index), after = source.slice(match.index + match[0].length);
      const dated = /^\.?\s+(?:\{x\d+\}|\d{1,4}\b|quarter\b)/i.test(after);
      const timeContext = /\b(?:in|during|ended|ending|since|through|by|of|from|until|before|after|to)\s+$/i.test(before);
      if (!dated && !timeContext) continue;
    }
    add(`calendar:${month}`);
  }
  const words = Object.keys(NUMBER_WORDS).join("|");
  const duration = new RegExp(`\\b(${words})(?:\\s+(?:and|or|to)\\s+(${words}))?[-\\s]+(months?|quarters?|years?|days?)\\b`, "gi");
  const units: Record<string, string> = { month: "月", quarter: "季度", year: "年", day: "天" };
  for (const match of source.matchAll(duration)) for (const word of [match[1], match[2]]) if (word) add(`${units[match[3]!.toLowerCase().replace(/s$/, "")]}:${NUMBER_WORDS[word.toLowerCase()]}`);
  let valid = true;
  const rest = target.replace(/(?<![\d.,$€£¥￥])([1-9]\d*(?:\s*[、和及与或至/]\s*[1-9]\d*)*)\s*(个)?(季度|月|年|天)(?![\d])/g, (_whole, values: string, counter: string | undefined, unit: string) => {
    for (const value of values.match(/\d+/g) ?? []) {
      const keys = [...(unit === "月" && !counter ? [`calendar:${value}`] : []), `${unit}:${value}`];
      const key = keys.find(k => (available.get(k) ?? 0) > 0);
      if (!key) valid = false; else available.set(key, available.get(key)! - 1);
    }
    return "";
  });
  return valid && !/\p{N}/u.test(rest);
}

/** A model translates text only. It cannot invent markup, remove a figure or alter a protected inline element. */
export function checkArtifactTranslation(source: string, target: string): string[] {
  const errors: string[] = [];
  if (tokenSet(source) !== tokenSet(target)) errors.push("artifact placeholders changed; copy every {oN}, {cN} and {xN} exactly once");
  if (inlineStructure(source) !== inlineStructure(target) || inlineStructure(target) === null) errors.push("artifact inline structure changed; keep each placeholder in its original parent element");
  const translatedProse = prose(target).normalize("NFKC");
  if (!/\d/.test(prose(source)) && /\p{N}/u.test(translatedProse) && !legitimateProseNumerals(source, translatedProse)) errors.push("artifact numbers must remain protected placeholders; do not add numeric literals");
  if (/\{x\d+\}\s*(?:万亿|亿|万)/.test(target) && !/\{x\d+\}\s*(?:万亿|亿|万)/.test(source)) errors.push("artifact amounts are formatted by the renderer; do not append another scale to a protected value");
  if (/<\/?[A-Za-z][^>]*>/.test(target)) errors.push("HTML is not a translation; return text with the original placeholders only");
  return errors;
}

/** Divide long prose at sentence/word boundaries; no long unit is silently discarded. */
function segments(text: string): string[] {
  if (text.length <= SEGMENT_CHARS) return [text];
  const sentences: string[] = [];
  let from = 0;
  for (const match of text.matchAll(/[.!?](?:\s+|$)/g)) {
    const to = match.index + match[0].length;
    sentences.push(text.slice(from, to)); from = to;
  }
  if (from < text.length) sentences.push(text.slice(from));
  const parts: string[] = [];
  let current = "";
  const append = (part: string) => {
    if (current && current.length + part.length > SEGMENT_CHARS) { parts.push(current); current = ""; }
    current += part;
  };
  for (const sentence of sentences) {
    if (sentence.length <= SEGMENT_CHARS) { append(sentence); continue; }
    for (const word of sentence.match(/\S+\s*|\s+/g) ?? [sentence]) append(word);
  }
  if (current) parts.push(current);
  return parts;
}

type ElementNode = Extract<HtmlNode, { type: "element" }>;
type Literal = { type: "text"; value: string; formatted: string | null } | { type: "node"; value: HtmlNode };
type RichText = { text: string; elements: Map<number, ElementNode>; literals: Map<number, Literal> };

function encodeRich(nodes: HtmlNode[], sourceIds: readonly string[]): RichText {
  // Match identities and periods before numbers: fragments of a hash are never amounts.
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const identities = sourceIds.filter(Boolean).sort((a, b) => b.length - a.length).map(escape);
  const immutable = new RegExp([...(identities.length ? identities : []), String.raw`https?:\/\/[^\s<>]+`, String.raw`\b[0-9a-f]{16,}\b`, String.raw`\b\d{10}-\d{2}-\d{6}\b`, String.raw`\b\d{4}-\d{2}-\d{2}\b`, String.raw`(?<![$€£¥\w])(?:3|6|9|12)M(?:\s+20\d{2}\b|(?=\s+(?:[Cc]ap[Ee]x|[Rr]evenue|[Ii]ncome|[Cc]ash|[Ee]arnings|[Ff]ree [Cc]ash [Ff]low|[Oo]perating [Cc]ash [Ff]low|EBITDA|FCF|OCF)\b))`].join("|"), "g");
  const protectedOrNumber = new RegExp(`(?:${immutable.source})|(?:${NUMBER.source})`, "g");
  const elements = new Map<number, ElementNode>(), literals = new Map<number, Literal>();
  const literal = (value: Literal) => { const id = literals.size; literals.set(id, value); return `{x${id}}`; };
  const encode = (children: HtmlNode[]): string => children.map(node => {
    if (node.type === "text") return node.text.replace(/\s+/g, " ").replace(protectedOrNumber, (value: string, offset: number, text: string) => {
      immutable.lastIndex = offset;
      const identity = immutable.exec(text);
      if (identity?.index === offset && identity[0] === value) {
        const period = /^(3|6|9|12)M(?:\s+(20\d{2}))?$/.exec(value);
        return literal({ type: "text", value, formatted: period ? `${period[2] ? `${period[2]}年` : ""}前${period[1]}个月` : null });
      }
      const scaled = /(?:trillion|billion|million|thousand|bn|mn|[TBMK])$/i.test(value);
      const hasCurrency = /[$€£]/.test(value);
      const before = text.slice(0, offset), after = text.slice(offset + value.length);
      let formatted: string | null = null;
      if (scaled) {
        const inheritedCurrency = !hasCurrency
          ? /(HK\$|NT\$|[$€£])\s*[\d,.]+(?:\s*(?:trillion|billion|million|thousand|bn|mn|[TBMK]))?\s*(?:[-–—~]|\bto)\s*$/i.exec(before)?.[1]
          : undefined;
        formatted = localizeFinancialLabel(inheritedCurrency ? `${inheritedCurrency}${value}` : value);
      } else {
        const rightRange = /^\s*(?:[-–—~]|to\b)\s*(HK\$|NT\$|[$€£])?\d[\d,]*(?:\.\d+)?\s*(trillion|billion|million|thousand|bn|mn|[TBMK])(?![A-Za-z])/i.exec(after);
        const yearToken = /^(?:19|20)\d{2}$/.test(value);
        const identifierPrefix = /\b(?:FY|Q\d|Item|Rule|Note|Form|Section|Part|Series)\s*$/i.test(before);
        if (rightRange && (hasCurrency || (!rightRange[1] && !yearToken && !identifierPrefix))) {
          formatted = localizeFinancialLabel(`${value} ${rightRange[2]}`);
        } else if (/^\d+M\s+20\d{2}$/.test(value) || hasCurrency) {
          formatted = localizeFinancialLabel(value);
        }
      }
      return literal({ type: "text", value, formatted });
    });
    if (PROTECTED.has(node.tag) || node.tag === "br") return literal({ type: "node", value: node });
    const id = elements.size;
    elements.set(id, node);
    return `{o${id}}${encode(node.children)}{c${id}}`;
  }).join("");
  return { text: encode(nodes), elements, literals };
}

/** A number is one atomic placeholder. The translator never writes inside a data element. */
function localizedNode(original: HtmlNode): HtmlNode {
  const node = structuredClone(original);
  if (node.type !== "element" || node.tag !== "data") return node;
  const attrs = Object.fromEntries(node.attrs);
  const shown = nodeText(node.children).trim();
  const formatted = attrs["data-unit"] && attrs.value !== undefined
    ? localizeBoundFigure(attrs.value, attrs["data-unit"], shown)
    : localizeFinancialLabel(shown);
  if (formatted !== null) node.children = [{ type: "text", text: formatted }];
  return node;
}

function checkBoundFigures(rich: RichText, text: string) {
  const order = (s: string) => tokens(s).filter(token => {
    if (token[1] !== "x") return false;
    const literal = rich.literals.get(Number(token.slice(2, -1)));
    return literal?.type === "node" && literal.value.type === "element" && literal.value.tag === "data";
  });
  const figures = order(rich.text);
  if (!figures.length) return;
  if (figures.join(" ") !== order(text).join(" ")) throw new Error("Keep data figures in their original order");
  const visible = (s: string) => s.normalize("NFKC").replace(/\{[oc]\d+\}/g, "");
  const source = visible(rich.text), target = visible(text);
  const invented = /[零〇一二三四五六七八九十百千两壹贰叁肆伍陆柒捌玖拾佰仟]+(?:万亿|万|亿|兆)?(?:美元|人民币|欧元|港元|英镑|股|个基点|个百分点|%)/u;
  if (invented.test(target) && !invented.test(source)) throw new Error("Do not add amounts outside protected figures");
  for (const token of figures) {
    const context = (s: string) => {
      const at = s.indexOf(token);
      const before = s.slice(0, at).trimEnd();
      const after = s.slice(at + token.length).trimStart();
      const prefix = /[+−$€£¥￥负正]$|(?:USD|EUR|GBP|人民币|美元|负数|百分之)\s*$/i.exec(before)?.[0]
        ?? (before.endsWith("-") && !/\}\s*-$/.test(before) ? "-" : "");
      const suffix = /^(?:[%‰$€£¥￥×]|万|亿|百万|千元|美元|欧元|英镑|人民币|元|倍|个?百分点|个?基点|[KMBT]\b|(?:bps|pp|USD|EUR|GBP|dollars?|million|billion|thousand|trillion)\b)/i.exec(after)?.[0] ?? "";
      const accounting = before.endsWith("(") && after.startsWith(")");
      return { prefix, suffix, accounting };
    };
    const old = context(source), next = context(target);
    const legacy = rich.literals.get(Number(token.slice(2, -1)));
    const looseUnit = legacy?.type === "node" && legacy.value.type === "element" && !legacy.value.attrs.some(([key]) => key === "data-unit");
    const translatedUnit = looseUnit && ((next.suffix === "个百分点" && /(?:pp|points?)\b/i.test(source))
      || (next.suffix === "个基点" && /bps\b/i.test(source)));
    if ((next.prefix && old.prefix !== next.prefix) || (next.suffix && old.suffix !== next.suffix && !translatedUnit)
      || (next.accounting && !old.accounting && !looseUnit)) {
      throw new Error(`Do not add signs, currencies, units or scales to ${token}`);
    }
  }
}

function decodeRich(rich: RichText, text: string, localized: boolean): HtmlNode[] {
  if (localized) checkBoundFigures(rich, text);
  const roots: HtmlNode[] = [];
  const stack: Array<{ id: number; node: ElementNode }> = [];
  const originalParents = new Map<number, number | null>();
  const literalParents = new Map<number, number | null>();
  const originalStack: number[] = [];
  for (const token of tokens(rich.text)) {
    const id = Number(token.slice(2, -1));
    if (token[1] === "o") { originalParents.set(id, originalStack.at(-1) ?? null); originalStack.push(id); }
    else if (token[1] === "c") originalStack.pop();
    else literalParents.set(id, originalStack.at(-1) ?? null);
  }
  const append = (node: HtmlNode) => (stack.at(-1)?.node.children ?? roots).push(node);
  let from = 0;
  for (const match of text.matchAll(TOKEN)) {
    if (match.index > from) append({ type: "text", text: text.slice(from, match.index) });
    const token = match[0], id = Number(token.slice(2, -1));
    if (token[1] === "x") {
      const value = rich.literals.get(id);
      if (!value) throw new Error(`Unknown artifact literal ${token}`);
      if (literalParents.get(id) !== (stack.at(-1)?.id ?? null)) throw new Error(`Artifact figure or literal moved outside its inline element at ${token}`);
      if (value.type === "text") append({ type: "text", text: localized ? value.formatted ?? value.value : value.value });
      else append(localized ? localizedNode(value.value) : structuredClone(value.value));
    } else if (token[1] === "o") {
      const original = rich.elements.get(id);
      if (!original || originalParents.get(id) !== (stack.at(-1)?.id ?? null)) throw new Error(`Artifact inline structure changed at ${token}`);
      const node: ElementNode = { ...original, attrs: original.attrs.map(([key, value]) => [key, value]), children: [] };
      append(node); stack.push({ id, node });
    } else {
      if (stack.at(-1)?.id !== id) throw new Error(`Artifact inline structure changed at ${token}`);
      stack.pop();
    }
    from = match.index + token.length;
  }
  if (from < text.length) append({ type: "text", text: text.slice(from) });
  if (stack.length) throw new Error("Artifact inline element was not closed");
  return roots;
}

function build(sourceDoc: ArtifactDocument, translations?: ReadonlyMap<string, string>): { document: ArtifactDocument; units: ArtifactTranslationUnit[] } {
  const units: ArtifactTranslationUnit[] = [];
  const phrase = (id: string, rich: RichText, context: string): HtmlNode[] => {
    const parts = segments(rich.text);
    const output = parts.map((part, index) => {
      if (!needsTranslation(part, sourceDoc.ticker)) return part;
      const lead = part.match(/^\s*/)?.[0] ?? "", trail = part.match(/\s*$/)?.[0] ?? "";
      const text = part.trim(), unitId = `${id}:${index}`;
      const values: Record<string, string> = {};
      for (const token of tokens(text)) {
        if (token[1] !== "x") continue;
        const literal = rich.literals.get(Number(token.slice(2, -1)))!;
        values[token] = literal.type === "text" ? literal.value : nodeText([literal.value]).trim();
      }
      units.push({ id: unitId, text, context, values });
      if (!translations) return part;
      const target = translations.get(unitId);
      if (target === undefined) throw new Error(`Missing artifact translation ${unitId}`);
      const problems = checkArtifactTranslation(text, target);
      if (problems.length) throw new Error(`${unitId}: ${problems.join("; ")}`);
      return lead + target.trim() + trail;
    }).join("");
    return decodeRich(rich, output, !!translations);
  };
  const plain = (id: string, text: string, context: string) => phrase(id, encodeRich([{ type: "text", text }], sourceDoc.sources.map(s => s.id)), context)
    .map(node => node.type === "text" ? node.text : "").join("");
  const prepareNodes = (nodes: HtmlNode[], id: string, context: string): HtmlNode[] =>
    nodes.map((node, index): HtmlNode => {
      if (node.type === "text") return { ...node };
      const path = `${id}.${index}`;
      if (node.tag === "a") {
        const ref = node.attrs.find(([key]) => key === "data-source")?.[1];
        const source = sourceDoc.sources.find(source => source.id === ref);
        const label = nodeText(node.children).trim();
        if (source && (label === source.id || label.toLowerCase() === `source ${source.id}`.toLowerCase() || (source.id.length >= 8 && label.includes(source.id)))) {
          node = { ...node, children: [{ type: "text", text: source.title }] };
        }
      }
      const attrs: Array<[string, string]> = node.attrs.map(([key, value]) => [key,
        TEXT_ATTRIBUTES.has(key) ? plain(`${path}@${key}`, value, context) : key === "lang" && value === "en" ? "zh-CN" : value]);
      return { ...node, attrs, children: prepareNodes(node.children, path, context) };
    });
  const localizeNodes = (nodes: HtmlNode[], id: string, context: string): HtmlNode[] => {
    const out: HtmlNode[] = [];
    let run: HtmlNode[] = [], runIndex = 0;
    const flush = () => {
      if (!run.length) return;
      out.push(...phrase(`${id}.text${runIndex++}`, encodeRich(run, sourceDoc.sources.map(s => s.id)), context));
      run = [];
    };
    nodes.forEach((node, index) => {
      if (node.type === "text" || INLINE.has(node.tag)) { run.push(node); return; }
      flush();
      out.push({ ...node, children: localizeNodes(node.children, `${id}.${index}`, context) });
    });
    flush();
    return out;
  };
  const result: ArtifactDocument = {
    ...sourceDoc,
    lang: translations ? "zh-CN" : sourceDoc.lang,
    title: plain("document:title", sourceDoc.title, sourceDoc.ticker),
    blocks: sourceDoc.blocks.map(block => {
      const parsed = parseHtml(block.html);
      if (parsed.errors.length) throw new Error(`Cannot translate ${block.id}: ${parsed.errors.join("; ")}`);
      const context = `${sourceDoc.title} — ${block.title}`;
      return { ...block, title: plain(`block:${block.id}:title`, block.title, context), html: serializeHtml(localizeNodes(prepareNodes(parsed.nodes, `block:${block.id}`, context), `block:${block.id}`, context)) };
    }),
    sources: sourceDoc.sources.map(source => ({ ...source, title: plain(`source:${source.id}:title`, source.title, sourceDoc.title) })),
    charts: sourceDoc.charts.map(chart => {
      const chartMap = new Map<string, string>();
      for (const unit of chartTranslationUnits(chart)) chartMap.set(unit.id, plain(unit.id, unit.text, `${sourceDoc.title} — ${chart.title}`));
      return translations ? localizeArtifactChart(chart, chartMap) : chart;
    }),
    ...(sourceDoc.diagrams?.length ? {
      diagrams: sourceDoc.diagrams.map(diagram => {
        const diagramMap = new Map<string, string>();
        for (const unit of diagramTranslationUnits(diagram)) diagramMap.set(unit.id, plain(unit.id, unit.text, `${sourceDoc.title} — ${diagram.title}`));
        return translations ? localizeArtifactDiagram(diagram, diagramMap) : diagram;
      }),
    } : {}),
    ...(sourceDoc.dataProvenance
      ? {
          dataProvenance: Object.fromEntries(
            Object.entries(sourceDoc.dataProvenance).map(([key, entry]) => {
              const label = plain(`prov:${key}:label`, entry.label, sourceDoc.title);
              if (entry.origin === "source") {
                return [
                  key,
                  {
                    ...entry,
                    label,
                    ...(entry.filingLabel ? { filingLabel: plain(`prov:${key}:filingLabel`, entry.filingLabel, sourceDoc.title) } : {}),
                    ...(entry.statement ? { statement: plain(`prov:${key}:statement`, entry.statement, sourceDoc.title) } : {}),
                    ...(entry.period ? { period: plain(`prov:${key}:period`, entry.period, sourceDoc.title) } : {}),
                  },
                ];
              }
              return [
                key,
                {
                  ...entry,
                  label,
                  inputs: entry.inputs.map((inp, idx) => ({
                    ...inp,
                    ...(inp.label ? { label: plain(`prov:${key}:in:${idx}:label`, inp.label, sourceDoc.title) } : {}),
                  })),
                },
              ];
            }),
          ),
        }
      : {}),
  };
  return { document: result, units };
}

/** The same deterministic extraction serves planning and assembly of one frozen source version. */
export function extractArtifactTranslation(sourceDoc: ArtifactDocument): ArtifactTranslationPlan {
  return {
    units: build(sourceDoc).units,
    apply: translations => build(sourceDoc, translations).document,
  };
}
