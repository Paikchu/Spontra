import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import ts from "typescript";
import * as localeMod from "../../src/lib/locale.ts";

const ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const SCOPE = [
  "web/shared",
  "src/lib/locale.ts",
];

const CJK = /[㐀-鿿豈-﫿]/;
const LATIN_TERMS = new Set([
  "SEC", "XBRL", "EDGAR", "GAAP", "Non-GAAP", "Form", "Item", "Reg", "FD", "RPO", "EPS", "PEG", "EV", "EBITDA", "EV/EBITDA",
  "Cookie", "IP", "DNT", "GPC",
  "TTM", "AI", "ID", "EN", "Esc", "esc", "Business", "View", "USD", "K", "Q",
  "ROE", "ROA", "ROIC", "NOPAT", "P/E", "P/S", "P/B", "AFFO", "WACC",
  "IaaS", "PaaS", "SaaS", "GPU", "CPU", "CDN", "PC", "IT",
]);
const LATIN_PATTERNS = [/^Q[1-4]$/, /^\d{1,2}-[A-Z]$/, /^10b5-1$/, /^EV\/$/];
const latinWords = (text: string) => (text.match(/[A-Za-z0-9][A-Za-z0-9./-]*/g) ?? []).filter((w) => /[A-Za-z]/.test(w));
const unexpectedLatin = (text: string) => latinWords(text).filter((w) => !LATIN_TERMS.has(w) && !LATIN_PATTERNS.some((p) => p.test(w)));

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

function checkNumbers(l: typeof localeMod): string[] {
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

async function main() {
  const files = await sourceFiles();
  const literalProblems = await checkLiterals(files);
  const numberProblems = checkNumbers(localeMod);
  const sections: Array<[string, string[]]> = [["Chinese literals", literalProblems], ["Number forms", numberProblems]];
  for (const [title, list] of sections) if (list.length) console.log(`\n${title} (${list.length})\n${list.map((p) => "  " + p).join("\n")}`);
  const total = sections.reduce((n, [, list]) => n + list.length, 0);
  console.log(`\ni18n: ${files.length} files scanned, ${total} problem${total === 1 ? "" : "s"}`);
  if (total) process.exitCode = 1;
}

if (relative(process.cwd(), process.argv[1] ?? "").endsWith("check-i18n.ts") || process.argv[1]?.endsWith("check-i18n.ts")) await main();
