import { COMPANY_LAYER_STATUS_LABELS, type BusinessMapCompany, type BusinessMapCompanies, type CompanyLayerStatus, type CompanyLayerStatusCode } from './types/business-map-admin.ts';
import type { Layer } from '../../foundation/policy/features-contract.ts';

type CompanyState = Pick<BusinessMapCompany, 'latestPeriodEnd' | 'dataEnabled' | 'task' | 'collection' | 'publication' | 'features'>;
type GenerationState = Pick<BusinessMapCompanies, 'automaticCollection' | 'generation'>;
export type CompanyHealth = {
  latestEarningsRun?: string | null;
  latestBusinessRun?: string | null;
  latestValuationRun?: string | null;
  unverifiedForm: string | null;
};

const status = (code: CompanyLayerStatusCode, detail?: string): CompanyLayerStatus =>
  ({ code, label: COMPANY_LAYER_STATUS_LABELS[code], ...(detail ? { detail } : {}) });

const behind = (date: string | null | undefined, latest: string | null) =>
  !!date && !!latest && Date.parse(latest) - Date.parse(date) > 20 * 86_400_000;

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

export function companyLayerStatuses(company: CompanyState, settings: GenerationState, health?: CompanyHealth): Record<Layer, CompanyLayerStatus> {
  function researchStatus(key: keyof CompanyState["features"], latest: string | null | undefined, name: string) {
    const feature = company.features[key];
    const current = featureStatus(feature, settings.generation[key]);
    if (latest !== "failed" || (current.code !== "ready" && current.code !== "pending")) return current;
    const retained = feature.publishedAt ? "仍可查看此前发布的" + name + "。" : "暂无可用分析。";
    return status(feature.publishedAt ? "partial" : "failed", "最近一次" + name + "研究失败。" + retained);
  }
  return {
    map: mapStatus(company, settings.automaticCollection, health),
    filings: researchStatus("filings", health?.latestEarningsRun, "财报"),
    tree: researchStatus("tree", health?.latestBusinessRun, "公司业务"),
    valuation: !settings.generation.valuation
      ? status('paused', '公司估值自动复核已暂停')
      : researchStatus("valuation", health?.latestValuationRun, "公司估值"),
  };
}
