/**
 * Offline translation check for shared UI/runtime/preview tables: no network, no API, no translation service.
 *
 *  1. Tables   Every messages(en, zh) object literal is extracted via the TypeScript AST and checked for key parity,
 *              non-empty translations, typography, glossary terms, and matching placeholder slots.
 *  2. Literals Every Chinese string literal in site, web package and shared runtime code is checked for leftover
 *              English words, half-width punctuation and missing spaces between Chinese and Latin text.
 *  3. Numbers  The locale number forms (amounts, shares, points, multiples, periods) are pinned in both languages.
 *
 * Run: npm run check:i18n. It runs before every build, so a missing or broken translation fails the deploy.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import ts from "typescript";
import * as localeMod from "../../src/lib/locale.ts";
import * as lensFormatMod from "../../src/foundation/publishing/lens/format.ts";
import { GLOSSARY_ZH } from "../../src/lib/glossary.ts";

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
];

const CJK = /[㐀-鿿豈-﫿]/;
/** Latin words a Chinese label may carry: filing vocabulary, accounting abbreviations, product names, key caps. */
const LATIN_TERMS = new Set([
  "SEC", "XBRL", "EDGAR", "GAAP", "Non-GAAP", "Form", "Item", "Reg", "FD", "RPO", "EPS", "PEG", "EV", "EBITDA", "EV/EBITDA",
  "Cookie", "IP", "DNT", "GPC",
  "TTM", "AI", "ID", "EN", "Esc", "esc", "Business", "View", "USD", "K", "Q",
  "ROE", "ROA", "ROIC", "NOPAT", "P/E", "P/S", "P/B", "AFFO", "WACC",
  "IaaS", "PaaS", "SaaS", "GPU", "CPU", "CDN", "PC", "IT",
]);
const LATIN_PATTERNS = [/^Q[1-4]$/, /^\d{1,2}-[A-Z]$/, /^10b5-1$/, /^EV\/$/];
const latinWords = (text: string) => (text.match(/[A-Za-z0-9][A-Za-z0-9./-]*/g) ?? []).filter(w => /[A-Za-z]/.test(w));
const unexpectedLatin = (text: string) => latinWords(text).filter(w => !LATIN_TERMS.has(w) && !LATIN_PATTERNS.some(p => p.test(w)));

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

/* ---------- 1. AST-extracted messages() tables ---------- */

type Table = { origin: string; en: Record<string, string>; zh: Record<string, string> };

function propertyNameText(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  return null;
}

function extractObjectEntries(obj: ts.ObjectLiteralExpression): Record<string, string> {
  const out: Record<string, string> = {};
  for (const prop of obj.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const key = propertyNameText(prop.name);
    if (!key) continue;
    const init = prop.initializer;
    if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) {
      out[key] = init.text;
    } else if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
      // Dynamic message functions are checked via source text of string/template parts.
      out[key] = `__fn__:${init.parameters.map(p => p.name.getText()).join(",")}`;
    }
  }
  return out;
}

async function loadTables(files: string[]): Promise<Table[]> {
  const tables: Table[] = [];
  for (const file of files) {
    if (file.endsWith("/i18n/core.ts")) continue;
    const source = await readFile(join(ROOT, file), "utf8");
    if (!/\bmessages\(/.test(source)) continue;
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node)
        && ts.isIdentifier(node.expression)
        && node.expression.text === "messages"
        && node.arguments.length >= 2
        && ts.isObjectLiteralExpression(node.arguments[0]!)
        && ts.isObjectLiteralExpression(node.arguments[1]!)
      ) {
        const line = ast.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        tables.push({
          origin: `${file}:${line}`,
          en: extractObjectEntries(node.arguments[0]!),
          zh: extractObjectEntries(node.arguments[1]!),
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(ast);
  }
  return tables;
}

const LABELS_ZH = new Map<string, string>(GLOSSARY_ZH);
const GLOSSARY: Array<[RegExp, string]> = [
  [/\bgross margin\b/i, "毛利率"], [/\boperating margin\b/i, "营业利润率"], [/\bnet margin\b/i, "净利率"],
  [/\bgross profit\b/i, "毛利"], [/\boperating income\b/i, "营业利润"], [/\bnet income\b/i, "净利润"],
  [/\bcost of revenue\b/i, "营业成本"], [/\bfree cash flow\b/i, "自由现金流"], [/\boperating cash flow\b/i, "经营现金流"],
  [/\b(capex|capital expenditures?)\b/i, "资本开支"], [/\bguidance\b/i, "指引"], [/\bYoY\b/, "同比"], [/\bQoQ\b/, "环比"],
  [/\bfindings?\b/i, "要点"], [/\bbalance sheet\b/i, "资产负债表"], [/\bnot disclosed\b/i, "未披露"], [/\bseverity\b/i, "严重度"],
  [/(?<!cost of )\brevenue\b(?! model)/i, "营收"], [/\brevenue model\b/i, "收入模式"], [/\bbuybacks?\b/i, "回购"], [/\bdividends?\b/i, "分红"],
  [/\beliminations?\b/i, "抵销"], [/\bresearch and development\b|\bR&D\b/i, "研发"], [/\binsiders?\b/i, "内部人"],
];

function checkTables(tables: Table[]): { problems: string[]; variants: string[] } {
  const problems: string[] = [];
  const byEnglish = new Map<string, Set<string>>();
  for (const t of tables) {
    for (const key of Object.keys(t.en)) {
      const where = `${t.origin} ${key}`;
      const en = t.en[key]!;
      const zh = t.zh[key];
      if (zh === undefined) { problems.push(`${where}  missing Chinese entry`); continue; }
      if (en.startsWith("__fn__:") || zh.startsWith("__fn__:")) {
        if (en.startsWith("__fn__:") !== zh.startsWith("__fn__:")) {
          problems.push(`${where}  English and Chinese entry shapes differ`);
        }
        continue;
      }
      if (en && zh) byEnglish.set(en, (byEnglish.get(en) ?? new Set()).add(zh));
      if (en && !zh) { problems.push(`${where}  Chinese is empty`); continue; }
      if (unexpectedLatin(en).length && zh === en) problems.push(`${where}  not translated: «${en}»`);
      if (!CJK.test(zh) && /[,;:?](?!\d)/.test(zh) && zh !== en.replace(/[,;:?]/g, "")) {
        problems.push(`${where}  half-width punctuation in a Chinese separator  «${zh}»`);
      }
      for (const issue of typography(zh)) problems.push(`${where}  ${issue}  «${zh}»`);
      const label = LABELS_ZH.get(en.trim().toLowerCase());
      if (label && zh !== label) problems.push(`${where}  label: «${en}» should use ${label}, got «${zh}»`);
      if (!label) {
        for (const [term, required] of GLOSSARY) {
          if (term.test(en) && !zh.includes(required) && !(required === "营收" && /收入|营业额/.test(zh))) {
            problems.push(`${where}  glossary: «${en}» should use ${required}, got «${zh}»`);
          }
        }
      }
    }
  }
  const variants = [...byEnglish].filter(([, zh]) => zh.size > 1).map(([en, zh]) => `«${en}» → ${[...zh].map(z => `«${z}»`).join(" / ")}`);
  return { problems, variants };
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
      if (ts.isTaggedTemplateExpression(node) && node.tag.getText(ast) === "String.raw") return;
      let text: string | null = null;
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) text = node.text;
      else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) text = node.text;
      else if (ts.isJsxText(node)) text = node.text;
      if (text && CJK.test(text)) {
        const line = ast.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        if (/i18n-allow:\s*\S/.test(lines[line - 2] ?? "") || /i18n-allow:\s*\S/.test(lines[line - 1] ?? "")) { ts.forEachChild(node, visit); return; }
        for (const issue of typography(text)) problems.push(`${file}:${line}  ${issue}  «${text.trim().slice(0, 60)}»`);
      }
      ts.forEachChild(node, visit);
    };
    visit(ast);
  }
  return problems;
}

async function checkStyles(): Promise<string[]> {
  const problems: string[] = [];
  async function walk(dir: string) {
    for (const entry of await readdir(join(ROOT, dir), { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== "node_modules" && entry.name !== "dist") await walk(path); continue; }
      if (!entry.name.endsWith(".css")) continue;
      const lines = (await readFile(join(ROOT, path), "utf8")).split("\n");
      lines.forEach((line, i) => {
        for (const m of line.matchAll(/content:\s*(["'])(.*?)\1/g)) {
          if (/[A-Za-z]{2,}|[\u3400-\u9fff]/.test(m[2]!)) {
            problems.push(`${path}:${i + 1}  text in CSS content «${m[2]}»; render it from a messages() table`);
          }
        }
      });
    }
  }
  for (const dir of ["web/preview", "web/shared"]) await walk(dir);
  return problems;
}

/* ---------- 3. Number forms ---------- */

function checkNumbers(l: typeof localeMod, f: typeof lensFormatMod): string[] {
  const cases: Array<[string, string, string]> = [
    ["compactMoney 75.7B en", l.compactMoney(75.7e9, "USD"), "$75.7B"],
    ["compactMoney 75.7B zh", l.compactMoney(75.7e9, "USD", "zh-CN"), "757亿美元"],
    ["compactMoney −28.7B zh", l.compactMoney(-28.7e9, "USD", "zh-CN"), "−287亿美元"],
    ["compactMoney 350M zh", l.compactMoney(350e6, "USD", "zh-CN"), "3.50亿美元"],
    ["compactMoney 1.2T zh", l.compactMoney(1.2e12, "USD", "zh-CN"), "1.20万亿美元"],
    ["compactMoney 50M zh", l.compactMoney(50e6, "USD", "zh-CN"), "5000万美元"],
    ["compactMoney EUR zh", l.compactMoney(4.2e9, "EUR", "zh-CN"), "42.0亿欧元"],
    ["compactMoney SEK en", l.compactMoney(4.2e9, "SEK"), "4.2B SEK"],
    ["points zh", l.points(1.5, "zh-CN"), "+1.5个百分点"],
    ["points en", l.points(-1.5), "−1.5 pp"],
    ["multiple zh", l.multiple("2.60", "zh-CN"), "2.60倍"],
    ["perShare zh", l.perShare(1.24, "USD", "zh-CN"), "1.24美元"],
    ["fiscalYearTo zh", l.fiscalYearTo("2026-08-31", "zh-CN"), "截至 2026.08 财年"],
    ["fiscalYearTo en", l.fiscalYearTo("2026-08-31"), "FY to 2026.08"],
    ["lens periodLabel zh", f.periodLabel("2026-08-31", "fiscal_year", "zh-CN"), "截至 2026.08 财年"],
    ["compactMoney −28.7B en", l.compactMoney(-28.7e9, "USD"), "−$28.7B"],
    ["compactMoney rolls 999.95M into B en", l.compactMoney(999_950_000, "USD", "en"), "$1.00B"],
    ["compactMoney rolls 9999.5万 into 亿 zh", l.compactMoney(99_995_000, "USD", "zh-CN"), "1.00亿美元"],
    ["compactNumber rolls 9999.5亿 into 万亿 zh", l.compactNumber(9999.5e8, "zh-CN"), "1.00万亿"],
    ["compactNumber rolls 999.95B into T en", l.compactNumber(999.95e9, "en"), "1.00T"],
    ["compactNumber 99.96M takes three digits en", l.compactNumber(99.96e6, "en"), "100M"],
    ["compactMoney −0 has no sign", l.compactMoney(-0.2, "USD", "en"), "$0"],
  ];
  for (const v of [999.5e3, 999.95e6, 999.95e9, 9999.5e4, 9999.5e8, 99_995_000, 999_950_000]) {
    for (const locale of ["en", "zh-CN"] as const) {
      const text = l.compactNumber(v, locale);
      if (/^(?:1000(?:\.0+)?[KMBT]|10000(?:\.0+)?(?:万|亿))$/.test(text)) {
        cases.push([`compactNumber ${v} ${locale} rolls over`, text, "the next unit"]);
      }
    }
  }
  return cases.filter(([, got, want]) => got !== want).map(([name, got, want]) => `number form ${name}: got «${got}», want «${want}»`);
}

/* ---------- run ---------- */

async function main() {
  const files = await sourceFiles();
  const tables = await loadTables(files);
  const { problems: tableProblems, variants } = checkTables(tables);
  const literalProblems = [...await checkLiterals(files), ...await checkStyles()];
  const numberProblems = checkNumbers(localeMod, lensFormatMod);
  const entries = tables.reduce((n, t) => n + Object.keys(t.en).length, 0);
  const sections: Array<[string, string[]]> = [["Tables", tableProblems], ["Chinese literals", literalProblems], ["Number forms", numberProblems]];
  for (const [title, list] of sections) if (list.length) console.log(`\n${title} (${list.length})\n${list.map(p => "  " + p).join("\n")}`);
  if (process.argv.includes("--variants") && variants.length) console.log(`\nSame English, different Chinese (${variants.length}); review only\n${variants.map(v => "  " + v).join("\n")}`);
  const total = sections.reduce((n, [, list]) => n + list.length, 0);
  console.log(`\ni18n: ${tables.length} tables, ${entries} entries, ${files.length} files scanned, ${total} problem${total === 1 ? "" : "s"}`);
  if (total) process.exitCode = 1;
}

if (relative(process.cwd(), process.argv[1] ?? "").endsWith("check-i18n.ts") || process.argv[1]?.endsWith("check-i18n.ts")) await main();
