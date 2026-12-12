/**
 * Reader locales and the number forms each one writes. Pure and worker-safe: nothing here reads a global,
 * so a caller states the locale on every call, and leaving it out keeps the English form Spontra Analysis
 * has always written.
 */
export type Locale = "en" | "zh-CN";
export const isLocale = (value: unknown): value is Locale => value === "en" || value === "zh-CN";

const SYMBOL: Record<string, string> = { USD: "$", EUR: "€", GBP: "£", JPY: "¥", CNY: "¥", HKD: "HK$", TWD: "NT$" };
const ZH_CURRENCY: Record<string, string> = {
  USD: "美元", EUR: "欧元", GBP: "英镑", JPY: "日元", CNY: "人民币", HKD: "港元", TWD: "新台币", CAD: "加元",
  AUD: "澳元", CHF: "瑞士法郎", KRW: "韩元", INR: "印度卢比", SEK: "瑞典克朗", DKK: "丹麦克朗", NOK: "挪威克朗",
  BRL: "巴西雷亚尔", MXN: "墨西哥比索", SGD: "新加坡元", ILS: "以色列新谢克尔",
};

const MINUS = "−";
const signOf = (value: number) => value < 0 ? MINUS : "";

const ZH_TIERS: ReadonlyArray<readonly [number, string]> = [[1, ""], [1e4, "万"], [1e8, "亿"], [1e12, "万亿"]];
const EN_TIERS: ReadonlyArray<readonly [number, string]> = [[1, ""], [1e3, "K"], [1e6, "M"], [1e9, "B"], [1e12, "T"]];

/**
 * A magnitude in the locale's counting units, without sign or currency: "75.7B" / "757亿".
 * English groups by thousands (K, M, B, T); Chinese by ten-thousands (万, 亿, 万亿) and keeps three significant digits.
 * A figure that rounds up to the next unit reads in that unit: 999.95M is "1.00B", never "1000M"; 9999.5万 is "1.00亿".
 */
export function compactNumber(abs: number, locale: Locale = "en"): string {
  const zh = locale === "zh-CN";
  const tiers = zh ? ZH_TIERS : EN_TIERS, step = zh ? 1e4 : 1e3;
  const digitsFor = (n: number, suffix: string) => zh ? (!suffix || n >= 100 ? 0 : n >= 10 ? 1 : 2) : (!suffix || n >= 100 ? 0 : 1);
  let tier = tiers.length - 1;
  while (tier > 0 && abs < tiers[tier]![0]) tier--;
  const [divisor, suffix] = tiers[tier]!;
  const n = abs / divisor, rounded = Number(n.toFixed(digitsFor(n, suffix)));
  if (rounded >= step && tier < tiers.length - 1) return (1).toFixed(2) + tiers[tier + 1]![1];
  // Rounding can carry a figure into the next band of digits (99.96M → 100M), which then takes that band's precision.
  return rounded.toFixed(digitsFor(rounded, suffix)) + suffix;
}

/** "$75.7B", "−$28.7B", "4.2B SEK" / "757亿美元", "−287亿美元", "42亿瑞典克朗". */
export function compactMoney(value: number, currency: string | null, locale: Locale = "en"): string {
  const text = compactNumber(Math.abs(value), locale);
  const code = currency ?? "USD";
  // A figure that rounds to zero carries no sign.
  const sign = /[1-9]/.test(text) ? signOf(value) : "";
  if (locale === "zh-CN") return sign + text + (ZH_CURRENCY[code] ?? ` ${code}`);
  const symbol = SYMBOL[code];
  return sign + (symbol ? symbol + text : `${text} ${code}`);
}

/** The currency's name as the locale writes it after an amount: "USD" / "美元". */
export const currencyName = (code: string, locale: Locale = "en") => locale === "zh-CN" ? ZH_CURRENCY[code] ?? code : code;

/** A per-share amount: "$1.24" / "1.24美元". */
export function perShare(value: number, currency: string | null = "USD", locale: Locale = "en"): string {
  const code = currency ?? "USD";
  const text = Math.abs(value).toFixed(2);
  if (locale === "zh-CN") return signOf(value) + text + (ZH_CURRENCY[code] ?? ` ${code}`);
  const symbol = SYMBOL[code];
  return signOf(value) + (symbol ? symbol + text : `${text} ${code}`);
}

/** Percentage points: "+1.5 pp" / "+1.5个百分点". `fixed: false` trims a trailing ".0"; `signed: false` drops the plus sign. */
export function points(value: number, locale: Locale = "en", options: { signed?: boolean; fixed?: boolean } = {}): string {
  const { signed = true, fixed = true } = options;
  const rounded = Number(value.toFixed(1));
  const abs = Math.abs(rounded);
  const body = fixed ? abs.toFixed(1) : String(abs);
  const sign = rounded < 0 ? MINUS : signed && rounded > 0 ? "+" : "";
  return sign + body + (locale === "zh-CN" ? "个百分点" : " pp");
}

/** A multiple: "2.60×" / "2.60倍". */
export const multiple = (body: string, locale: Locale = "en") => body + (locale === "zh-CN" ? "倍" : "×");

/** "2026.08" for a quarter end. */
export const shortPeriod = (end: string) => end.slice(0, 7).replace("-", ".");
/** "FY to 2026.08" / "截至 2026.08 财年": a four-quarter span ending at `end`. */
export const fiscalYearTo = (end: string, locale: Locale = "en") => locale === "zh-CN" ? `截至 ${shortPeriod(end)} 财年` : `FY to ${shortPeriod(end)}`;

/** Change labels: "YoY" / "同比", "QoQ" / "环比". */
export const yoyLabel = (locale: Locale = "en") => locale === "zh-CN" ? "同比" : "YoY";
export const qoqLabel = (locale: Locale = "en") => locale === "zh-CN" ? "环比" : "QoQ";
