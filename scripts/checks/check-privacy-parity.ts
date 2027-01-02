import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

type PlistValue =
  | string
  | number
  | boolean
  | PlistValue[]
  | { [key: string]: PlistValue };

type Token =
  | { kind: "open"; name: string }
  | { kind: "close"; name: string }
  | { kind: "self"; name: string }
  | { kind: "text"; value: string };

const MANIFEST_PATH = "ios/SpontraApp/PrivacyInfo.xcprivacy";
const POLICY_PATH = "web/public/spontra-ios/index.html";
const API_CLIENT_PATH = "ios/SpontraApp/Services/SpontraAPIClient.swift";
const PROFILE_CLIENT_PATH = "ios/SpontraApp/Services/SpontraProfileClient.swift";
const TICKER_ICON_CACHE_PATH = "ios/SpontraApp/Services/TickerIconCache.swift";
const SESSION_PATH = "src/foundation/auth/session.ts";
const TYPES_PATH = "src/interface/types.ts";
const LOGO_SERVICE_PATH = "src/interface/services/company/logo.ts";

const REQUIRED_DATA_TYPES: ReadonlyArray<{
  type: string;
  linked: boolean;
  tracking: boolean;
  purpose: string;
}> = [
  {
    type: "NSPrivacyCollectedDataTypeDeviceID",
    linked: true,
    tracking: false,
    purpose: "NSPrivacyCollectedDataTypePurposeAppFunctionality",
  },
  {
    type: "NSPrivacyCollectedDataTypeProductInteraction",
    linked: true,
    tracking: false,
    purpose: "NSPrivacyCollectedDataTypePurposeAppFunctionality",
  },
  {
    type: "NSPrivacyCollectedDataTypeOtherDiagnosticData",
    linked: true,
    tracking: false,
    purpose: "NSPrivacyCollectedDataTypePurposeAppFunctionality",
  },
  {
    type: "NSPrivacyCollectedDataTypeEmailAddress",
    linked: true,
    tracking: false,
    purpose: "NSPrivacyCollectedDataTypePurposeAppFunctionality",
  },
  {
    type: "NSPrivacyCollectedDataTypeName",
    linked: true,
    tracking: false,
    purpose: "NSPrivacyCollectedDataTypePurposeAppFunctionality",
  },
  {
    type: "NSPrivacyCollectedDataTypeUserID",
    linked: true,
    tracking: false,
    purpose: "NSPrivacyCollectedDataTypePurposeAppFunctionality",
  },
  {
    type: "NSPrivacyCollectedDataTypeOtherUserContent",
    linked: true,
    tracking: false,
    purpose: "NSPrivacyCollectedDataTypePurposeAppFunctionality",
  },
  {
    type: "NSPrivacyCollectedDataTypeOtherFinancialInfo",
    linked: true,
    tracking: false,
    purpose: "NSPrivacyCollectedDataTypePurposeAppFunctionality",
  },
];

function decodeXmlEntities(text: string): string {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function tokenizePlist(xml: string): Token[] {
  const withoutComments = xml.replace(/<!--[\s\S]*?-->/g, "");
  const body = withoutComments
    .replace(/^\s*<\?xml[\s\S]*?\?>\s*/i, "")
    .replace(/^\s*<!DOCTYPE[\s\S]*?>\s*/i, "");

  const tokens: Token[] = [];
  const tagPattern = /<(\/?)([A-Za-z_][\w.-]*)(?:\s[^<>]*?)?(\/?)>/g;
  let lastIndex = 0;

  for (const match of body.matchAll(tagPattern)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      const rawText = body.slice(lastIndex, index);
      if (rawText.trim().length > 0) {
        tokens.push({ kind: "text", value: decodeXmlEntities(rawText) });
      }
    }
    const isClosing = match[1] === "/";
    const name = match[2]!;
    const isSelfClosing = match[3] === "/";
    if (isClosing && isSelfClosing) {
      throw new Error(`Malformed XML tag: ${match[0]}`);
    }
    if (isClosing) {
      tokens.push({ kind: "close", name });
    } else if (isSelfClosing) {
      tokens.push({ kind: "self", name });
    } else {
      tokens.push({ kind: "open", name });
    }
    lastIndex = index + match[0].length;
  }

  const trailing = body.slice(lastIndex).trim();
  if (trailing.length > 0) {
    throw new Error(`Unexpected trailing XML content: ${trailing.slice(0, 60)}`);
  }

  return tokens;
}

function parseApplePlist(xml: string): PlistValue {
  if (!/^\s*<\?xml\b/i.test(xml)) {
    throw new Error("Missing XML declaration");
  }
  if (!/<!DOCTYPE\s+plist\b/i.test(xml)) {
    throw new Error("Missing Apple plist DOCTYPE declaration");
  }

  const tokens = tokenizePlist(xml);
  let cursor = 0;

  const peek = (): Token | undefined => tokens[cursor];
  const next = (): Token => {
    const token = tokens[cursor++];
    if (!token) throw new Error("Unexpected end of XML plist");
    return token;
  };

  function expectClose(name: string): void {
    const token = next();
    if (token.kind !== "close" || token.name !== name) {
      throw new Error(`Expected </${name}>, found ${JSON.stringify(token)}`);
    }
  }

  function readTextElement(name: string): string {
    let text = "";
    while (peek()?.kind === "text") {
      const token = next();
      if (token.kind === "text") text += token.value;
    }
    expectClose(name);
    return text;
  }

  function parseValue(): PlistValue {
    const token = next();
    if (token.kind === "self") {
      if (token.name === "true") return true;
      if (token.name === "false") return false;
      if (token.name === "array") return [];
      if (token.name === "dict") return {};
      if (token.name === "string") return "";
      throw new Error(`Unsupported self-closing plist tag <${token.name}/>`);
    }
    if (token.kind !== "open") {
      throw new Error(`Expected plist value tag, found ${JSON.stringify(token)}`);
    }

    switch (token.name) {
      case "dict": {
        const result: { [key: string]: PlistValue } = {};
        while (true) {
          const current = peek();
          if (!current) throw new Error("Unclosed <dict> in plist");
          if (current.kind === "close" && current.name === "dict") {
            next();
            return result;
          }
          const keyOpen = next();
          if (keyOpen.kind !== "open" || keyOpen.name !== "key") {
            throw new Error(`Expected <key> inside <dict>, found ${JSON.stringify(keyOpen)}`);
          }
          const key = readTextElement("key").trim();
          if (!key) throw new Error("Empty <key> inside <dict>");
          result[key] = parseValue();
        }
      }
      case "array": {
        const items: PlistValue[] = [];
        while (true) {
          const current = peek();
          if (!current) throw new Error("Unclosed <array> in plist");
          if (current.kind === "close" && current.name === "array") {
            next();
            return items;
          }
          items.push(parseValue());
        }
      }
      case "string":
      case "date":
      case "data":
        return readTextElement(token.name);
      case "integer":
      case "real": {
        const raw = readTextElement(token.name).trim();
        const parsed = Number(raw);
        if (Number.isNaN(parsed)) throw new Error(`Invalid numeric plist value: ${raw}`);
        return parsed;
      }
      default:
        throw new Error(`Unsupported plist element <${token.name}>`);
    }
  }

  const rootOpen = next();
  if (rootOpen.kind !== "open" || rootOpen.name !== "plist") {
    throw new Error(`Expected root <plist> tag, found ${JSON.stringify(rootOpen)}`);
  }
  const value = parseValue();
  expectClose("plist");
  if (cursor !== tokens.length) {
    throw new Error("Unexpected extra tokens after </plist>");
  }
  return value;
}

function isRecord(value: PlistValue | undefined): value is { [key: string]: PlistValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readIfExists(root: string, relPath: string): Promise<string | null> {
  const fullPath = resolve(root, relPath);
  if (!existsSync(fullPath)) return null;
  return readFile(fullPath, "utf8");
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function main(): Promise<void> {
  const root = process.cwd();
  const errors: string[] = [];

  const manifestRaw = await readIfExists(root, MANIFEST_PATH);
  if (manifestRaw === null) {
    errors.push(`Missing privacy manifest: ${MANIFEST_PATH}`);
  } else {
    try {
      const parsed = parseApplePlist(manifestRaw);
      if (!isRecord(parsed)) {
        errors.push(`${MANIFEST_PATH}: root plist value must be a <dict>`);
      } else {
        if (parsed.NSPrivacyTracking !== false) {
          errors.push(`${MANIFEST_PATH}: NSPrivacyTracking must be false`);
        }

        const collected = parsed.NSPrivacyCollectedDataTypes;
        if (!Array.isArray(collected)) {
          errors.push(`${MANIFEST_PATH}: NSPrivacyCollectedDataTypes must be an array`);
        } else {
          const byType = new Map<string, { [key: string]: PlistValue }>();
          for (const entry of collected) {
            if (!isRecord(entry)) {
              errors.push(`${MANIFEST_PATH}: NSPrivacyCollectedDataTypes entries must be <dict>`);
              continue;
            }
            const dataType = entry.NSPrivacyCollectedDataType;
            if (typeof dataType !== "string" || !dataType) {
              errors.push(`${MANIFEST_PATH}: collected data entry missing NSPrivacyCollectedDataType`);
              continue;
            }
            if (byType.has(dataType)) {
              errors.push(`${MANIFEST_PATH}: duplicate NSPrivacyCollectedDataType entry: ${dataType}`);
            }
            byType.set(dataType, entry);
          }

          for (const req of REQUIRED_DATA_TYPES) {
            const entry = byType.get(req.type);
            if (!entry) {
              errors.push(`${MANIFEST_PATH}: missing required data type ${req.type}`);
              continue;
            }
            if (entry.NSPrivacyCollectedDataTypeLinked !== req.linked) {
              errors.push(
                `${MANIFEST_PATH}: ${req.type} must set NSPrivacyCollectedDataTypeLinked to ${req.linked}`,
              );
            }
            if (entry.NSPrivacyCollectedDataTypeTracking !== req.tracking) {
              errors.push(
                `${MANIFEST_PATH}: ${req.type} must set NSPrivacyCollectedDataTypeTracking to ${req.tracking}`,
              );
            }
            const purposes = entry.NSPrivacyCollectedDataTypePurposes;
            if (!Array.isArray(purposes) || !purposes.includes(req.purpose)) {
              errors.push(
                `${MANIFEST_PATH}: ${req.type} must include purpose ${req.purpose}`,
              );
            }
          }
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`${MANIFEST_PATH}: invalid Apple XML plist (${message})`);
    }
  }

  const policyHtml = await readIfExists(root, POLICY_PATH);
  if (policyHtml === null) {
    errors.push(`Missing hosted privacy policy: ${POLICY_PATH}`);
  } else {
    const policyText = stripHtmlTags(policyHtml);

    if (!/<h2\b[^>]*>\s*使用条款\s*<\/h2>/.test(policyHtml)) {
      errors.push(`${POLICY_PATH}: missing Terms of Service section (<h2>使用条款</h2>)`);
    }

    if (!/<time\s+datetime="\d{4}-\d{2}-\d{2}"/.test(policyHtml)) {
      errors.push(`${POLICY_PATH}: missing ISO revision date (<time datetime="YYYY-MM-DD">)`);
    }

    if (/不上传搜索词|仅在设备的公司目录中筛选|只在设备的公司目录中筛选/.test(policyText)) {
      errors.push(
        `${POLICY_PATH}: contains contradictory search claim denying remote search uploads`,
      );
    }

    if (/公司标志从\s*Financial Modeling Prep\s*的图片服务加载/.test(policyText)) {
      errors.push(
        `${POLICY_PATH}: contains outdated single-provider Financial Modeling Prep logo claim`,
      );
    }

    const apiClient = await readIfExists(root, API_CLIENT_PATH);
    if (apiClient?.includes("/api/business/v1/catalog/search")) {
      if (!policyText.includes("https://businessview.info/api/business/v1/catalog/search")) {
        errors.push(
          `${POLICY_PATH}: must disclose remote catalog search endpoint https://businessview.info/api/business/v1/catalog/search`,
        );
      }
    }

    const profileClient = await readIfExists(root, PROFILE_CLIENT_PATH);
    if (
      profileClient &&
      /guardrails|rebalance|portfolio/i.test(profileClient) &&
      manifestRaw &&
      !manifestRaw.includes("NSPrivacyCollectedDataTypeOtherFinancialInfo")
    ) {
      errors.push(
        `${MANIFEST_PATH}: must declare NSPrivacyCollectedDataTypeOtherFinancialInfo when ${PROFILE_CLIENT_PATH} syncs portfolio/guardrail/rebalance data`,
      );
    }

    const sessionSource = await readIfExists(root, SESSION_PATH);
    if (sessionSource?.includes("avatar_url")) {
      if (!policyText.includes("avatar_url") && !policyText.includes("头像链接")) {
        errors.push(
          `${POLICY_PATH}: must disclose Google avatar URL (avatar_url / 头像链接) stored in auth_identities`,
        );
      }
    }

    const typesSource = await readIfExists(root, TYPES_PATH);
    if (typesSource) {
      const providerChecks: ReadonlyArray<[envKey: string, label: string]> = [
        ["DEEPSEEK_API_KEY", "DeepSeek"],
        ["OPENROUTER_API_KEY", "OpenRouter"],
        ["OPENAI_API_KEY", "OpenAI"],
      ];
      for (const [envKey, label] of providerChecks) {
        if (typesSource.includes(envKey) && !policyText.includes(label)) {
          errors.push(
            `${POLICY_PATH}: must disclose configured AI provider ${label} (${envKey} in ${TYPES_PATH})`,
          );
        }
      }
    }

    const tickerIconCache = await readIfExists(root, TICKER_ICON_CACHE_PATH);
    const logoService = await readIfExists(root, LOGO_SERVICE_PATH);
    if (tickerIconCache?.includes("/api/business/v1/companies/") && logoService) {
      if (!policyText.includes("businessview.info")) {
        errors.push(
          `${POLICY_PATH}: must disclose that iOS loads company logos through businessview.info`,
        );
      }
      const logoProviders: ReadonlyArray<[pattern: string, label: string]> = [
        ["images.financialmodelingprep.com", "Financial Modeling Prep"],
        ["assets.parqet.com", "Parqet"],
        ["api.elbstream.com", "Elbstream"],
        ["www.google.com/s2/favicons", "Google favicons"],
      ];
      for (const [pattern, label] of logoProviders) {
        if (logoService.includes(pattern) && !policyText.includes(label)) {
          errors.push(
            `${POLICY_PATH}: must disclose proxied logo source ${label} (${pattern} in ${LOGO_SERVICE_PATH})`,
          );
        }
      }
    }
  }

  if (errors.length > 0) {
    console.error("Privacy parity check failed:");
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log(
    `Privacy parity check passed (${REQUIRED_DATA_TYPES.length} manifest data types and hosted legal disclosures verified).`,
  );
}

await main();
