import { passageAt, type EvidenceEntry, type SourceDocument } from "./evidence.ts";

// Accept inline links (including angle-bracket URLs and optional quoted titles).
// Reject unparsed URLs instead of treating a URL component as an internal evidence ID.
const inline = /\[([^\[\]\n]*)\]\((?:<([^<>\s]+)>|((?:[^()\s<>]|\([^()\s]*\))+))(?:\s+(?:"[^"]*"|'[^']*'))?\)/g;
const naked = /<(https?:\/\/[^<>\s]+)>|(https?:\/\/[^\s<>"（），。；：、！？【】「」“”]+)/gi;
const stripLinks = (text: string) => text.replace(inline, "").replace(naked, "");
function bodyOf(url: string) {
  const [body] = url.split("#");
  if (!body?.includes("?")) return body ?? "";
  const at = body.indexOf("?");
  const query = body.slice(at + 1).split("&").filter(item =>
    !/^(?:utm_(?:source|medium|campaign|content|term|id)|gclid|fbclid)=/i.test(item));
  return body.slice(0, at) + (query.length ? "?" + query.join("&") : "");
}

/** Only actual document bodies or supplied excerpts can satisfy a citation. */
export function createLinkedSourceMatcher(docs: SourceDocument[]) {
  const candidates = docs.filter((d) => /\S/.test(d.text));
  return (text: string) => matchLinkedSources(text, candidates);
}

export function linkedSources(text: string, docs: SourceDocument[]) {
  return createLinkedSourceMatcher(docs)(text);
}

function matchLinkedSources(text: string, candidates: SourceDocument[]) {
  const links = new Set<string>();
  const plain = text
    .replace(inline, (_m, _label, angle, bare) => {
      links.add(bodyOf(angle ?? bare));
      return "";
    })
    .replace(naked, (_m, angle, bare) => {
      links.add(bodyOf(angle ?? bare.replace(/[.,;!?\])]+$/, "")));
      return "";
    });
  if (/https?:\/\/|\]\(|\]\[[^\]]*\]|^\s*\[[^\]]+\]:\s+/i.test(plain)) return null;
  const tokens = new Set(plain.split(/[^A-Za-z0-9_-]+/));
  const sources = new Map<string, { id: string; url?: string; finalUrl?: string }>();
  for (const url of links) {
    const all = candidates.filter((d) => (d.url && bodyOf(d.url) === url) || (d.finalUrl && bodyOf(d.finalUrl) === url));
    if (!all.length) return null;
    const named = all.filter((d) => tokens.has(d.id));
    for (const d of named.length ? named : all) {
      sources.set(d.id, d.finalUrl ? { id: d.id, url: d.url, finalUrl: d.finalUrl } : { id: d.id, url: d.url });
    }
  }
  for (const d of candidates) {
    if (tokens.has(d.id) && !sources.has(d.id)) {
      sources.set(d.id, d.finalUrl ? { id: d.id, url: d.url, finalUrl: d.finalUrl } : { id: d.id, url: d.url });
    }
  }
  for (const token of tokens)
    if (/^(?:ref-\d+|call-\d{4}-\d{2}-\d{2}|w[a-f\d]{16}|sec-\d[\d-]+)$/.test(token) && !sources.has(token))
      return null;
  return [...sources.values()];
}

export const reportLines = (body: string) =>
  body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
const plainText = (s: string) => s.replace(inline, "$1").replace(/[*_`]/g, "");
const normalize = (s: string) => plainText(s).replace(/\s/g, "");

export type Check = { id: number; line: number; sourceIds: string[]; quote?: string; claim?: string; scope?: string };

function bindChecks(body: string, docs: SourceDocument[], entries: EvidenceEntry[]) {
  const raw = reportLines(body);
  const matchSources = createLinkedSourceMatcher(docs);
  const checks: Check[] = [];
  const missing: number[] = [];
  const prose: string[] = [];
  const lines = raw.map((text, i) => `[${i + 1}] ${text}`);
  const add = (check: Omit<Check, "id">) => checks.push({ id: checks.length + 1, ...check });
  let bibliography = false;
  let fence = "";
  let previous: string[] | undefined;
  for (const [i, text] of raw.entries()) {
    const preceding = previous;
    previous = undefined;
    if (/^(?:```|~~~)/.test(text)) {
      fence = fence === text.slice(0, 3) ? "" : fence || text.slice(0, 3);
      continue;
    }
    if (fence) continue;
    if (/^##\s+/.test(text)) bibliography = text.includes("参考资料");
    const sources = matchSources(text);
    if (!sources) {
      missing.push(i + 1);
      continue;
    }
    // Show where each citation actually occurs, even in a paragraph using several sources.
    const marker = (url: string) =>
      "〔" +
      sources
        .filter((s) => (s.url && bodyOf(s.url) === bodyOf(url)) || (s.finalUrl && bodyOf(s.finalUrl) === bodyOf(url)))
        .map((s) => s.id)
        .join(",") +
      "〕";
    const annotated = text
      .replace(inline, (_m, label, angle, bare) => label + marker(angle ?? bare))
      .replace(naked, (_m, angle, bare) => marker(angle ?? bare.replace(/[.,;!?\])]+$/, "")));
    lines[i] = `[${i + 1}] ${annotated}`;
    if (bibliography || /^#{1,6}\s+/.test(text)) continue;
    const assertion = stripLinks(text).replace(/(?:ref-\d+|call-\d{4}-\d{2}-\d{2}|w[a-f\d]{16}|sec-\d[\d-]+)/g, "");
    if (!/[\p{L}\p{N}]/u.test(assertion)) continue;
    prose[i] = normalize(assertion);
    const groups = new Map<string, string[]>();
    for (const s of sources) {
      const key = s.url?.split("#")[0] ?? s.id;
      groups.set(key, [...(groups.get(key) ?? []), s.id]);
    }
    // A shorthand reference may point only to one source in the immediately
    // preceding paragraph. Never cross a heading, a fence or multiple sources.
    const shorthand = /[（(【[]\s*(?:来源[：:]?\s*)?(?:同上|同前|见上文|ibid\.?)\s*[）)】\]]/i;
    if (shorthand.test(assertion) && !groups.size) {
      if (!preceding) {
        missing.push(i + 1);
        continue;
      }
      lines[i] = lines[i]!.replace(shorthand, (label) => label + "〔" + preceding.join(",") + "〕");
      groups.set("previous", preceding);
    }
    if (groups.size === 1) previous = groups.values().next().value;
    for (const sourceIds of groups.values()) add({ line: i + 1, sourceIds });
  }
  const byId = new Map(docs.map((doc) => [doc.id, doc]));
  const located: EvidenceEntry[] = [];
  for (const e of entries) {
    const doc = byId.get(e.sourceId);
    if (!doc || !passageAt(doc, e)) continue;
    located.push(e);
    const claim = normalize(e.claim);
    const line = prose.findIndex((s) => claim.length >= 4 && s?.includes(claim)) + 1;
    add({ line, sourceIds: [e.sourceId], quote: e.quote, claim: e.claim, scope: e.scope });
  }
  return { raw, checks, missing, located, lines };
}

// Locate relevant parts of long pages without treating the author's words as evidence.
function matchingPassages(text: string, claims: string) {
  const terms = (value: string) => value.match(/[a-z][a-z0-9-]{2,}|\d[\d,]*(?:\.\d+)?%?/gi) ?? [];
  const tokens = new Set(terms(claims.toLowerCase().replace(/(?:call|sec|ref)-[\d-]+|w[a-f\d]{16}/g, ""))
    .filter(s => !/^20\d\d$|^\d{1,2}$/.test(s)));
  if (!tokens.size || text.length <= 1000) return [];
  const matches = [];
  for (let start = 0; start < text.length; start += 500) {
    const words = terms(text.slice(start, start + 500).toLowerCase());
    const score = new Set(words.filter(w => tokens.has(w))).size;
    if (score) matches.push({ start, score });
  }
  return matches.sort((a, b) => b.score - a.score).slice(0, 3);
}

// Merge overlapping windows before slicing. Every located quotation keeps its own context.
function sourceView(doc: SourceDocument, located: EvidenceEntry[], prefix: number, radius: number,
  matches: ReturnType<typeof matchingPassages> = []) {
  const ranges = located
    .filter((e) => e.sourceId === doc.id)
    .map((e) => ({
      start: Math.max(0, e.offset - radius),
      end: Math.min(doc.text.length, e.offset + e.quote.length + radius),
    }))
    .concat(matches.slice(0, prefix >= 1000 ? 3 : prefix >= 500 ? 1 : 0).map(({ start }) => ({
      start: Math.max(0, start - radius),
      end: Math.min(doc.text.length, start + 500 + radius),
    })))
    .sort((a, b) => a.start - b.start);
  const merged = [{ start: 0, end: Math.min(doc.text.length, prefix) }];
  for (const range of ranges) {
    const last = merged.at(-1)!;
    if (range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push(range);
  }
  const parts = merged.map(({ start, end }) => {
    if (start && /[\uDC00-\uDFFF]/.test(doc.text[start]!)) start--;
    if (end && /[\uD800-\uDBFF]/.test(doc.text[end - 1]!)) end++;
    return { start, text: doc.text.slice(start, end) };
  });
  return {
    id: doc.id,
    title: doc.title.slice(0, 160),
    date: doc.date,
    excerpt: parts[0]!.text,
    passages: parts.slice(1),
  };
}

/** Bind actual prose to the sources cited there. A bibliography cannot attest to an assertion. */
export function reviewInput(body: string, docs: SourceDocument[], entries: EvidenceEntry[]) {
  const { lines, checks, missing, located, raw } = bindChecks(body, docs, entries);
  const requiredIds = new Set(checks.flatMap((c) => c.sourceIds));
  const selected = docs.filter((d) => requiredIds.has(d.id));
  const extra = docs.filter((d) => !requiredIds.has(d.id)).slice(0, Math.max(0, 24 - selected.length));
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
  const budget = 104_000 - bytes({ lines, checks, missing });
  const matches = selected.map(doc => matchingPassages(doc.text, checks
    .filter(c => c.line && c.sourceIds.includes(doc.id))
    .map(c => plainText(raw[c.line - 1]!)).join("\n")));
  const excerpts = (prefix: number, radius: number) =>
    selected.map((doc, i) => sourceView(doc, located, prefix, radius, matches[i]));
  let sources = excerpts(1000, 160);
  for (const [prefix, radius] of [
    [500, 160],
    [200, 96],
    [100, 48],
  ] as const) {
    if (bytes(sources) <= budget) break;
    sources = excerpts(prefix, radius);
  }
  let remaining = budget - bytes(sources);
  for (const doc of extra) {
    if (remaining <= 0) break;
    const view = sourceView(doc, [], 1000, 160);
    const size = bytes(view) + 1;
    if (size > remaining) continue;
    remaining -= size;
    sources.push(view);
  }
  return { lines, checks, sources, missing };
}

export function citationIssue(body: string, docs: SourceDocument[], entries: EvidenceEntry[]) {
  const { raw, missing, checks } = bindChecks(body, docs, entries);
  if (missing.length) {
    const match = createLinkedSourceMatcher(docs);
    const problems = missing.map(n => {
      const line = raw[n - 1]!;
      const unknown = [...line.matchAll(inline)].filter(m => !match(m[0])).map(m => m[0]);
      return "第" + n + "个非空行 " + (unknown.length ? unknown.join(" ") : line).slice(0, 260);
    });
    return (
      "部分引用未能匹配已读材料。请核对实际读取的网页链接或本地材料 ID（如 ref-1、call-YYYY-MM-DD、financials、sec-...），按实际来源改成【sourceId】或原始链接。删除无依据的断言和失效链接。“同上”若有歧义，请补全引用。\n" +
      problems.join("\n").slice(0, 4000)
    );
  }
  if (!checks.some((c) => c.line > 0))
    return "正文缺少与事实直接相连的已读来源。请在关键句附近附已读链接或本地材料 ID，不能只在末尾列目录。";
  return null;
}
