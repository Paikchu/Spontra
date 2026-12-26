import { D1CacheStore } from '../../storage/sec-cache.ts';

export const CALCULATION_VERSION = 'calculation.v2';
export const calculationCacheKey = (accession: string) => `sec:calculation:v2:${accession}`;

export type CalculationArc = { parent: string; child: string; weight: 1 | -1; order: number };
export type IncomeCalculation = { role: string; title: string; root: string; arcs: CalculationArc[]; labels: Record<string, string> };
export type RevenueStructure = { arcs: Array<{ role: string; parent: string; child: string; weight: 1 | -1 }>; labels: Record<string, string>; members: Record<string, string[]> };
export type StoredCalculation = { version: string; accession: string; calculation: IncomeCalculation | null; revenue: RevenueStructure | null };

type MetaRole = { parentTag?: unknown; weight?: unknown; order?: unknown; root?: unknown };
type MetaTag = { calculation?: Record<string, MetaRole>; presentation?: unknown; lang?: Record<string, { role?: { terseLabel?: unknown; label?: unknown } }> };
type MetaReport = { role?: unknown; shortName?: unknown; longName?: unknown; groupType?: unknown; order?: unknown };
type MetaLinks = { instance?: Record<string, { tag?: Record<string, MetaTag>; report?: Record<string, MetaReport> }> };

const qname = (key: string) => { const i = key.indexOf('_'); return i > 0 ? `${key.slice(0, i)}:${key.slice(i + 1)}` : key; };
const local = (concept: string) => concept.split(':').at(-1)!;
export const NET_ROOTS = ['NetIncomeLoss', 'ProfitLoss', 'IncomeLossFromContinuingOperations', 'NetIncomeLossAvailableToCommonStockholdersBasic'];
const STATEMENT_TITLE = /\b(?:operations|income|earnings|loss)\b/i;
const NOT_INCOME = /\b(?:cash flows?|balance sheets?|stockholders|shareholders|equity|parenthetical|segment)\b/i;
const clean = (value: unknown) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 160) : '';
export const REVENUE_TOTALS = ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'RevenueFromContractWithCustomerIncludingAssessedTax', 'SalesRevenueNet', 'RevenuesNetOfInterestExpense'];
const labelOf = (tag: MetaTag) => { const roles = tag.lang?.['en-us']?.role ?? tag.lang?.['en']?.role; return clean(roles?.terseLabel) || clean(roles?.label); };
export const tableName = (role: string) => role.split('/').at(-1)!;

export function parseIncomeCalculation(json: unknown): IncomeCalculation | null {
  for (const instance of Object.values((json as MetaLinks | null)?.instance ?? {})) {
    const reports = Object.values(instance?.report ?? {})
      .filter(r => r.groupType === 'statement' && typeof r.role === 'string')
      .map(r => ({ role: r.role as string, title: clean(r.shortName) || clean(r.longName), order: Number(r.order) || 0 }))
      .filter(r => STATEMENT_TITLE.test(r.title) && !NOT_INCOME.test(r.title))
      .sort((a, b) => a.order - b.order);
    const tags = instance?.tag ?? {};
    for (const report of reports) {
      const arcs: CalculationArc[] = [];
      const labels: Record<string, string> = {};
      for (const [key, tag] of Object.entries(tags)) {
        const entry = tag?.calculation?.[report.role];
        if (!entry) continue;
        const concept = qname(key);
        const label = labelOf(tag);
        if (label) labels[concept] = label;
        const weight = Number(entry.weight);
        if (entry.root === true || typeof entry.parentTag !== 'string' || (weight !== 1 && weight !== -1)) continue;
        arcs.push({ parent: qname(entry.parentTag), child: concept, weight: weight as 1 | -1, order: Number(entry.order) || 0 });
      }
      const parentOf = new Map(arcs.map(a => [a.child, a.parent]));
      const totals = [...new Set(arcs.map(a => a.parent))].filter(c => NET_ROOTS.includes(local(c)));
      const ancestorIsTotal = (c: string) => { for (let p = parentOf.get(c), guard = 0; p && guard < 50; p = parentOf.get(p), guard++) if (totals.includes(p)) return true; return false; };
      const root = totals.find(c => !ancestorIsTotal(c));
      if (root) return { role: report.role, title: report.title, root, arcs, labels };
    }
  }
  return null;
}

export function parseRevenueStructure(json: unknown): RevenueStructure | null {
  const arcs: RevenueStructure['arcs'] = [], labels: Record<string, string> = {}, members: Record<string, string[]> = {};
  for (const instance of Object.values((json as MetaLinks | null)?.instance ?? {})) {
    const tags = Object.entries(instance?.tag ?? {});
    const byRole = new Map<string, Array<{ parent: string; child: string; weight: 1 | -1 }>>();
    for (const [key, tag] of tags) for (const [role, entry] of Object.entries(tag?.calculation ?? {})) {
      const weight = Number(entry?.weight);
      if (typeof entry?.parentTag !== 'string' || (weight !== 1 && weight !== -1)) continue;
      byRole.set(role, [...(byRole.get(role) ?? []), { parent: qname(entry.parentTag), child: qname(key), weight: weight as 1 | -1 }]);
    }
    for (const [role, roleArcs] of byRole) {
      const open = roleArcs.map(a => a.parent).filter(p => REVENUE_TOTALS.includes(local(p))), seen = new Set<string>();
      while (open.length) {
        const parent = open.pop()!;
        if (seen.has(parent)) continue;
        seen.add(parent);
        for (const arc of roleArcs) if (arc.parent === parent) { arcs.push({ role, ...arc }); open.push(arc.child); }
      }
    }
    const concepts = new Set(arcs.flatMap(a => [a.parent, a.child]));
    const tables = new Set(tags.filter(([key]) => REVENUE_TOTALS.includes(local(qname(key)))).flatMap(([, tag]) => Array.isArray(tag?.presentation) ? tag.presentation.filter((r): r is string => typeof r === 'string') : []));
    for (const [key, tag] of tags) {
      if (concepts.has(qname(key))) { const label = labelOf(tag); if (label) labels[qname(key)] = label; }
      if (!key.endsWith('Member') || !Array.isArray(tag?.presentation)) continue;
      const shown = tag.presentation.filter((r): r is string => typeof r === 'string' && tables.has(r)).map(tableName);
      if (shown.length) members[qname(key)] = shown;
    }
  }
  return arcs.length || Object.keys(members).length ? { arcs, labels, members } : null;
}

export async function storedCalculation(db: D1Database, accession: string): Promise<StoredCalculation | null> {
  const record = await new D1CacheStore(db).getCache<StoredCalculation>(calculationCacheKey(accession));
  return record?.payload.version === CALCULATION_VERSION ? record.payload : null;
}
