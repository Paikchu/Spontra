import { canonicalTicker } from "../../../foundation/financials/runtime/policy.ts";

const LOGO_SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9.-]{0,15}$/;
const MIN_LOGO_BYTES = 64;
const MAX_LOGO_BYTES = 2_000_000;
const FETCH_TIMEOUT_MS = 5_000;

const KNOWN_PLACEHOLDER_SHA256 = new Set([
  // Generic US flag returned by FMP for newly listed / unmapped tickers.
  "413521d6b4e0f713ac6854faac7aacbed648e578c48bb5e9a0d435cabbee22d0",
  // Default 16x16 globe returned by Google S2 favicons when a domain has no icon.
  "59bfe9bc385ad69f50793ce4a53397316d7a875a7148a63c16df9b674c6cda64",
]);

export type ResolvedCompanyLogo = {
  bytes: Uint8Array;
  contentType: "image/png" | "image/jpeg" | "image/webp";
  etag: string;
  source: "fmp" | "parqet" | "elbstream" | "domain-favicon";
};

export function normalizeLogoSymbol(raw: string): string {
  let key = raw.trim().toUpperCase();
  if (!key) return "";
  if ((key.endsWith(":US") || key.endsWith(".US")) && key.length > 3) {
    key = key.slice(0, -3);
  }
  if (/^[A-Z0-9]{1,5}[/ ][A-Z]$/.test(key)) {
    key = key.replace(/[/ ]/, ".");
  }
  return LOGO_SYMBOL_PATTERN.test(key) ? key : "";
}

export function logoSymbolVariants(raw: string): string[] {
  const key = normalizeLogoSymbol(raw);
  if (!key) return [];
  const variants = [key];
  if (/^[A-Z0-9]{1,5}\.[A-Z]$/.test(key)) {
    variants.push(key.replace(".", "-"));
  } else if (/^[A-Z0-9]{1,5}-[A-Z]$/.test(key)) {
    variants.push(key.replace("-", "."));
  }
  return variants;
}

async function sha256BytesHex(bytes: Uint8Array): Promise<string> {
  const view = bytes.buffer instanceof ArrayBuffer
    ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    : new Uint8Array(bytes).buffer;
  const digest = await crypto.subtle.digest("SHA-256", view);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function detectRasterFormat(
  bytes: Uint8Array,
  minDimension: number,
): "image/png" | "image/jpeg" | "image/webp" | null {
  if (bytes.byteLength < MIN_LOGO_BYTES || bytes.byteLength > MAX_LOGO_BYTES) {
    return null;
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR width/height at offsets 16..24
  if (
    bytes.byteLength >= 24 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    if (width < minDimension || height < minDimension || width > 4096 || height > 4096) {
      return null;
    }
    return "image/png";
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  // WebP: RIFF....WEBP
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

export async function validateRasterLogo(
  bytes: Uint8Array,
  minDimension = 16,
): Promise<{ contentType: "image/png" | "image/jpeg" | "image/webp"; sha256: string } | null> {
  const contentType = detectRasterFormat(bytes, minDimension);
  if (!contentType) return null;
  const hash = await sha256BytesHex(bytes);
  if (KNOWN_PLACEHOLDER_SHA256.has(hash)) return null;
  return { contentType, sha256: hash };
}

async function fetchCandidate(
  url: string,
  source: ResolvedCompanyLogo["source"],
  fetcher: typeof fetch,
  minDimension = 16,
): Promise<ResolvedCompanyLogo | null> {
  try {
    const response = await fetcher(url, {
      headers: {
        "user-agent": "SpontraLogoProxy/1.0",
        accept: "image/png,image/webp,image/jpeg;q=0.9,*/*;q=0.1",
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const raw = new Uint8Array(await response.arrayBuffer());
    const validated = await validateRasterLogo(raw, minDimension);
    if (!validated) return null;
    return {
      bytes: raw,
      contentType: validated.contentType,
      etag: `"${validated.sha256.slice(0, 32)}"`,
      source,
    };
  } catch {
    return null;
  }
}

async function lookupKnownHosts(db: D1Database | undefined, symbol: string): Promise<string[]> {
  if (!db) return [];
  const canonical = canonicalTicker(symbol);
  if (!canonical) return [];
  try {
    const rows = await db
      .prepare("SELECT DISTINCT host FROM portfolio_news_domains WHERE ticker = ? ORDER BY host LIMIT 3")
      .bind(canonical)
      .all<{ host?: string }>();
    return (rows?.results ?? [])
      .map((r) => (typeof r.host === "string" ? r.host.trim().toLowerCase() : ""))
      .filter((host) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(host));
  } catch {
    return [];
  }
}

export async function resolveCompanyLogo(
  rawTicker: string,
  options: { db?: D1Database; fetcher?: typeof fetch } = {},
): Promise<ResolvedCompanyLogo | null> {
  const variants = logoSymbolVariants(rawTicker);
  if (!variants.length) return null;
  const fetcher = options.fetcher ?? fetch;

  // 1. Primary: FMP (exact ticker first, then share-class punctuation variant)
  for (const variant of variants) {
    const hit = await fetchCandidate(
      `https://images.financialmodelingprep.com/symbol/${encodeURIComponent(variant)}.png`,
      "fmp",
      fetcher,
    );
    if (hit) return hit;
  }

  // 2. Fallback 1: Parqet 256px (prefers hyphenated class shares like BRK-B / CWEN-A)
  const parqetVariants = [...variants].sort((a, b) => Number(b.includes("-")) - Number(a.includes("-")));
  for (const variant of parqetVariants) {
    const hit = await fetchCandidate(
      `https://assets.parqet.com/logos/symbol/${encodeURIComponent(variant)}?format=png&size=256`,
      "parqet",
      fetcher,
    );
    if (hit) return hit;
  }

  // 3. Fallback 2: Elbstream 250px
  for (const variant of variants) {
    const hit = await fetchCandidate(
      `https://api.elbstream.com/logos/symbol/${encodeURIComponent(variant)}?format=png&size=250`,
      "elbstream",
      fetcher,
    );
    if (hit) return hit;
  }

  // 4. Fallback 3: Official company domain favicon (requires >= 32px to avoid 16x16 default globes)
  const hosts = await lookupKnownHosts(options.db, variants[0]!);
  for (const host of hosts) {
    const hit = await fetchCandidate(
      `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128`,
      "domain-favicon",
      fetcher,
      32,
    );
    if (hit) return hit;
  }

  return null;
}
