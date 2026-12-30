import type { InsiderLine, InsiderTransaction, InsiderTransactionCode } from "./events-contract.ts";

const CODES = new Set<InsiderTransactionCode>(["S", "P", "M", "F", "A", "G", "D", "C", "J", "X", "W", "I", "Z", "L", "U", "O", "E", "H", "K"]);

function blocks(xml: string, name: string): string[] {
  const out: string[] = [];
  const open = new RegExp(`<${name}(?:\\s[^>]*)?>`, "g");
  let match: RegExpExecArray | null;
  while ((match = open.exec(xml))) {
    const start = match.index + match[0].length;
    const end = xml.indexOf(`</${name}>`, start);
    if (end < 0) break;
    out.push(xml.slice(start, end));
    open.lastIndex = end;
  }
  return out;
}

const decode = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;|&apos;/g, "'").replace(/\s+/g, " ").trim();

function field(xml: string, name: string): string | null {
  const block = blocks(xml, name)[0];
  if (block == null) return null;
  const value = blocks(block, "value")[0];
  const text = decode((value ?? block).replace(/<[^>]+>/g, ""));
  return text || null;
}

const number = (s: string | null) => { if (s == null) return null; const n = Number(s.replace(/[,$\s]/g, "")); return Number.isFinite(n) ? n : null; };
const flag = (s: string | null) => s == null ? null : /^(1|true|yes)$/i.test(s) ? true : /^(0|false|no)$/i.test(s) ? false : null;

function line(xml: string, derivative: boolean): InsiderLine | null {
  const date = field(xml, "transactionDate");
  const code = field(xml, "transactionCode")?.toUpperCase() ?? null;
  const ad = field(xml, "transactionAcquiredDisposedCode")?.toUpperCase();
  const shares = number(field(xml, "transactionShares"));
  if (!date || !code || !CODES.has(code as InsiderTransactionCode) || (ad !== "A" && ad !== "D") || shares == null) return null;
  const ownership = field(xml, "directOrIndirectOwnership")?.toUpperCase() === "I" ? "I" : "D";
  return {
    date: date.slice(0, 10), code: code as InsiderTransactionCode, acquiredDisposed: ad, shares,
    price: number(field(xml, "transactionPricePerShare")), ownedAfter: number(field(xml, "sharesOwnedFollowingTransaction")), ownership, derivative,
  };
}

export function form4XmlUrl(archiveRoot: string, primaryDocument: string): string {
  return `${archiveRoot}/${primaryDocument.replace(/^xsl[^/]*\//i, "")}`;
}

export const normalizeCik = (cik: string | number | null | undefined) => cik == null ? null : String(cik).trim().replace(/^0+(?=\d)/, "") || null;

export function parseForm4(xml: string): InsiderTransaction | null {
  if (!/<ownershipDocument/i.test(xml)) return null;
  const issuer = blocks(xml, "issuer")[0] ?? "";
  const issuerCik = normalizeCik(field(issuer, "issuerCik"));
  const issuerTradingSymbol = field(issuer, "issuerTradingSymbol")?.toUpperCase() ?? null;
  const owner = blocks(xml, "reportingOwner")[0] ?? "";
  const ownerCik = field(owner, "rptOwnerCik")?.replace(/^0+/, "") ?? null;
  const ownerName = field(owner, "rptOwnerName");
  if (!ownerCik || !ownerName) return null;
  const relationship = blocks(owner, "reportingOwnerRelationship")[0] ?? "";
  const lines = [
    ...blocks(xml, "nonDerivativeTransaction").map(b => line(b, false)),
    ...blocks(xml, "derivativeTransaction").map(b => line(b, true)),
  ].filter((l): l is InsiderLine => l != null).sort((a, b) => a.date.localeCompare(b.date));
  const sum = (code: InsiderTransactionCode, ad: "A" | "D") => {
    const picked = lines.filter(l => !l.derivative && l.code === code && l.acquiredDisposed === ad);
    const shares = picked.reduce((s, l) => s + l.shares, 0);
    const priced = picked.filter(l => l.price != null);
    const pricedShares = priced.reduce((s, l) => s + l.shares, 0);
    const money = priced.length === picked.length ? priced.reduce((s, l) => s + l.shares * l.price!, 0) : null;
    return shares > 0 ? { shares, pricedShares, money, averagePrice: money == null ? null : money / shares } : null;
  };
  const sold = sum("S", "D"), bought = sum("P", "A");
  const exercised = lines.filter(l => !l.derivative && l.code === "M" && l.acquiredDisposed === "A").reduce((s, l) => s + l.shares, 0);
  const direct = lines.filter(l => !l.derivative && l.ownership === "D" && l.ownedAfter != null);
  const heldAfter = direct.length ? direct[direct.length - 1].ownedAfter : lines.find(l => !l.derivative && l.ownedAfter != null)?.ownedAfter ?? null;
  const footnotes = blocks(xml, "footnote").map(f => decode(f.replace(/<[^>]+>/g, ""))).filter(Boolean).slice(0, 40);
  const adopted = footnotes.map(f => /adopted\s+(?:on\s+)?([A-Z][a-z]+ \d{1,2}, \d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})/.exec(f)?.[1]).find(Boolean) ?? null;
  const planFlag = flag(field(xml, "aff10b5One"));
  return {
    completeTransaction: blocks(xml, "reportingOwner").length === 1 &&
      (xml.match(/<(?:nonDerivative|derivative)Transaction\b/g) ?? []).length === 1 &&
      /<directOrIndirectOwnership>\s*<value>[DI]<\/value>/.test(xml) &&
      /<securityTitle>\s*<value>[^<]+<\/value>/.test(xml) &&
      (!lines[0]?.derivative || /<derivativeTransaction>\s*<securityTitle>\s*<value>restricted stock units?<\/value>/i.test(xml)),
    issuerCik, issuerTradingSymbol, ownerCik, ownerName, title: field(relationship, "officerTitle"),
    isDirector: flag(field(relationship, "isDirector")) === true, isOfficer: flag(field(relationship, "isOfficer")) === true, isTenPercentOwner: flag(field(relationship, "isTenPercentOwner")) === true,
    rule10b51: planFlag ?? (footnotes.some(f => /10b5-1/i.test(f)) ? true : null),
    planAdoptedOn: adopted ? isoDate(adopted) : null,
    securityTitle: field(blocks(xml, "nonDerivativeTransaction")[0] ?? xml, "securityTitle") ?? "Common Stock",
    lines, sold: sold && { shares: sold.shares, proceeds: sold.money, averagePrice: sold.averagePrice, pricedShares: sold.pricedShares }, bought: bought && { shares: bought.shares, cost: bought.money, averagePrice: bought.averagePrice, pricedShares: bought.pricedShares },
    exercised, heldAfter, footnotes,
  };
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
function isoDate(text: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (us) return `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
  const long = /^([A-Z][a-z]+) (\d{1,2}), (\d{4})$/.exec(text);
  if (!long) return null;
  const month = MONTHS.indexOf(long[1].toLowerCase());
  return month < 0 ? null : `${long[3]}-${String(month + 1).padStart(2, "0")}-${long[2].padStart(2, "0")}`;
}
