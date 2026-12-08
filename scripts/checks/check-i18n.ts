/**
 * Offline translation check for shared UI/runtime/preview tables: no network, no API, no translation service.
 *
 *  1. Tables   Every messages()/labels() table is loaded through Vite's SSR loader and each Chinese entry is checked
 *              against its English one: present, actually translated, same interpolated arguments, glossary terms.
 *  2. Literals Every Chinese string literal in site, web package and shared runtime code is checked for leftover
 *              English words, half-width punctuation and missing spaces between Chinese and Latin text.
 *  3. Numbers  The locale number forms (amounts, shares, points, multiples, periods) are pinned in both languages.
 *
 * Run: npm run check:i18n. It runs before every build, so a missing or broken translation fails the deploy.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import ts from "typescript";
import { GLOSSARY_ZH } from "../../src/lib/glossary.ts";
import { createLogger, createServer, type ViteDevServer } from "vite";

const ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const SCOPE = [
  "web/preview",
  "web/shared",
  "src/lib/locale.ts",
  "src/foundation/publishing/artifact-runtime/localization.ts",
  "src/foundation/publishing/artifact-runtime/chart-localization.ts",
  "src/foundation/publishing/translation-runtime.ts",
  "src/foundation/publishing/lens/format.ts",
  "src/interface/support/filing-period-label.ts",
  "src/interface/support/sec-metric-format.ts",
];

const CJK = /[㐀-鿿豈-﫿]/;
/** Latin words a Chinese label may carry: filing vocabulary, accounting abbreviations, product names, key caps. */
const LATIN_TERMS = new Set([
  "SEC", "XBRL", "EDGAR", "GAAP", "Non-GAAP", "Form", "Item", "Reg", "FD", "RPO", "EPS", "PEG", "EV", "EBITDA", "EV/EBITDA",
  "Cookie", "IP", "DNT", "GPC",
  "TTM", "AI", "ID", "EN", "Esc", "esc", "Business", "View", "USD", "K", "Q",
  // Return and valuation ratios Chinese finance writing names by their abbreviation.
  "ROE", "ROA", "ROIC", "NOPAT", "P/E", "P/S", "P/B", "AFFO", "WACC",
  // Industry abbreviations Chinese finance writing keeps in Latin letters.
  "IaaS", "PaaS", "SaaS", "GPU", "CPU", "CDN", "PC", "IT", "AI",
]);
const LATIN_PATTERNS = [/^Q[1-4]$/, /^\d{1,2}-[A-Z]$/, /^10b5-1$/, /^EV\/$/];
const latinWords = (text: string) => (text.match(/[A-Za-z0-9][A-Za-z0-9./-]*/g) ?? []).filter(w => /[A-Za-z]/.test(w));
const unexpectedLatin = (text: string) => latinWords(text).filter(w => !LATIN_TERMS.has(w) && !LATIN_PATTERNS.some(p => p.test(w)));

/** Typography rules for a piece of Chinese text that the code itself wrote (interpolations removed). */
function typography(text: string): string[] {
  const issues: string[] = [];
  if (/[!！]/.test(text)) issues.push("exclamation mark");
  if (/\.\.\./.test(text)) issues.push('"..." instead of "…"');
  if (new RegExp(`${CJK.source}[,;:?()]|[,;:?(](?=${CJK.source})|\\)(?=${CJK.source})`).test(text)) issues.push("half-width punctuation next to Chinese");
  if (new RegExp(`${CJK.source}[A-Za-z]|[A-Za-z]${CJK.source}`).test(text)) issues.push("no space between Chinese and Latin text");
  const latin = unexpectedLatin(text);
  if (latin.length) issues.push(`English left in Chinese: ${latin.join(", ")}`);
  return issues;
}

async function sourceFiles(): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string) {
    for (const entry of await readdir(join(ROOT, dir), { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== "node_modules" && entry.name !== "dist") await walk(path); }
      else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(path);
    }
  }
  for (const target of SCOPE) {
    const info = await stat(join(ROOT, target)).catch(() => null);
    if (!info) continue;
    if (info.isDirectory()) await walk(target);
    else out.push(target);
  }
  return out.sort();
}

/* ---------- 2. Chinese literals ---------- */

async function checkLiterals(files: string[]): Promise<string[]> {
  const problems: string[] = [];
  for (const file of files) {
    const source = await readFile(join(ROOT, file), "utf8");
    if (!CJK.test(source)) continue;
    const lines = source.split("\n");
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const visit = (node: ts.Node) => {
      // String.raw builds regular expressions, not copy a reader sees.
      if (ts.isTaggedTemplateExpression(node) && node.tag.getText(ast) === "String.raw") return;
      let text: string | null = null;
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) text = node.text;
      else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) text = node.text;
      else if (ts.isJsxText(node)) text = node.text;
      if (text && CJK.test(text)) {
        const line = ast.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        // A literal may keep English it quotes from a filing when the line above says why: `// i18n-allow: <reason>`.
        if (/i18n-allow:\s*\S/.test(lines[line - 2] ?? "") || /i18n-allow:\s*\S/.test(lines[line - 1] ?? "")) { ts.forEachChild(node, visit); return; }
        for (const issue of typography(text)) problems.push(`${file}:${line}  ${issue}  «${text.trim().slice(0, 60)}»`);
      }
      ts.forEachChild(node, visit);
    };
    visit(ast);
  }
  return problems;
}

/** Words in CSS `content:` reach the reader without passing through any table, so they are not allowed at all. */
async function checkStyles(): Promise<string[]> {
  const problems: string[] = [];
  async function walk(dir: string) {
    for (const entry of await readdir(join(ROOT, dir), { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== "node_modules" && entry.name !== "dist") await walk(path); continue; }
      if (!entry.name.endsWith(".css")) continue;
      const lines = (await readFile(join(ROOT, path), "utf8")).split("\n");
      lines.forEach((line, i) => { for (const m of line.matchAll(/content:\s*(["'])(.*?)\1/g)) if (/[A-Za-z]{2,}|[\u3400-\u9fff]/.test(m[2]!)) problems.push(`${path}:${i + 1}  text in CSS content «${m[2]}»; render it from a messages() table`); });
    }
  }
  for (const dir of ["web/preview", "web/shared"]) await walk(dir);
  return problems;
}

/* ---------- 1. Tables ---------- */

type Table = { kind: "messages" | "labels"; origin: string; en: Record<string, unknown>; zh: Record<string, unknown> };

/**
 * An argument that records where it lands: it prints as ⟦i⟧ (or ⟦i.key⟧ for a field), answers string methods on
 * that token and number methods on 7, so a message can be called without knowing its argument types.
 */
function probe(path: string): unknown {
  const token = `⟦${path}⟧`;
  return new Proxy(function () {}, {
    get(_, prop) {
      if (prop === Symbol.toPrimitive) return (hint: string) => hint === "number" ? 7 : token;
      if (prop === "toString" || prop === "valueOf") return () => token;
      if (typeof prop === "symbol") return undefined;
      if (prop in Number.prototype && !(prop in String.prototype)) return (...a: unknown[]) => (Number.prototype as unknown as Record<string, (...x: unknown[]) => unknown>)[prop].apply(7, a);
      if (prop in String.prototype) {
        const value = (String.prototype as unknown as Record<string, unknown>)[prop];
        return typeof value === "function" ? (...a: unknown[]) => (value as (...x: unknown[]) => unknown).apply(token, a) : token.length;
      }
      return probe(`${path}.${prop}`);
    },
  });
}
const call = (fn: (...a: unknown[]) => unknown) => {
  const args = Array.from({ length: Math.max(fn.length, 1) }, (_, i) => probe(String(i)));
  try { return String(fn(...args)); } catch { return null; }
};
const slots = (text: string) => new Set([...text.matchAll(/⟦(\d+)/g)].map(m => m[1]));
const literalOf = (text: string) => text.replace(/⟦[^⟧]*⟧/g, " ").replace(/\s+/g, " ").trim();

// Short standalone labels have a fixed meaning. Longer sentences keep the contextual rules below.
const LABELS_ZH = new Map<string, string>([
  ...GLOSSARY_ZH,
  ["findings", "要点"], ["risk", "风险"], ["strength", "优势"],
  ["shift", "变化"], ["watch", "跟踪"], ["severity", "严重度"],
  ["watch outcome", "跟踪结果"], ["walk through", "逐条浏览"], ["business revenue", "业务营收"],
  ["non-operating income (expense)", "营业外收支"], ["other income", "其他收益"], ["eliminations", "抵销"],
  ["profit", "利润"], ["capex", "资本开支"], ["debt issued", "新增借款"],
  ["debt repaid", "偿还债务"], ["equity issued", "股权融资"], ["cash", "现金"],
  ["total assets", "总资产"], ["equity", "股东权益"], ["debt", "债务"],
  ["retained earnings", "留存收益"], ["intangibles", "无形资产"], ["receivables", "应收账款"],
  ["inventory", "存货"], ["raised", "上调"], ["lowered", "下调"],
  ["reaffirmed", "重申"], ["narrowed", "收窄"], ["widened", "放宽"],
  ["initiated", "首次给出"], ["yoy", "同比"], ["qoq", "环比"],
  ["report", "财报"], ["filing", "文件"], ["exhibits", "附件"],
  ["events", "事件"], ["earnings", "业绩"], ["leadership change", "管理层变动"],
  ["insider trade", "内部人交易"], ["deal", "并购交易"], ["financing", "融资"],
  ["buybacks & dividends", "回购与分红"], ["shareholder vote", "股东投票"], ["legal & regulatory", "法律与监管"],
  ["other", "其他"], ["sale", "卖出"], ["purchase", "买入"],
  ["exercise", "行权"], ["analyst view", "分析观点"], ["loading", "加载中"],
  ["load failed", "加载失败"], ["retry", "重试"], ["show all", "显示全部"],
  ["close", "关闭"], ["search companies", "搜索公司"], ["ticker", "股票代码"],
  ["recently viewed", "最近查看"], ["revenue model", "收入模式"], ["subscription", "订阅"],
  ["usage-based", "按用量计费"], ["license", "授权许可"], ["transaction fees", "交易费"],
  ["advertising", "广告"], ["hardware sales", "硬件销售"], ["service fees", "服务费"],
]);

const GLOSSARY: Array<[RegExp, string]> = [
  [/\bgross margin\b/i, "毛利率"], [/\boperating margin\b/i, "营业利润率"], [/\bnet margin\b/i, "净利率"],
  [/\bgross profit\b/i, "毛利"], [/\boperating income\b/i, "营业利润"], [/\bnet income\b/i, "净利润"],
  [/\bcost of revenue\b/i, "营业成本"], [/\bfree cash flow\b/i, "自由现金流"], [/\boperating cash flow\b/i, "经营现金流"],
  [/\b(capex|capital expenditures?)\b/i, "资本开支"], [/\bguidance\b/i, "指引"], [/\bYoY\b/, "同比"], [/\bQoQ\b/, "环比"],
  [/\bfindings?\b/i, "要点"], [/\bbalance sheet\b/i, "资产负债表"], [/\bnot disclosed\b/i, "未披露"], [/\bseverity\b/i, "严重度"],
  [/(?<!cost of )\brevenue\b(?! model)/i, "营收"], [/\brevenue model\b/i, "收入模式"], [/\bbuybacks?\b/i, "回购"], [/\bdividends?\b/i, "分红"],
  [/\beliminations?\b/i, "抵销"], [/\bresearch and development\b|\bR&D\b/i, "研发"], [/\binsiders?\b/i, "内部人"],
];
/** Entries whose Chinese deliberately leaves out an argument the English prints, with the reason. */
const DROPPED_ARGUMENTS: Record<string, string> = {
  "trend-model.ts expected": "the direction (up/down/flat) is printed as 上升/下降/持平 rather than as the raw value",
};
/** Labels written in the language they switch to, so they read the same in both tables. */
const OTHER_LANGUAGE = new Set<string>();
/** Entries the glossary rule should not apply to, with the reason. */
const GLOSSARY_EXEMPT: Record<string, string> = {};

function checkTables(tables: Table[]): { problems: string[]; variants: string[] } {
  const problems: string[] = [];
  const byEnglish = new Map<string, Set<string>>();
  for (const t of tables) {
    const file = t.origin.match(/([^/]+\.(?:tsx?|mjs))/)?.[1] ?? t.origin;
    for (const key of Object.keys(t.en)) {
      const where = `${file} ${key}`;
      if (OTHER_LANGUAGE.has(where)) continue;
      const e = t.en[key], z = t.zh[key];
      if (typeof e !== typeof z) { problems.push(`${where}  English is a ${typeof e}, Chinese a ${typeof z}`); continue; }
      let en: string, zh: string;
      if (typeof e === "function") {
        const a = call(e as (...x: unknown[]) => unknown), b = call(z as (...x: unknown[]) => unknown);
        if (a == null || b == null) { problems.push(`${where}  could not be called with probe arguments`); continue; }
        const missing = [...slots(a)].filter(s => !slots(b).has(s)), extra = [...slots(b)].filter(s => !slots(a).has(s));
        if ((missing.length || extra.length) && !DROPPED_ARGUMENTS[where]) problems.push(`${where}  arguments differ: English prints ${[...slots(a)].join(",") || "none"}, Chinese ${[...slots(b)].join(",") || "none"}`);
        en = literalOf(a); zh = literalOf(b);
      } else {
        en = String(e); zh = String(z);
        if (en && zh) byEnglish.set(en, (byEnglish.get(en) ?? new Set()).add(zh));
      }
      if (en && !zh && !DROPPED_ARGUMENTS[where]) { problems.push(`${where}  Chinese is empty`); continue; }
      if (unexpectedLatin(en).length && zh === en) problems.push(`${where}  not translated: «${en}»`);
      // A Chinese entry made of punctuation alone (a separator) has no Chinese to sit next to, so check it directly.
      if (!CJK.test(zh) && /[,;:?](?!\d)/.test(zh) && zh !== en.replace(/[,;:?]/g, "")) problems.push(`${where}  half-width punctuation in a Chinese separator  «${zh}»`);
      for (const issue of typography(zh)) problems.push(`${where}  ${issue}  «${zh}»`);
      const label = LABELS_ZH.get(en.trim().toLowerCase());
      if (label && zh !== label) problems.push(`${where}  label: «${en}» should use ${label}, got «${zh}»`);
      if (!label && !GLOSSARY_EXEMPT[where]) for (const [term, required] of GLOSSARY)
        if (term.test(en) && !zh.includes(required) && !(required === "营收" && /收入|营业额/.test(zh))) problems.push(`${where}  glossary: «${en}» should use ${required}, got «${zh}»`);
    }
  }
  const variants = [...byEnglish].filter(([, zh]) => zh.size > 1).map(([en, zh]) => `«${en}» → ${[...zh].map(z => `«${z}»`).join(" / ")}`);
  return { problems, variants };
}

/* ---------- 3. Number forms ---------- */

type LocaleModule = typeof import("../../src/lib/locale.ts");
type LensFormat = typeof import("../../src/foundation/publishing/lens/format.ts");

function checkNumbers(l: LocaleModule, f: LensFormat): string[] {
  const cases: Array<[string, string, string]> = [
    ["compactMoney 75.7B en", l.compactMoney(75.7e9, "USD"), "$75.7B"],
    ["compactMoney 75.7B zh", l.compactMoney(75.7e9, "USD", "zh-CN"), "757亿美元"],
    ["compactMoney −28.7B zh", l.compactMoney(-28.7e9, "USD", "zh-CN"), "−287亿美元"],
    ["compactMoney 350M zh", l.compactMoney(350e6, "USD", "zh-CN"), "3.50亿美元"],
    ["compactMoney 1.2T zh", l.compactMoney(1.2e12, "USD", "zh-CN"), "1.20万亿美元"],
    ["compactMoney 50M zh", l.compactMoney(50e6, "USD", "zh-CN"), "5000万美元"],
    ["compactMoney EUR zh", l.compactMoney(4.2e9, "EUR", "zh-CN"), "42.0亿欧元"],
    ["compactMoney SEK en", l.compactMoney(4.2e9, "SEK"), "4.2B SEK"],
    ["compactShares en", l.compactShares(1_234_567), "1.23M shares"],
    ["compactShares zh", l.compactShares(1_234_567, "zh-CN"), "123万股"],
    ["points zh", l.points(1.5, "zh-CN"), "+1.5个百分点"],
    ["points en", l.points(-1.5), "−1.5 pp"],
    ["multiple zh", l.multiple("2.60", "zh-CN"), "2.60倍"],
    ["perShare zh", l.perShare(1.24, "USD", "zh-CN"), "1.24美元"],
    ["fiscalYearTo zh", l.fiscalYearTo("2026-08-31", "zh-CN"), "截至 2026.08 财年"],
    ["fiscalYearTo en", l.fiscalYearTo("2026-08-31"), "FY to 2026.08"],
    ["lens periodLabel zh", f.periodLabel("2026-08-31", "fiscal_year", "zh-CN"), "截至 2026.08 财年"],
    ["compactMoney −28.7B en", l.compactMoney(-28.7e9, "USD"), "−$28.7B"],
    ["lens formatDelta zh", f.formatDelta(1.5, "percent", undefined, "zh-CN"), "+1.5个百分点"],
    ["lens formatDelta en unchanged", f.formatDelta(1.5, "percent"), "+1.5 pp"],
    ["range zh shares the unit", l.range("76.0亿美元", "78.0亿美元", "zh-CN"), "76.0–78.0亿美元"],
    ["range zh keeps mixed units", l.range("5000万美元", "1.20亿美元", "zh-CN"), "5000万美元–1.20亿美元"],
    ["range en unchanged", l.range("$7.6B", "$7.8B"), "$7.6B–$7.8B"],
    // U23: a figure that rounds into the next unit reads in that unit.
    ["compactMoney rolls 999.95M into B en", l.compactMoney(999_950_000, "USD", "en"), "$1.00B"],
    ["compactMoney rolls 9999.5万 into 亿 zh", l.compactMoney(99_995_000, "USD", "zh-CN"), "1.00亿美元"],
    ["compactNumber rolls 9999.5亿 into 万亿 zh", l.compactNumber(9999.5e8, "zh-CN"), "1.00万亿"],
    ["compactNumber rolls 999.95B into T en", l.compactNumber(999.95e9, "en"), "1.00T"],
    ["compactNumber 99.96M takes three digits en", l.compactNumber(99.96e6, "en"), "100M"],
    ["compactMoney −0 has no sign", l.compactMoney(-0.2, "USD", "en"), "$0"],
    // U23: percentages with the mathematical minus, and no sign on a zero.
    ["formatPct 0", l.formatPct(0), "0%"],
    ["formatPct −0", l.formatPct(-0), "0%"],
    ["formatPct rounds to 0", l.formatPct(-0.02), "0%"],
    ["formatPct negative", l.formatPct(-3.14), "−3.1%"],
    ["formatPct signed", l.formatPct(8.12, { signed: true }), "+8.1%"],
    ["formatMultiple negative zh", l.formatMultiple(-2.6, "zh-CN"), "−2.60倍"],
    // U23: model-written text reads with the mathematical minus.
    ["normalizeDisplayText 负 zh", l.normalizeDisplayText("1730亿美元资本开支使自由现金流降至负116亿美元"), "1730亿美元资本开支使自由现金流降至−116亿美元"],
    ["normalizeDisplayText hyphen zh", l.normalizeDisplayText("56.6亿美元资本开支使自由现金流降至 -34.1亿美元"), "56.6亿美元资本开支使自由现金流降至 −34.1亿美元"],
    ["normalizeDisplayText negative en", l.normalizeDisplayText("Capex of $173 billion drives free cash flow to negative $11.6 billion"), "Capex of $173 billion drives free cash flow to −$11.6 billion"],
    ["normalizeDisplayText Negative en", l.normalizeDisplayText("Negative $11.6 billion"), "−$11.6 billion"],
    ["normalizeDisplayText negative percent en", l.normalizeDisplayText("negative 12.3%"), "−12.3%"],
    ["normalizeDisplayText keeps dates and forms", l.normalizeDisplayText("2026-09-30 的 10-K"), "2026-09-30 的 10-K"],
    // U21: axis ticks leave the currency to the chart's unit line.
    ["axisNumber zero", l.axisNumber(0, "zh-CN"), "0"],
    ["axisNumber zh", l.axisNumber(60e9, "zh-CN"), "600亿"],
    ["axisNumber negative zh", l.axisNumber(-20e9, "zh-CN"), "−200亿"],
    ["axisNumber 万亿 zh", l.axisNumber(1.5e12, "zh-CN"), "1.50万亿"],
    ["axisNumber en", l.axisNumber(60e9, "en"), "60B"],
    ["axisNumber negative en", l.axisNumber(-20e9, "en"), "−20B"],
    ["axisUnit zh", l.axisUnit("USD", "zh-CN"), "单位：美元"],
    ["axisUnit en", l.axisUnit("TWD", "en"), "Unit: TWD"],
    ["adjustmentLabel reconciling zh", l.adjustmentLabel("Reconciling items", "zh-CN"), "调节项"],
    ["adjustmentLabel intersegment zh", l.adjustmentLabel("Intersegment revenues", "zh-CN"), "分部间抵销"],
    ["adjustmentLabel en unchanged", l.adjustmentLabel("Intersegment sales", "en"), "Intersegment sales"],
  ];
  // No rounding may leave a figure at the top of its unit: "1000M", "1000B", "10000万", "10000亿".
  for (const v of [999.5e3, 999.95e6, 999.95e9, 9999.5e4, 9999.5e8, 99_995_000, 999_950_000])
    for (const locale of ["en", "zh-CN"] as const) {
      const text = l.compactNumber(v, locale);
      if (/^(?:1000(?:\.0+)?[KMBT]|10000(?:\.0+)?(?:万|亿))$/.test(text)) cases.push([`compactNumber ${v} ${locale} rolls over`, text, "the next unit"]);
    }
  return cases.filter(([, got, want]) => got !== want).map(([name, got, want]) => `number form ${name}: got «${got}», want «${want}»`);
}

/* ---------- run ---------- */

async function loadTables(server: ViteDevServer, files: string[]): Promise<Table[]> {
  const audit: Table[] = [];
  (globalThis as Record<string, unknown>).__spontraI18nAudit = audit;
  for (const file of files) {
    const source = await readFile(join(ROOT, file), "utf8");
    if (!/\b(messages|labels)\(/.test(source) || file.endsWith("/i18n/core.ts")) continue;
    // A module's tables are made at load, before anything that needs a browser; an entry module that then
    // reaches for `document` has already registered them.
    try { await server.ssrLoadModule(join(ROOT, file)); } catch (error) { if (!/document|window/.test(String(error))) throw error; }
  }
  return audit;
}

async function main() {
  const files = await sourceFiles();
  // The page entry renders into `document` once its tables are made; that expected failure is not worth a log line.
  const logger = createLogger("error");
  const logError = logger.error.bind(logger);
  logger.error = (msg, options) => { if (!/Error when evaluating SSR module .*main\.tsx/.test(msg)) logError(msg, options); };
  const server = await createServer({ configFile: join(ROOT, "vite.config.ts"), server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", customLogger: logger });
  try {
    const tables = await loadTables(server, files);
    const { problems: tableProblems, variants } = checkTables(tables);
    const literalProblems = [...await checkLiterals(files), ...await checkStyles()];
    const numberProblems = checkNumbers(
      await server.ssrLoadModule(join(ROOT, "src/lib/locale.ts")) as LocaleModule,
      await server.ssrLoadModule(join(ROOT, "src/foundation/publishing/lens/format.ts")) as LensFormat,
    );
    const entries = tables.reduce((n, t) => n + Object.keys(t.en).length, 0);
    const sections: Array<[string, string[]]> = [["Tables", tableProblems], ["Chinese literals", literalProblems], ["Number forms", numberProblems]];
    for (const [title, list] of sections) if (list.length) console.log(`\n${title} (${list.length})\n${list.map(p => "  " + p).join("\n")}`);
    if (process.argv.includes("--variants") && variants.length) console.log(`\nSame English, different Chinese (${variants.length}); review only\n${variants.map(v => "  " + v).join("\n")}`);
    const total = sections.reduce((n, [, list]) => n + list.length, 0);
    console.log(`\ni18n: ${tables.length} tables, ${entries} entries, ${files.length} files scanned, ${total} problem${total === 1 ? "" : "s"}`);
    if (total) process.exitCode = 1;
  } finally {
    await server.close();
  }
}

if (relative(process.cwd(), process.argv[1] ?? "").endsWith("check-i18n.ts") || process.argv[1]?.endsWith("check-i18n.ts")) await main();
