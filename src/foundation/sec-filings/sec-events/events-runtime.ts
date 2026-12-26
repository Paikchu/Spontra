import { z } from "zod";
import type { CompanyEvent, EventClass, EventForm, EventImportance, EventsPublication, OfferingForm, ProxyForm } from "./events-contract.ts";
import { TICKER_PATTERN } from "../../financials/runtime/policy.ts";

export const OFFERING_FORMS: readonly OfferingForm[] = ["S-3", "S-3/A", "S-3ASR", "F-3", "F-3/A", "F-3ASR", "424B1", "424B2", "424B3", "424B4", "424B5", "424B7", "FWP"];
export const PROXY_FORMS: readonly ProxyForm[] = ["DEF 14A", "DEFM14A"];
export const EVENT_FORMS: readonly EventForm[] = ["8-K", "8-K/A", "6-K", "6-K/A", "4", "4/A", ...OFFERING_FORMS, ...PROXY_FORMS];

export const isInsiderForm = (form: string) => form === "4" || form === "4/A";
export const isOfferingForm = (form: string): form is OfferingForm => (OFFERING_FORMS as readonly string[]).includes(form);
export const isProxyForm = (form: string): form is ProxyForm => (PROXY_FORMS as readonly string[]).includes(form);
export const isProspectusSupplement = (form: string) => /^424B\d$/.test(form);
export const PROGRAM_ISSUER_OFFERINGS = 12;
export const PROGRAM_ISSUER_WINDOW_DAYS = 30;

export function isProgramIssuer(events: readonly CompanyEvent[]): boolean {
  const dates = events.filter(e => isOfferingForm(e.form)).map(e => Date.parse(e.filedAt)).sort((a, b) => b - a);
  if (dates.length <= PROGRAM_ISSUER_OFFERINGS) return false;
  return dates[0]! - dates[PROGRAM_ISSUER_OFFERINGS]! <= PROGRAM_ISSUER_WINDOW_DAYS * 86_400_000;
}

const ITEM_CLASS: Array<[RegExp, EventClass]> = [
  [/^2\.02$/, "earnings"],
  [/^5\.02$/, "executive"],
  [/^(2\.01|1\.01|2\.05|2\.06)$/, "deal"],
  [/^(2\.03|2\.04|3\.02|3\.03)$/, "financing"],
  [/^5\.07$/, "vote"],
  [/^(1\.05|8\.01)$/, "legal"],
  [/^(7\.01|1\.02|1\.03|3\.01|4\.01|4\.02|5\.01|5\.03|5\.04|5\.05|5\.06|5\.08|6\.0\d|9\.01)$/, "other"],
];

export function parseItems(items: string): string[] {
  return [...new Set(items.split(/[,\s;]+/).map(s => s.trim()).filter(s => /^\d\.\d\d$/.test(s)))];
}

export function classifyEvent(form: string, items: string[], description = ""): EventClass {
  if (isInsiderForm(form)) return "insider";
  if (isOfferingForm(form)) return "financing";
  if (isProxyForm(form)) return "vote";
  const text = description.toLowerCase();
  const buyback = /buyback|repurchase|dividend|回购|分红|股息/.test(text);
  const legal = /litigation|lawsuit|settlement|investigation|subpoena|cybersecurity|诉讼|和解|调查/.test(text);
  for (const [pattern, cls] of ITEM_CLASS) {
    const hit = items.find(item => pattern.test(item));
    if (!hit) continue;
    if (hit === "8.01") return buyback ? "capital_return" : legal ? "legal" : "other";
    if (hit === "7.01" && /guidance|outlook|指引|展望/.test(text)) return "guidance";
    return cls;
  }
  if (buyback) return "capital_return";
  if (legal) return "legal";
  return "other";
}

const FORM_ONLY = /^(?:form\s+)?(?:8-k|6-k|4|[sf]-3(?:asr)?|424b\d|fwp|def\s?14a|defm14a)(?:\/a)?$/i;
const GENERIC_DESCRIPTION = /^(?:primary document|ownership document|current report|statement of changes in beneficial ownership(?: of securities)?)$/i;

export function filingDocumentTitle(event: { description?: string | null; title?: string | null }): string | null {
  const raw = (event.title ?? "").trim() || (event.description ?? "").trim();
  if (!raw || FORM_ONLY.test(raw) || GENERIC_DESCRIPTION.test(raw) || /^(?:8-K|6-K|FORM)\b/i.test(raw)) return null;
  return raw.slice(0, 300);
}

export function indexPrimaryDescription(html: string): string | null {
  const row = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let match: RegExpExecArray | null;
  while ((match = row.exec(html))) {
    const cells = [...match[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(cell =>
      cell[1].replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/\s+/g, " ").trim());
    if (cells.length < 4 || cells[0] !== "1") continue;
    const description = cells[1] ?? "";
    const type = cells[3] ?? "";
    if (!description || FORM_ONLY.test(description) || GENERIC_DESCRIPTION.test(description)) return null;
    if (description.toUpperCase() === type.toUpperCase() || /^(?:8-K|6-K|FORM)\b/i.test(description)) return null;
    return description.slice(0, 300);
  }
  return null;
}

export const INSIDER_MATERIAL_VALUE_USD = 1_000_000;
export const INSIDER_VALUE_WINDOW_DAYS = 30;

const HOLDINGS_NOTE = /^\s*(?:\(\d+\)|\d+[.)])?\s*includes\b/i;
const insiderTexts = (event: CompanyEvent) => [
  ...(event.insider?.footnotes ?? []), event.description, event.title,
  event.summary?.headline,
  ...(event.summary?.bullets?.flatMap(bullet => [bullet.label, bullet.detail]) ?? []),
  ...((event.summary as (CompanyEvent["summary"] & { points?: string[] }))?.points ?? []),
].filter((text): text is string => !!text && !HOLDINGS_NOTE.test(text));

export function isEsppTransaction(event: CompanyEvent): boolean {
  if (event.class !== "insider" || isOpenMarketInsiderTrade(event) !== "buy" || (event.insider?.sold?.shares ?? 0) > 0) return false;
  if (event.insider?.espp === true) return true;
  return [...insiderTexts(event), event.insider?.securityTitle]
    .some(text => /employee\s+stock\s+purchase\s+plan|\bespp\b/i.test(text ?? ""));
}

export function isTaxWithholdingSale(event: CompanyEvent): boolean {
  if (event.class !== "insider" || isOpenMarketInsiderTrade(event) !== "sell") return false;
  if (event.insider?.taxWithholding === true) return true;
  const texts = insiderTexts(event);
  const taxSale = /(?:sale\s+of\s+shares|shares\s+sold|sold)\b[^.]*\b(?:solely\s+|purely\s+)?to\s+(?:pay|satisfy|cover|fund)\s+(?:the\s+)?(?:reporting\s+person['’]s\s+)?tax\s+(?:liability|withholding|obligations?)|\bsolely\s+to\s+(?:pay|satisfy|cover|fund)\s+(?:the\s+)?tax\s+(?:liability|withholding|obligations?)|\bto\s+(?:satisfy|cover)\s+(?:the\s+reporting\s+person['’]s\s+)?tax\s+withholding\s+obligations?\b/i;
  const cashSale = /\bsell\s+shares\s+for\s+cash\b|\brepresents\s+the\s+sale\s+of\s+shares\s+in\s+(?:the\s+)?open\s+market\b/i;
  if (texts.some(text => /\bsell\s+shares\s+for\s+cash\b/i.test(text) || (cashSale.test(text) && !taxSale.test(text)))) return false;
  return texts.some(text => !/shares\s+withheld|withheld\s+by\s+the\s+issuer/i.test(text) && taxSale.test(text));
}

export function isPlannedInsiderTrade(event: CompanyEvent): boolean {
  return event.class === "insider" && (event.insider?.rule10b51 === true
    || [...(event.insider?.footnotes ?? []), event.description].some(text => /\b10b5-?1\b/i.test(text)));
}

export function isOpenMarketInsiderTrade(event: CompanyEvent): "buy" | "sell" | null {
  if (event.class !== "insider" || !event.insider) return null;
  const { sold, bought } = event.insider;
  if (sold && sold.shares > 0 && bought && bought.shares > 0) {
    const compareMoney = sold.proceeds != null && bought.cost != null && (sold.proceeds > 0 || bought.cost > 0);
    return (compareMoney ? sold.proceeds! >= bought.cost! : sold.shares >= bought.shares) ? "sell" : "buy";
  }
  return sold && sold.shares > 0 ? "sell" : bought && bought.shares > 0 ? "buy" : null;
}

function insiderTradeValueUsd(event: CompanyEvent): number | null {
  if (!isOpenMarketInsiderTrade(event)) return 0;
  const { sold, bought } = event.insider!;
  if ((sold && sold.proceeds == null) || (bought && bought.cost == null)) return null;
  return (sold ? sold.proceeds! : 0) + (bought ? bought.cost! : 0);
}

function isKeyInsiderRole(title: string | null | undefined): boolean {
  if (!title) return false;
  if (/chief executive officer|\bceo\b|chief financial officer|\bcfo\b|\bchairman\b|\bchairwoman\b|\bchairperson\b|董事长|董事会主席|首席执行官|首席财务官/i.test(title)) return true;
  return !/\bvice[\s-]+president\b|\b(?:vp|svp|evp)\b/i.test(title) && /^\s*(?:co-)?president(?:\s*(?:and|&|\/)\s*(?:chief\s+\w+\s+officer|c[eo]o|director|officer|chairman|chairwoman|chairperson))?\s*$/i.test(title.replace(/\./g, ""));
}

function insiderWindowValueUsd(event: CompanyEvent, events?: readonly CompanyEvent[], windowDays = INSIDER_VALUE_WINDOW_DAYS): number | null {
  if (isEsppTransaction(event) || isTaxWithholdingSale(event) || !isOpenMarketInsiderTrade(event)) return 0;
  if (!events?.length) return insiderTradeValueUsd(event);
  const seen = new Set<string>();
  const center = Date.parse(event.eventDate || event.filedAt);
  const windowMs = windowDays * DAY_MS;
  const trades = [event, ...events].flatMap(other => {
    if (seen.has(other.id)) return [];
    seen.add(other.id);
    const sameOwner = other.insider?.ownerCik ? other.insider.ownerCik === event.insider?.ownerCik : other.insider?.ownerName === event.insider?.ownerName;
    const time = Date.parse(other.eventDate || other.filedAt);
    return sameOwner && !isEsppTransaction(other) && !isTaxWithholdingSale(other) && isOpenMarketInsiderTrade(other)
      && Math.abs(time - center) <= windowMs ? [{ time, value: insiderTradeValueUsd(other) }] : [];
  }).sort((a, b) => a.time - b.time);
  if (trades.some(trade => trade.value == null)) return null;
  let maximum = 0, total = 0, right = 0;
  for (let left = 0; left < trades.length && trades[left].time <= center; left++) {
    const start = trades[left].time;
    while (right < trades.length && trades[right].time <= start + windowMs) total += trades[right++].value!;
    if (start + windowMs >= center) maximum = Math.max(maximum, total);
    total -= trades[left].value!;
  }
  return maximum;
}

export function eventImportance(event: CompanyEvent, events?: readonly CompanyEvent[]): EventImportance {
  if (event.class === "insider") {
    const value = insiderWindowValueUsd(event, events);
    return isOpenMarketInsiderTrade(event) && !isEsppTransaction(event) && !isTaxWithholdingSale(event)
      && ((value != null && value >= INSIDER_MATERIAL_VALUE_USD) || isKeyInsiderRole(event.insider?.title)) ? "key" : "routine";
  }
  if (isOfferingForm(event.form)) {
    if (events && isProgramIssuer(events)) return "routine";
    return isProspectusSupplement(event.form) ? "key" : "normal";
  }
  if (event.class === "earnings" || event.class === "guidance" || event.class === "executive" || event.class === "vote") return "key";
  const current = event.form.startsWith("8-K") || event.form.startsWith("6-K");
  if (current && event.summary?.headline) return "key";
  if (current && !event.summary?.headline && !filingDocumentTitle(event)) return "routine";
  return "normal";
}

export function annotateEvent(event: Omit<CompanyEvent, "title" | "importance"> & { title?: string | null }): CompanyEvent {
  const title = filingDocumentTitle(event);
  const next: CompanyEvent = { ...event, title, importance: "normal" };
  return { ...next, importance: eventImportance(next) };
}

const text = (max: number) => z.string().max(max);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const https = z.string().url().max(500).refine(u => u.startsWith("https://"), "https only");
const finite = z.number().finite();

const insiderLine = z.object({
  date, code: z.enum(["S", "P", "M", "F", "A", "G", "D", "C", "J", "X", "W", "I", "Z", "L", "U", "O", "E", "H", "K"]),
  acquiredDisposed: z.enum(["A", "D"]), shares: finite.nonnegative(), price: finite.nonnegative().nullable(), ownedAfter: finite.nullable(),
  ownership: z.enum(["D", "I"]), derivative: z.boolean(),
});
const insider = z.object({
  issuerCik: z.string().regex(/^\d{1,10}$/).nullable().optional(), issuerTradingSymbol: text(20).nullable().optional(),
  ownerCik: text(20), ownerName: text(160), title: text(120).nullable(), isDirector: z.boolean(), isOfficer: z.boolean(), isTenPercentOwner: z.boolean(),
  rule10b51: z.boolean().nullable(), planAdoptedOn: date.nullable(), securityTitle: text(120), lines: z.array(insiderLine).max(200),
  sold: z.object({ shares: finite.nonnegative(), proceeds: finite.nonnegative().nullable(), averagePrice: finite.nonnegative().nullable(), pricedShares: finite.nonnegative().optional() }).nullable(),
  bought: z.object({ shares: finite.nonnegative(), cost: finite.nonnegative().nullable(), averagePrice: finite.nonnegative().nullable(), pricedShares: finite.nonnegative().optional() }).nullable(),
  exercised: finite.nonnegative(), heldAfter: finite.nullable(), footnotes: z.array(text(2000)).max(40),
  espp: z.boolean().optional(), taxWithholding: z.boolean().optional(),
});
const summary = z.object({
  headline: z.string(), bullets: z.array(z.object({ label: z.string(), detail: z.string(), importance: z.enum(["high", "medium", "low"]) })).max(12),
  analystView: z.string(), eventCategory: z.enum(["earnings_update", "guidance", "m&a", "executive", "legal", "other"]).nullable(), generatedAt: z.string().max(40),
});
const event = z.object({
  id: text(40), ticker: z.string().regex(TICKER_PATTERN), form: z.enum(EVENT_FORMS as [EventForm, ...EventForm[]]), filedAt: date, eventDate: date,
  items: z.array(z.string().regex(/^\d\.\d\d$/)).max(20),
  class: z.enum(["earnings", "guidance", "executive", "insider", "deal", "financing", "capital_return", "vote", "legal", "other"]),
  description: text(300), title: text(300).nullable().optional(), importance: z.enum(["key", "normal", "routine"]).optional(),
  edgarUrl: https, documentUrl: https,
  exhibits: z.array(z.object({ type: text(20), title: text(200), url: https })).max(30),
  summary: summary.nullable(), insider: insider.nullable(),
});
export const eventsPublicationSchema = z.object({
  schemaVersion: z.literal("events.v1"), ticker: z.string().regex(TICKER_PATTERN), checkedAt: z.string().max(40),
  events: z.array(event).max(400), pendingInsider: z.number().int().nonnegative(),
});

export function readEventsPublication(value: unknown, ticker: string): EventsPublication | null {
  const parsed = eventsPublicationSchema.safeParse(value);
  if (!parsed.success || parsed.data.ticker !== ticker) return null;
  const events = parsed.data.events.filter(e => e.ticker === ticker && (isInsiderForm(e.form) ? e.class === "insider" : e.class !== "insider"))
    .sort((a, b) => b.filedAt.localeCompare(a.filedAt) || b.eventDate.localeCompare(a.eventDate))
    .map(event => annotateEvent(event));
  return { ...parsed.data, events: events.map(event => ({ ...event, importance: eventImportance(event, events) })) };
}

export function trimEventsForRail(publication: EventsPublication): EventsPublication {
  return {
    ...publication,
    events: publication.events.map(event => {
      const t = event.insider;
      if (!t || (t.lines.length === 0 && t.footnotes.length === 0)) return event;
      const planned = isPlannedInsiderTrade(event);
      const espp = isEsppTransaction(event);
      const taxWithholding = isTaxWithholdingSale(event);
      return {
        ...event,
        insider: {
          ...t,
          rule10b51: planned ? true : t.rule10b51,
          ...(espp ? { espp: true } : {}),
          ...(taxWithholding ? { taxWithholding: true } : {}),
          lines: [],
          footnotes: [],
        },
      };
    }),
  };
}

const DAY_MS = 86_400_000;
