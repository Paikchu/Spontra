import { isLocale, type Locale } from "@/src/lib/locale";

export type { Locale };

/**
 * React-free core, safe to import from model code that also runs in a Worker (it resolves to "en" there).
 *
 * The reader's interface language. One value for the page, read from `?lang=`, then the saved choice, then the
 * browser's languages. Text and number forms read it when they are produced. Home remounts on a switch. The company
 * page stays mounted: it refetches translated prose in place, and any memo that formats with `getLocale()` lists the
 * locale among its dependencies so the previous language does not survive.
 */
const STORAGE_KEY = "business-map-locale";

function fromBrowser(): Locale {
  const languages = typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
  return languages.some(l => /^zh\b/i.test(l ?? "")) ? "zh-CN" : "en";
}

function resolve(): Locale {
  if (typeof window === "undefined") return "en";
  try {
    const param = new URLSearchParams(location.search).get("lang");
    if (isLocale(param)) { localStorage.setItem(STORAGE_KEY, param); return param; }
    const saved = localStorage.getItem(STORAGE_KEY);
    if (isLocale(saved)) return saved;
  } catch {
    /* Storage may be disabled. */
  }
  return fromBrowser();
}

const current: Locale = resolve();
if (typeof document !== "undefined") document.documentElement.lang = current;

export const getLocale = (): Locale => current;

/**
 * Every table made by messages(), kept only while an audit is collecting them (scripts/checks/check-i18n.ts sets
 * the flag before loading the modules), so the page itself holds no second reference.
 */
type MessageTable = { kind: "messages"; origin: string; en: Record<string, unknown>; zh: Record<string, unknown> };
const AUDIT_KEY = "__spontraI18nAudit";
function register(en: Record<string, unknown>, zh: Record<string, unknown>) {
  const audit = (globalThis as Record<string, unknown>)[AUDIT_KEY] as MessageTable[] | undefined;
  if (!audit) return;
  const frame = new Error().stack?.split("\n").slice(3).find(line => !line.includes("/i18n/core")) ?? "";
  audit.push({ kind: "messages", origin: frame.trim(), en, zh });
}

/** A message is a label, or a function of the figures or names it carries. */
type Message = string | ((...args: never[]) => string);

/**
 * One area's labels in every locale. `en` defines the keys and each function's arguments; `zh` must give every key
 * with the same shape, so a missing translation fails the type check rather than showing at run time.
 *
 *   const m = messages({ load: "Load failed", severity: (n: number) => `Severity ${n}` },
 *                      { load: "加载失败",    severity: (n: number) => `严重度 ${n}` });
 *   m.load; m.severity(3);
 */
export function messages<E extends Record<string, Message>>(en: E, zh: NoInfer<{ [K in keyof E]: E[K] }>): E {
  const table: Record<Locale, E> = { en, "zh-CN": zh };
  register(en, zh);
  return new Proxy(en, { get: (_, key) => table[current][key as keyof E] });
}
