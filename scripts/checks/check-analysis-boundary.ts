import { readFile, readdir } from "node:fs/promises";
import { dirname, posix } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { validateRegistry } from "../../src/pipeline/registry.ts";
import { validateAgentTeamRegistry } from "../../src/agents/registry.ts";
import { checkProductCode, selfTest } from "./check-issuer-literals.ts";

/**
 * Pure browser-safe contracts and helper modules under `src/` that `web/` is allowed to value-import.
 * Everything else imported by `web/` from `src/` MUST be `import type` so Worker/D1/R2 runtime code
 * never leaks into the browser bundle.
 */
const BROWSER_SAFE_SRC = new Set([
  "src/foundation/publishing/artifact-contract.ts",
  "src/foundation/publishing/artifact-theme.css",
  "src/foundation/publishing/translation-runtime.ts",
  "src/foundation/policy/features-contract.ts",
  "src/foundation/policy/features-runtime.ts",
  "src/foundation/financials/business-flow-contract.ts",
  "src/foundation/financials/runtime/policy.ts",
  "src/lib/locale.ts",
]);

const AGENT_TIERS: Record<string, number> = {
  market: 0,
  company: 1,
  user: 2,
  rsi: 3,
};

const AGENT_PUBLIC_SURFACE = /^(?:index\.ts|manifest\.ts|reader\.ts|contract\.ts|.*-contract\.ts)$/;

function parseAgentPath(filePath: string): { tier: string; agent: string; rest: string } | null {
  const match = /^src\/agents\/(market|company|user|rsi)\/([^/]+)(?:\/(.*))?$/.exec(filePath);
  if (!match) return null;
  return { tier: match[1]!, agent: match[2]!, rest: match[3] ?? "" };
}

function isPublicAgentTarget(parsed: { rest: string }): boolean {
  if (!parsed.rest) return true; // bare directory import resolves to index.ts
  const normalized = /\.[a-z0-9]+$/i.test(parsed.rest) ? parsed.rest : `${parsed.rest}.ts`;
  return AGENT_PUBLIC_SURFACE.test(normalized);
}

function isAllowedMarketSharedCrossImport(
  srcFile: string,
  target: string,
  srcAgent: { tier: string; agent: string; rest: string },
  targetAgent: { tier: string; agent: string; rest: string },
): boolean {
  if (srcAgent.tier !== "market" || targetAgent.tier !== "market") return false;
  const marketNode = (name: string) => name === "macro" || name === "industry" || name === "capital-flow";
  if ((marketNode(srcAgent.agent) && targetAgent.agent === "shared")
    || (srcAgent.agent === "shared" && marketNode(targetAgent.agent))) {
    return true;
  }
  return srcFile === "src/agents/market/shared/context.ts"
    && normalizeSrcTarget(target) === "src/agents/market/industry/tag-exposure.ts";
}

function normalizeSrcTarget(target: string): string {
  if (/\.(?:ts|tsx|css|mjs|mts)$/.test(target)) return target;
  return `${target}.ts`;
}

export function checkSourceBoundary(file: string, source: string): string[] {
  const srcFile = file.startsWith("src/");
  const webFile = file.startsWith("web/");
  if (!srcFile && !webFile) return [];
  const errors: string[] = [];
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

  function dependency(specifier: string, typeOnly = false) {
    const target = specifier.startsWith("@/") ? specifier.slice(2)
      : specifier.startsWith(".") ? posix.normalize(posix.join(dirname(file), specifier)) : null;
    if (!target) return;

    if (srcFile) {
      if (target.startsWith("web/") || target.startsWith("scripts/")) {
        errors.push(`${file}: Worker source imports ${specifier}`);
      }
      if (!file.startsWith("src/foundation/sec-archive/") && normalizeSrcTarget(target) === "src/foundation/sec-archive/gateway.ts" && !typeOnly) {
        errors.push(`${file}: imports the EDGAR gateway; use src/foundation/sec-archive/index.ts`);
      }

      if (file.startsWith("src/foundation/") && (target.startsWith("src/agents/") || target.startsWith("src/interface/") || target.startsWith("src/api/"))) {
        errors.push(`${file}: foundation module must not depend on ${specifier}`);
      }

      if (file.startsWith("src/agents/") && (target.startsWith("src/interface/") || target.startsWith("src/api/"))) {
        errors.push(`${file}: agent module must not depend on ${specifier}`);
      }

      if (file.startsWith("src/interface/")) {
        if (target.startsWith("src/api/admin/") || target.startsWith("src/ai/")) {
          errors.push(`${file}: interface layer must not import ${specifier}`);
        }
        const targetAgent = parseAgentPath(target);
        if (targetAgent && !typeOnly && !isPublicAgentTarget(targetAgent)) {
          errors.push(`${file}: interface value-imports non-public agent module ${specifier}; use its index.ts or reader.ts`);
        }
      }

      const srcAgent = parseAgentPath(file);
      const targetAgent = parseAgentPath(target);
      if (srcAgent && targetAgent && (srcAgent.tier !== targetAgent.tier || srcAgent.agent !== targetAgent.agent)) {
        if (AGENT_TIERS[targetAgent.tier]! > AGENT_TIERS[srcAgent.tier]!) {
          errors.push(`${file}: lower-tier agent (${srcAgent.tier}) imports higher-tier agent (${targetAgent.tier}) via ${specifier}`);
        }
        if (!typeOnly && !isAllowedMarketSharedCrossImport(file, target, srcAgent, targetAgent) && !isPublicAgentTarget(targetAgent)) {
          errors.push(`${file}: cross-agent value import ${specifier} must go through index.ts, manifest.ts, reader.ts, or contract.ts`);
        }
      }
    }

    if (webFile && target.startsWith("src/") && !typeOnly) {
      const normalized = normalizeSrcTarget(target);
      if (!BROWSER_SAFE_SRC.has(normalized)) {
        errors.push(`${file}: browser UI value-imports Worker module ${specifier} (use import type or keep browser-safe)`);
      }
    }
  }

  function visit(node: ts.Node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const typeOnly = ts.isImportDeclaration(node)
        ? Boolean(node.importClause?.isTypeOnly || (!node.importClause?.name && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings) && node.importClause.namedBindings.elements.length > 0 && node.importClause.namedBindings.elements.every((element) => element.isTypeOnly)))
        : Boolean(node.isTypeOnly || node.exportClause && ts.isNamedExports(node.exportClause) && node.exportClause.elements.length > 0 && node.exportClause.elements.every((element) => element.isTypeOnly));
      dependency(node.moduleSpecifier.text, typeOnly);
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) dependency(node.argument.literal.text, true);
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      const argument = node.arguments[0];
      if (argument && ts.isStringLiteral(argument)) dependency(argument.text);
      else errors.push(`${file}: nonliteral module loading bypasses ownership checks`);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);

  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, source);
  const tokens: string[] = [];
  while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken) tokens.push(scanner.getTokenText());
  const executable = tokens.join(" ");
  if (srcFile && /WEB_APP_ORIGIN|\/api\/internal\//.test(executable)) errors.push(`${file}: retains a legacy Web callback`);

  // EDGAR is read in one module (docs/sec-archive.md): its listing endpoints and its download reader exist nowhere else,
  // and every other feature reads filings from the archive. Document URLs under /Archives/ stay data every module may hold.
  const archiveModule = file.startsWith("src/foundation/sec-archive/");
  if (srcFile && !archiveModule && /https:\/\/(?:data\.sec\.gov|www\.sec\.gov\/(?:files|cgi-bin|include))/.test(executable)) errors.push(`${file}: reads EDGAR outside sec-archive`);
  if (srcFile && !archiveModule && /\b(?:secSubmissionsUrl|secSubmissionsPageUrl|secCompanyFactsUrl|SEC_EXCHANGE_DIRECTORY_URL|SEC_TICKERS_URL)\b/.test(executable)) errors.push(`${file}: names an EDGAR listing endpoint outside sec-archive`);
  if (srcFile && !archiveModule && /\b(?:throttledSecReader|streamSecSubmissionParts|edgarDocumentReader|pacedEdgarRequest)\b/.test(executable)) errors.push(`${file}: builds an EDGAR reader outside sec-archive`);
  return errors;
}

async function files(directory: string): Promise<string[]> {
  const entries = (await readdir(directory, { withFileTypes: true })).filter((entry) => !["node_modules", "dist", ".wrangler", ".generated"].includes(entry.name));
  return (await Promise.all(entries.map((entry) => entry.isDirectory()
    ? files(`${directory}/${entry.name}`)
    : Promise.resolve(/\.(ts|tsx|mts)$/.test(entry.name) && !entry.name.endsWith(".d.ts") ? [`${directory}/${entry.name}`] : [])))).flat();
}

export async function checkArchitecture(): Promise<string[]> {
  const paths = (await Promise.all(["src", "web"].map(files))).flat();
  return (await Promise.all(paths.map(async (file) => checkSourceBoundary(file, await readFile(file, "utf8"))))).flat();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const errors = [
    ...await checkArchitecture(),
    ...validateRegistry().map(error => `analysis events: ${error}`),
    ...validateAgentTeamRegistry().map(error => `agent team registry: ${error}`),
    ...selfTest(),
    ...await checkProductCode(),
  ];
  if (errors.length) { console.error(errors.join("\n")); process.exitCode = 1; }
  else console.log("Architecture boundaries passed: Worker/browser separation, EDGAR isolation, 4-tier Agent Team boundaries, and pipeline event graph are clean.");
}
