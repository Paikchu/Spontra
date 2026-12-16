import { COMPANY_LAYER_STATUS_LABELS, type BusinessMapCompany, type BusinessMapCompanies, type CompanyLayerStatus, type CompanyLayerStatusCode } from './types/business-map-admin.ts';
import type { ValuationInput } from "../../agents/company/valuation/input.ts";
import type { Layer } from '../../foundation/policy/features-contract.ts';

type CompanyState = Pick<BusinessMapCompany, 'latestPeriodEnd' | 'dataEnabled' | 'task' | 'collection' | 'publication' | 'features'>;
type GenerationState = Pick<BusinessMapCompanies, 'automaticCollection' | 'generation'>;
export type CompanyHealth = {
  failedDisclosure?: string | null;
  failedDisclosureDate?: string | null;
  filingBudgetExhausted?: number;
  unverifiedForm: string | null;
  valuationPeriod: string | null;
  valuationMissing?: string | null;
  valuationStatus: string | null;
  attemptStatus: string | null;
  attemptResult: string | null;
};

export const financialFieldLabels: Record<string, string> = {
  revenue_ttm: "近四季营收", operating_income_ttm: "近四季营业利润", net_income_ttm: "近四季净利润",
  cfo_ttm: "近四季经营现金流", capex_ttm: "近四季资本开支", cash: "期末现金", debt: "期末借款",
  shares_diluted_weighted: "当季稀释股数",
};

/** A historical value or a fact in another currency cannot fill a current-period input. */
export function checkFinancialInputs(input: Pick<ValuationInput, 'missing'|'releaseMissing'|'facts'|'financialPeriodEnd'|'currency'>) {
  const missing: string[] = [], supplemental: string[] = [];
  for (const [id,label] of Object.entries(financialFieldLabels)) {
    const fact = input.facts.find(f => f.id === id);
    if (input.missing.includes(id) || input.releaseMissing?.includes(id) || !fact || !Number.isFinite(fact.value)
      || fact.periodEnd !== input.financialPeriodEnd || !fact.sourceRefs.length
      || (id === 'shares_diluted_weighted' ? fact.unit !== 'shares' || fact.periodType !== 'quarter' || fact.value <= 0 : fact.currency !== input.currency)) {
      missing.push(label);
    } else if (fact.sourceRefs.some(ref => ref.startsWith("424B4:table-"))) supplemental.push(label);
  }
  const leases = [...new Set(input.missing.map(field => field.split(":")[0]).flatMap(id =>
    id === "finance_leases" ? ["融资租赁"] : id === "operating_leases" ? ["经营租赁"] : []))];
  return { missing, supplemental, leases };
}

const status = (code: CompanyLayerStatusCode, detail?: string): CompanyLayerStatus =>
  ({ code, label: COMPANY_LAYER_STATUS_LABELS[code], ...(detail ? { detail } : {}) });

const behind = (date: string | null | undefined, latest: string | null) =>
  !!date && !!latest && Date.parse(latest) - Date.parse(date) > 20 * 86_400_000;

/** A completed attempt may have only recorded an input fingerprint or kept an older report. */
export function valuationIssue(health: Omit<CompanyHealth, 'unverifiedForm'>): CompanyLayerStatus | null {
  const retained = health.valuationStatus === 'ready' && health.valuationPeriod
    ? `保留截至 ${health.valuationPeriod} 的估值。` : '尚无通过核验的估值。';
  if (health.attemptStatus === 'failed') return status('failed', '最近一次估值失败。' + retained);
  if (health.attemptStatus === 'empty' || health.attemptResult === 'insufficient' || health.valuationStatus === 'insufficient') {
    return status('partial', '最近一次评估未形成完整结论。' + retained);
  }
  return null;
}

function mapStatus(company: CompanyState, automatic: boolean, health?: CompanyHealth): CompanyLayerStatus {
  if (!company.dataEnabled) return status('disabled');
  const { task, collection, publication } = company;
  if (task?.status === 'running' || task?.status === 'cancel_requested' || collection?.status === 'running') return status('running');
  if (!automatic) return status('paused');
  if (task?.status === 'queued' || collection?.status === 'queued' || collection?.status === 'retry') return status('queued');
  const taskCurrent = task && (!collection || task.updatedAt >= collection.updatedAt);
  if ((taskCurrent && task.status === 'failed') || collection?.status === 'unavailable' || collection?.status === 'failed' || publication.status === 'unavailable') return status('failed');
  const published = publication.periods[0];
  if (publication.status === 'ready' && behind(published, company.latestPeriodEnd)) {
    return status('outdated', `已披露至 ${company.latestPeriodEnd}，完整报表仍为 ${published}。`);
  }
  if (health?.unverifiedForm && published) {
    return status('partial', `${published} 的 ${health.unverifiedForm} 未通过金额核验，当前保留业绩公告数据。`);
  }
  if (taskCurrent && task.status === 'partial') return status('partial');
  if (publication.status === 'ready') return status(publication.outdated ? 'outdated' : 'ready');
  return status('pending');
}

function featureStatus(feature: BusinessMapCompany['features'][keyof BusinessMapCompany['features']], automatic: boolean): CompanyLayerStatus {
  if (feature.failure) return status('failed');
  if (!feature.on) return status('disabled');
  if (feature.run === 'running') return status('running');
  if (!automatic) return status('paused');
  const retry = feature.retries?.[0];
  if (feature.run === 'queued' && retry) {
    return { ...status('retrying', `${retry.reason} 已失败 ${retry.attempts} 次。`), retryAt: retry.at };
  }
  if (feature.run === 'queued') return status('queued');
  return status(feature.publishedAt ? 'ready' : 'pending');
}

/** Live work takes priority over an older publication; an old failed task cannot override newer successful collection. */
export function companyLayerStatuses(company: CompanyState, settings: GenerationState, health?: CompanyHealth): Record<Layer, CompanyLayerStatus> {
  let filings = featureStatus(company.features.filings, settings.generation.filings);
  if (health?.failedDisclosure && (filings.code === 'ready' || filings.code === 'pending')) {
    const title = [health.failedDisclosureDate, health.failedDisclosure].filter(Boolean).join(' ');
    const why = health.filingBudgetExhausted ? "解读已用完分析预算，未通过最终检查。" : "解读未完成。";
    const retained = company.features.filings.publishedAt ? "仍可查看此前发布的解读。" : "暂无可用解读。";
    filings = status(company.features.filings.publishedAt ? "partial" : "failed", title + " 的" + why + retained);
  }
  let valuation = featureStatus(company.features.valuation, settings.generation.valuation);
  if (health && (valuation.code === 'ready' || valuation.code === 'pending')) {
    const issue = valuationIssue(health);
    if (issue) {
      valuation = issue;
    } else if (behind(health.valuationPeriod, company.latestPeriodEnd)) {
      valuation = status("outdated", `最新财季为 ${company.latestPeriodEnd}。保留截至 ${health.valuationPeriod} 的估值。`);
    } else if (health.valuationMissing) {
      const fields = health.valuationMissing.split(",").map(id => financialFieldLabels[id]).filter(Boolean);
      if (fields.length) valuation = status("partial", `已发布估值的输入缺少${fields.join("、")}。补齐数据后需重新评估。`);
    }
  }
  return {
    map: mapStatus(company, settings.automaticCollection, health),
    filings,
    tree: featureStatus(company.features.tree, settings.generation.tree),
    valuation,
  };
}
