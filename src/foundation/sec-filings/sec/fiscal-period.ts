import type { SecFiscalPeriod, SecFiling } from '../report-contract.ts';

const periodic = (form: string) => /^(10-Q|10-K|20-F|40-F)(\/A)?$/.test(form);

function focusFits(form: string, period: string): boolean {
  if (!/^(FY|Q[1-4]|H[12]|M9)$/.test(period)) return false;
  if (/^(10-K|20-F|40-F)/.test(form)) return period === 'FY';
  return !/^10-Q/.test(form) || /^Q[1-3]$/.test(period);
}

export function parseFiscalPeriod(html: string, filing: Pick<SecFiling, "form" | "reportDate" | "accessionNumber" | "documentUrl">): SecFiscalPeriod | null {
  if (!periodic(filing.form)) return null;
  const contexts = new Map<string, Map<string, Set<string>>>();
  const attr = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag)?.[1];
  const stack: { attributes: string; start: number }[] = [];
  for (const token of html.matchAll(/<\/?ix:nonNumeric\b[^>]*>/gi)) {
    if (!token[0].startsWith('</')) { stack.push({ attributes: token[0], start: token.index! + token[0].length }); continue; }
    const opening = stack.pop();
    if (!opening) continue;
    const name = attr(opening.attributes, 'name');
    const context = attr(opening.attributes, 'contextRef');
    if (!name?.startsWith('dei:Document') || !context) continue;
    let value = html.slice(opening.start, token.index).replace(/<[^>]*>/g, '').replace(/&#(x[\da-f]+|\d+);/gi, (_, n: string) => String.fromCodePoint(n[0].toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : Number(n))).replace(/&nbsp;/g, ' ').trim();
    if (name === 'dei:DocumentPeriodEndDate' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      const date = /^(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s+(\d{4})$/i.exec(value);
      if (date) {
        const month = ['january','february','march','april','may','june','july','august','september','october','november','december'].indexOf(date[1].toLowerCase()) + 1;
        value = `${date[3]}-${String(month).padStart(2, '0')}-${date[2].padStart(2, '0')}`;
      }
    }
    if (name === 'dei:DocumentTransitionReport') {
      if (value === '☐') value = 'false';
      if (value === '☒' || value === '☑') value = 'true';
    }
    const facts = contexts.get(context) ?? new Map<string, Set<string>>();
    const values = facts.get(name) ?? new Set<string>();
    values.add(value); facts.set(name, values); contexts.set(context, facts);
  }
  const found: SecFiscalPeriod[] = [];
  for (const facts of contexts.values()) {
    const one = (name: string) => { const values = facts.get(`dei:${name}`); return values?.size === 1 ? [...values][0] : undefined; };
    const year = one('DocumentFiscalYearFocus');
    const period = one('DocumentFiscalPeriodFocus');
    const end = one('DocumentPeriodEndDate');
    const transition = one('DocumentTransitionReport');
    if (!year || !/^20\d{2}$/.test(year) || !period || !focusFits(filing.form, period) || end !== filing.reportDate) continue;
    if (transition === 'true' || transition === '1' || (facts.has('dei:DocumentTransitionReport') && transition === undefined)) continue;
    found.push({ fiscalYear: Number(year), fiscalPeriod: period as SecFiscalPeriod['fiscalPeriod'], periodEnd: end, source: 'sec_dei', sourceAccession: filing.accessionNumber, sourceUrl: filing.documentUrl });
  }
  if (!found.length || found.some(value => value.fiscalYear !== found[0].fiscalYear || value.fiscalPeriod !== found[0].fiscalPeriod)) return null;
  return found[0];
}
