import { isLocale, type Locale } from "@/src/lib/locale";

export type { Locale };

const STORAGE_KEY = "business-map-locale";

function fromBrowser(): Locale {
  const languages = typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
  return languages.some(l => /^zh\b/i.test(l ?? "")) ? "zh-CN" : "en";
}

function resolveLocale(): Locale {
  if (typeof window === "undefined") return "en";
  try {
    const param = new URLSearchParams(location.search).get("lang");
    if (isLocale(param)) { localStorage.setItem(STORAGE_KEY, param); return param; }
    const saved = localStorage.getItem(STORAGE_KEY);
    return isLocale(saved) ? saved : fromBrowser();
  } catch {
    return fromBrowser();
  }
}

const current: Locale = resolveLocale();
if (typeof document !== "undefined") document.documentElement.lang = current;

export const getLocale = (): Locale => current;

type Message = string | ((...args: never[]) => string);

export function messages<E extends Record<string, Message>>(en: E, zh: NoInfer<{ [K in keyof E]: E[K] }>): E {
  const table: Record<Locale, E> = { en, "zh-CN": zh };
  return new Proxy(en, { get: (_, key) => table[current][key as keyof E] });
}
