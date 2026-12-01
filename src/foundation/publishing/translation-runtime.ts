/**
 * Translated publications. Every publication is generated and verified in English;
 * a Spontra Analysis task then translates its reader-facing strings once, string by string, into a table keyed by the English
 * text. The read API applies that table to the English payload, so the page receives the same structure with the
 * prose in the reader's language, and any string not yet translated stays English.
 *
 * One walker decides which strings are prose for both sides: what Spontra Analysis collects for translation is exactly
 * what the read API replaces. Identifiers, figures, filing names and verbatim quotes are never touched.
 * Pure and worker-safe.
 */
import { proseFigures } from "../../lib/findings-runtime.ts";
import type { Locale } from "../../lib/locale.ts";

export type TranslatedResource = "flow" | "explainer" | "tree" | "events" | "filings" | "filing" | "filing-impact" | "valuation" | "artifact";
/** English text → translated text, for one resource of one company in one locale. */
export type TranslationTable = Readonly<Record<string, string>>;

type Rule = {
  /** Keys whose string value (or array of strings) is prose. */
  keys?: ReadonlySet<string>;
  /** With no key list: any string that reads as English prose, outside the skipped keys. */
  prose?: boolean;
  /** Subtrees never read: sources, quotes, identifiers, figures. */
  skip: ReadonlySet<string>;
  /** Objects never read, such as a lens block quoting a filing verbatim. */
  skipWhen?: (value: Record<string, unknown>) => boolean;
};

const set = (...values: string[]) => new Set(values);
const RULES: Record<TranslatedResource, Rule> = {
  // Artifact prose is extracted and reconstructed by the artifact localizer, never by this JSON walker.
  artifact: { keys: set(), skip: set() },
  // The statement's descriptive sentences: what each business is, who buys, how it charges, the basis. Names and figures are data.
  flow: { keys: set("description", "customers", "monetization", "disclosure", "basisLabel"), skip: set("sources", "figures", "name", "products", "lineage", "amount", "revenue", "expenseComponents", "otherComponents", "revenueAdjustments") },
  // Business explanations: summaries, offerings, section titles and items. Business and product names are data.
  explainer: { keys: set("text", "title", "label"), skip: set("sources", "name", "products", "line", "companyName", "model", "fingerprint") },
  // The business mind map: summaries, glosses and revenue models; the anchor is a verbatim filing passage.
  tree: { keys: set("text", "gloss", "label"), skip: set("sources", "anchor", "name", "research", "companyName", "model", "fingerprint") },
  // The valuation: dimension rationales, scenario narratives, the written sections and gap messages; evidence excerpts,
  // facts, figures and identifiers stay as written.
  valuation: {
    // valuation.calc.v4 adds the judgements' rationales (the same key), the management comparison's `explanation` and the consensus note's `reason`;
    // valuation.v15 adds redTeamReview `resolutionSummary` / `why` / `factor`, postmortem `takeaway` (while segment/SOTP/sharePath reuse `rationale`), and stageLayout `headline` / `lead`;
    // gate details, method bases, component sources, stageLayout enums/ids and numeric matrices stay as written.
    keys: set("rationale", "narrative", "summary", "thesis", "expectationsGap", "modelNotes", "nextCheck", "catalysts", "counterEvidence", "nextChecks", "triggers", "invalidation", "gaps", "message", "note", "limitations", "explanation", "reason", "resolutionSummary", "takeaway", "factor", "why", "headline", "lead"),
    skip: set("evidence", "facts", "sourceRefs", "supportingEvidenceIds", "counterEvidenceIds", "excerpt", "distributions", "sensitivities", "yearly", "versionId", "baseInputFingerprint", "evidenceSetHash", "quote", "notes", "label", "sources", "source", "basis", "detail", "anchors", "verification", "implied", "impliedFrontier", "sensitivityGrid", "peerQuality", "qualitySpread", "rowLabels", "colLabels", "steps"),
  },
  // Events: the 8-K summary only; Form 4 footnotes, EDGAR descriptions and exhibits are filing text.
  events: { keys: set("headline", "label", "detail", "analystView"), skip: set("insider", "exhibits", "description", "items") },
  // The filing list: each filing's summary (with its short report and highlights) and topic titles, plus analysis changes/risks/guidance.
  filings: {
    keys: set("headline", "label", "detail", "analystView", "report", "currentStatement", "priorStatement", "statement", "topicKey", "text", "title"),
    skip: set("nodes", "discovery", "reader", "presentation", "publication", "keyMetrics", "dataQuality", "figures", "trends", "financialLens",
      "marketSnapshot", "sourceMaterials", "fiscalPeriod", "earningsGroup", "company", "evidenceIds", "metricDeltas",
      "sources", "topicId", "topicKind", "artifactSubject", "canonicalAccession", "overallSignal", "periodEnd", "updatedAt", "reportText", "status", "signal"),
  },
  // One filing's full report: every English sentence in the summary, highlights, topic title, and analysis, outside quotes, evidence and figures.
  // The financial lens stays English: the reader matches its limitations against English patterns to decide what to show.
  filing: {
    prose: true,
    skip: set("quote", "quotes", "excerpt", "excerpts", "evidence", "evidenceIds", "discovery", "facts", "sourceMaterials", "figures", "trends",
      "financialLens", "keyMetrics", "publication", "latex", "url", "href", "src", "id", "nodeId", "metricKey", "metricKeys", "accessionNumber", "unit", "currency",
      "fiscalPeriod", "earningsGroup", "company", "status", "type", "kind", "version", "form", "path", "filename", "dataQuality",
      "sources", "topicId", "topicKind", "artifactSubject", "canonicalAccession", "overallSignal", "periodEnd", "updatedAt", "reportText", "reportDate", "filingDate", "signal"),
  },
  "filing-impact": {
    keys: set("priorAssumption", "newEvidence", "revisedAssumption", "financialEffect", "valuationEffect", "missingInputs", "counterEvidence", "verification", "window", "label", "limitations", "rationale"),
    skip: set("sources"),
  },
};

const MAX_UNIT = 8000;
const URL_LIKE = /^(?:https?:|\/|www\.)/i;
/** A string the full-report rule treats as prose: at least two English words and no address. */
const readsAsProse = (s: string) => s.length >= 8 && s.length <= MAX_UNIT && !URL_LIKE.test(s) && (s.match(/[A-Za-z]{3,}/g)?.length ?? 0) >= 2 && /\s/.test(s);
/** Words to translate: a template made of placeholders alone (`{value}`), a dash or a figure has none. */
const isText = (s: string, rule: Rule) => /[A-Za-z]/.test(s.replace(/\{(?:value|change|label|period)\}/g, "")) && !/[\u3400-\u9fff]/.test(s) && s.length <= MAX_UNIT && (!rule.prose || readsAsProse(s));

/**
 * Walks a payload and hands every prose string to `visit`; a string `visit` returns replaces it in a copy. The input
 * is never changed, and a payload with nothing to replace comes back as the same object.
 */
function walk(value: unknown, rule: Rule, visit: (text: string) => string | undefined, key: string | null = null): unknown {
  if (typeof value === "string") {
    if (value.length > MAX_UNIT) {
      const parts: string[] = [];
      let start = 0;
      while (start < value.length) {
        let end = Math.min(start + 6000, value.length);
        if (end < value.length) { const boundary = value.lastIndexOf("\n", end); const space = value.lastIndexOf(" ", end); const split = boundary > start ? boundary : space; if (split > start) end = split + 1; }
        const part = value.slice(start, end), text = part.trim();
        const translated = text ? walk(text, rule, visit, key) : text;
        parts.push(typeof translated === "string" && translated !== text ? part.replace(text, () => translated) : part);
        start = end;
      }
      return parts.join("");
    }
    if (key == null || (rule.keys ? !rule.keys.has(key) : false) || !isText(value, rule)) return value;
    return visit(value) ?? value;
  }
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map(item => { const next = walk(item, rule, visit, key); if (next !== item) changed = true; return next; });
    return changed ? out : value;
  }
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    if (rule.skipWhen?.(object)) return value;
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(object)) {
      const next = rule.skip.has(k) ? v : walk(v, rule, visit, k);
      if (next !== v) changed = true;
      out[k] = next;
    }
    return changed ? out : value;
  }
  return value;
}

/** The English prose of a payload, each string once, in reading order. */
export function collectProse(resource: TranslatedResource, payload: unknown): string[] {
  const out = new Set<string>();
  walk(payload, RULES[resource], text => { out.add(text); return undefined; });
  return [...out];
}

/** The payload with every translated string replaced; untranslated strings, and everything that is not prose, as they were. */
export function localize<T>(resource: TranslatedResource, payload: T, table: TranslationTable | null | undefined): T {
  if (!table || !Object.keys(table).length) return payload;
  return walk(payload, RULES[resource], text => table[text]) as T;
}

const CJK = /[㐀-鿿豈-﫿]/;
/** The language a piece of generated text is in, for its `lang` attribute: Chinese once it carries Chinese characters. */
export const langOf = (text: string | null | undefined): Locale => text && CJK.test(text) ? "zh-CN" : "en";

const PLACEHOLDER = /\{(?:value|change|label|period)\}/g;
const placeholders = (s: string) => (s.match(PLACEHOLDER) ?? []).sort().join(",");
/** The outline of a multi-line text: headings, list items, table rows, display maths and blank lines, in order. */
const outline = (s: string) => s.split("\n").map(line => {
  const t = line.trim();
  return !t ? "" : /^#{1,6}\s/.test(t) ? t.match(/^#+/)![0] : /^[-*+]\s|^\d+\.\s/.test(t) ? "li" : t.startsWith("|") ? "tr" : t.startsWith("$$") ? "math" : "p";
}).join("/").replace(/(?:p\/)+p/g, "p");
/** A word for comparison: lower case, without a possessive or a plural s, so "Oracle's" and "CEOs" match "Oracle" and "CEO". */
const stem = (w: string) => w.toLowerCase().replace(/['’]s$/, "").replace(/(?<=[a-z]{3})s$/, "");
const latinWords = (s: string) => (s.match(/[A-Za-z][A-Za-z'’-]{2,}/g) ?? []).map(stem);
/** Abbreviations Chinese financial writing keeps in Latin letters even where the English spelled the term out. */
const STANDARD_TERMS = new Set(["rpo", "gaap", "non-gaap", "gpu", "cpu", "ai", "ceo", "cfo", "cto", "coo", "eps", "sec", "espp", "ssd", "hdd", "dimm", "saa", "iaa", "paa", "saas", "iaas", "paas", "capex", "ebitda", "fcf", "ttm", "arr", "api", "cdn", "it", "pc", "esg", "ipo", "m&a", "etf", "usd", "eur"]);
const WORD_NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, half: 0.5 };
type Figure = { value: number; tolerance: number; raw: string; scaled: boolean; word?: true };
const figures = (s: string): Figure[] => [...proseFigures(s), ...(s.toLowerCase().match(/\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/g) ?? []).map(w => ({ value: WORD_NUMBERS[w]!, tolerance: 0, raw: String(WORD_NUMBERS[w]), scaled: false, word: true as const }))];
/** "one" is often a pronoun ("not an ordinary one") that Chinese writes without a numeral: its absence is never a missing figure, though a 1 the translation writes still has it to account for. */
const optionalWord = (f: Figure) => f.word === true && f.value === 1;
/** How Chinese writes a number the English spelled as a word: "four quarters" is 四个季度, "one-off" 一次性, "twelve months" 十二个月. */
const ZH_NUMERALS: Record<number, string[]> = { 0.5: ["半"], 1: ["一", "单"], 2: ["二", "两", "双"], 3: ["三"], 4: ["四"], 5: ["五"], 6: ["六"], 7: ["七"], 8: ["八"], 9: ["九"], 10: ["十"], 11: ["十一"], 12: ["十二"] };
const same = (a: Figure, b: Figure) => Math.abs(a.value - b.value) <= Math.max(a.tolerance, b.tolerance, Math.abs(a.value) * 0.005) + 1e-9;
/**
 * A figure is accounted for by an equal figure on the other side, or, for a plain number with no unit of amount,
 * by its digits written there as they are (第 82 条, 第 13 至 36 个月). An amount must match by value: 28.5亿 is not $28.5 billion.
 */
const accounted = (f: Figure, other: Figure[], otherText: string) => other.some(o => same(f, o))
  // A number the English spelled as a word may be written as a Chinese numeral.
  || (f.word === true && (ZH_NUMERALS[f.value] ?? []).some(n => otherText.includes(n)))
  // i18n-allow: regular expression
  || (!f.scaled && new RegExp(`(?<![\\d.])${f.raw.replace(".", "\\.")}(?![\\d.]|\\s?(?:万亿|亿|万|billion|million|thousand|trillion|bn|mn|[BMKT]\\b))`).test(otherText.replace(/,/g, "")));

/** The translator's spacing, made to match the interface: no space between a figure and the unit after it (0.21个百分点, 28.5亿美元). */
export function normalizeTranslation(text: string): string {
  return text.trim().replace(/(\d)\s+(?=个百分点|万亿|亿|万|倍|美元|欧元|日元|英镑|元|股)/g, "$1");
}

/**
 * Why a translation cannot stand for its English source, or nothing when it can: every figure still there with the
 * same value (units read through), the template placeholders and markdown outline unchanged, Chinese actually
 * written, and no English added beyond the source's own names and the standard abbreviations.
 */
export function checkTranslation(source: string, target: string): string[] {
  const problems: string[] = [];
  if (!target.trim()) return ["empty"];
  if (placeholders(source) !== placeholders(target)) problems.push("placeholders changed");
  const from = figures(source), to = figures(target);
  const missing = from.filter(f => !optionalWord(f) && !accounted(f, to, target)), added = proseFigures(target).filter(f => !accounted(f, from, source));
  if (missing.length) problems.push(`figures missing: ${missing.map(f => f.raw).join(", ")}`);
  if (added.length) problems.push(`figures added: ${added.map(f => f.raw).join(", ")}`);
  if (source.includes("\n") && outline(source) !== outline(target)) problems.push("markdown outline changed");
  const words = latinWords(source);
  if (words.length >= 2 && !CJK.test(target)) problems.push("not translated");
  const kept = new Set(words.flatMap(word => [word, ...word.split("-")])), foreign = latinWords(target).filter(w => !kept.has(w) && !STANDARD_TERMS.has(w));
  if (foreign.length) problems.push(`English not in the source: ${[...new Set(foreign)].slice(0, 5).join(", ")}`);
  if (/[!！]/.test(target) && !/!/.test(source)) problems.push("exclamation mark");
  if (target.length > source.length * 1.5 + 40) problems.push("longer than the source allows");
  return problems;
}
