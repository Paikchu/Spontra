import { readFile, readdir } from "node:fs/promises";
import { posix } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { validateRegistry } from "../../src/pipeline/registry.ts";
import { validateAgentTeamRegistry } from "../../src/agents/registry.ts";
import { AGENT_TIERS, canDependOnTier, type AgentTier } from "../../src/agents/types.ts";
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

type AgentPath = { tier: AgentTier; agent: string; rest: string };

function parseAgentPath(filePath: string): AgentPath | null {
  if (!filePath.startsWith("src/agents/")) return null;
  const [, , layer, agent, ...rest] = filePath.split("/");
  const tier = AGENT_TIERS.find(value => value === layer);
  return tier && agent ? { tier, agent, rest: rest.join("/") } : null;
}

function isPublicAgentTarget({ rest }: AgentPath): boolean {
  return !rest || /^(?:index|manifest|reader|contract|[^/]+-contract)(?:\.ts)?$/.test(rest);
}

function isAllowedMarketSharedCrossImport(srcAgent: AgentPath, targetAgent: AgentPath): boolean {
  if (srcAgent.tier !== "market" || targetAgent.tier !== "market") return false;
  const partner = srcAgent.agent === "shared" ? targetAgent.agent : targetAgent.agent === "shared" ? srcAgent.agent : null;
  return partner === "macro" || partner === "industry";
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
  const srcAgent = parseAgentPath(file);
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);

  function dependency(specifier: string, typeOnly = false) {
    const path = specifier.split(/[?#]/, 1)[0]!;
    const target = path.startsWith("@/") ? posix.normalize(path.slice(2))
      : path.startsWith(".") ? posix.join(posix.dirname(file), path)
      : path.startsWith("/") ? posix.normalize(path).slice(1) : null;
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

      const targetAgent = parseAgentPath(target);
      if (file.startsWith("src/interface/")) {
        if (target.startsWith("src/api/admin/") || target.startsWith("src/ai/")) {
          errors.push(`${file}: interface layer must not import ${specifier}`);
        }
        if (targetAgent && !typeOnly && !isPublicAgentTarget(targetAgent)) {
          errors.push(`${file}: interface value-imports non-public agent module ${specifier}; use its index.ts or reader.ts`);
        }
      }

      if (srcAgent && targetAgent && (srcAgent.tier !== targetAgent.tier || srcAgent.agent !== targetAgent.agent)) {
        if (!canDependOnTier(srcAgent.tier, targetAgent.tier)) {
          errors.push(`${file}: lower-tier agent (${srcAgent.tier}) imports higher-tier agent (${targetAgent.tier}) via ${specifier}`);
        }
        if (!typeOnly && !isAllowedMarketSharedCrossImport(srcAgent, targetAgent) && !isPublicAgentTarget(targetAgent)) {
          errors.push(`${file}: import ${specifier} through the agent's top-level index, manifest, reader, contract or *-contract`);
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
    if (file.startsWith("web/preview/") && (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText() === "iframe") {
      const props = node.attributes.properties;
      const sandbox = props.find(p => ts.isJsxAttribute(p) && p.name.getText() === "sandbox");
      if (!sandbox || !ts.isJsxAttribute(sandbox) || !sandbox.initializer || !ts.isStringLiteral(sandbox.initializer)
        || sandbox.initializer.text !== "allow-scripts" || props.slice(props.indexOf(sandbox) + 1).some(ts.isJsxSpreadAttribute)) {
        errors.push(`${file}: isolate report HTML with sandbox="allow-scripts" after any spread props`);
      }
    }
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const typeOnly = ts.isImportDeclaration(node)
        ? Boolean(node.importClause?.isTypeOnly || (!node.importClause?.name && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings) && node.importClause.namedBindings.elements.length > 0 && node.importClause.namedBindings.elements.every((element) => element.isTypeOnly)))
        : Boolean(node.isTypeOnly || node.exportClause && ts.isNamedExports(node.exportClause) && node.exportClause.elements.length > 0 && node.exportClause.elements.every((element) => element.isTypeOnly));
      dependency(node.moduleSpecifier.text, typeOnly);
    }
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const argument = node.moduleReference.expression;
      if (ts.isStringLiteralLike(argument)) dependency(argument.text, node.isTypeOnly);
      else errors.push(`${file}: nonliteral module loading bypasses ownership checks`);
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal)) dependency(node.argument.literal.text, true);
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      const argument = node.arguments[0];
      if (argument && ts.isStringLiteralLike(argument)) dependency(argument.text);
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

  // Document URLs under /Archives/ are evidence. Only sec-archive may read EDGAR.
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
    : Promise.resolve(/\.[cm]?[jt]sx?$/.test(entry.name) ? [`${directory}/${entry.name}`] : [])))).flat();
}

export async function checkArchitecture(): Promise<string[]> {
  const paths = (await Promise.all(["src", "web"].map(files))).flat();
  const errors = (await Promise.all(paths.map(async (file) => checkSourceBoundary(file, await readFile(file, "utf8"))))).flat();
  const headers = await readFile("web/public/_headers", "utf8");
  for (const route of ["/artifact-frame", "/artifact-frame.html"]) {
    const block = headers.split(/\r?\n(?=\S)/).find(section => section.split(/\r?\n/, 1)[0] === route);
    const policy = block?.match(/^\s*Content-Security-Policy:\s*(.+)$/im)?.[1];
    const directives = policy?.split(";").map(part => part.trim()) ?? [];
    for (const name of ["default-src", "connect-src", "object-src", "frame-src", "worker-src", "base-uri", "form-action", "script-src"]) {
      const required = name === "script-src" ? "'self'" : "'none'";
      if (directives.find(d => d.startsWith(name + " ")) !== `${name} ${required}`) {
        errors.push(`web/public/_headers: ${route} requires ${name} ${required}`);
      }
    }
  }
  return errors;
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
