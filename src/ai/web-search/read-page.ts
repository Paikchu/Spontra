export const EXCLUDED_HOSTS = ["reddit.com", "youtube.com", "quora.com", "x.com", "twitter.com", "facebook.com", "tiktok.com", "ycharts.com", "macrotrends.net", "stocktwits.com", "pinterest.com"];
export const WEB_SCOPE = (ticker: string) => ({ scope: `spontra:analyst:${ticker}`, maxAgeMs: 7 * 24 * 60 * 60_000 });

export function stripInstructions(text: string): string {
  return text.split("\n").filter(line => !/^\s*(?:(?:please\s+)?(?:ignore|disregard|forget)\b.*(?:instructions|prompt|rules)|(?:you are|you're|as an?)\s+(?:an?\s+)?(?:ai|assistant|language model|llm)\b|system prompt|assistant:|\[inst\]|<\|)/i.test(line)).join("\n");
}

export const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url.slice(0, 40); } };
