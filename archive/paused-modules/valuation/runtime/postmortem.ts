import type { PostmortemEntry, ValuationFact, ValuationPublication } from "../contract.ts";

const DAY_MS = 86_400_000;
const MIN_PERIOD_GAP_DAYS = 60;

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const signedPct = (v: number) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)}%`;
const signedPp = (v: number) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)}pp`;

function elapsedNote(priorPeriodEnd: string, currentPeriodEnd: string, days: number): string {
  if (days >= 300) return `${priorPeriodEnd} → ${currentPeriodEnd}`;
  const months = Math.max(1, Math.round(days / 30.4));
  return `${priorPeriodEnd} → ${currentPeriodEnd} (${months}m interim check vs Year-1 forecast)`;
}

/**
 * Compares the most recent eligible prior ready FCFF publication's Year-1 base-case projections
 * (from a financial period at least 60 days earlier) against currently realized TTM facts
 * (revenue, operating margin, capex, and free cash flow).
 *
 * `error` convention:
 * - `operating_margin`: signed decimal difference (`actual - predicted`, e.g. +0.02 = +2.0pp)
 * - `revenue`, `capex`, `fcf`: signed relative error (`(actual - predicted) / |predicted|`)
 */
export function buildPostmortem(
  priorVersions: ValuationPublication[],
  currentFacts: ValuationFact[],
  currentPeriodEnd: string,
): PostmortemEntry[] {
  const currentMs = Date.parse(currentPeriodEnd);
  if (!Number.isFinite(currentMs)) return [];

  const eligible = priorVersions
    .filter(p => {
      if (p.reportStatus !== "ready") return false;
      if (p.model?.modelType !== "fcff") return false;
      if (p.model.scenarios.base.drivers.modelType !== "fcff") return false;
      if (!p.model.scenarios.base.result.yearly.length) return false;
      if (p.financialPeriodEnd >= currentPeriodEnd) return false;
      const priorMs = Date.parse(p.financialPeriodEnd);
      return Number.isFinite(priorMs) && (currentMs - priorMs) / DAY_MS >= MIN_PERIOD_GAP_DAYS;
    })
    .sort((a, b) =>
      b.financialPeriodEnd.localeCompare(a.financialPeriodEnd)
      || b.researchAsOf.localeCompare(a.researchAsOf)
      || b.generatedAt.localeCompare(a.generatedAt),
    );

  const prior = eligible[0];
  if (!prior?.model) return [];

  const baseDrivers = prior.model.scenarios.base.drivers;
  if (baseDrivers.modelType !== "fcff") return [];
  const baseResult = prior.model.scenarios.base.result;
  const year1 = baseResult.yearly[0];
  if (!year1) return [];

  const factValue = (id: string): number | null => {
    const f = currentFacts.find(item => item.id === id);
    return f && finite(f.value) ? f.value : null;
  };

  const elapsedDays = (currentMs - Date.parse(prior.financialPeriodEnd)) / DAY_MS;
  const windowLabel = elapsedNote(prior.financialPeriodEnd, currentPeriodEnd, elapsedDays);
  const entries: PostmortemEntry[] = [];

  // 1. Revenue (Year-1 projected vs realized TTM revenue)
  const predRevenue = finite(year1.revenue)
    ? year1.revenue
    : finite(baseDrivers.revenue0) && finite(baseDrivers.path.revenueGrowth[0])
      ? baseDrivers.revenue0 * (1 + baseDrivers.path.revenueGrowth[0]!)
      : null;
  const actualRevenue = factValue("revenue_ttm");
  if (predRevenue != null && actualRevenue != null && Math.abs(predRevenue) > 1e-6) {
    const error = (actualRevenue - predRevenue) / Math.abs(predRevenue);
    if (finite(error)) {
      const direction = Math.abs(error) < 0.02 ? "tracked closely in line with" : error > 0 ? `ran ${signedPct(error)} above` : `trailed ${signedPct(error)} below`;
      const action = Math.abs(error) < 0.02
        ? "keep baseline demand growth anchored to recent cadence"
        : error > 0
          ? "verify whether outperformance reflects durable volume/pricing before fading growth"
          : "avoid over-extrapolating prior growth rates without backlog or segment confirmation";
      entries.push({
        priorVersionId: prior.versionId,
        priorPeriodEnd: prior.financialPeriodEnd,
        realizedPeriodEnd: currentPeriodEnd,
        metric: "revenue",
        predicted: predRevenue,
        actual: actualRevenue,
        error,
        takeaway: `Realized TTM revenue (${windowLabel}) ${direction} the prior Year-1 base projection; ${action}.`,
      });
    }
  }

  // 2. Operating margin (Year-1 projected consolidated margin vs realized TTM operating margin)
  let predMargin: number | null = null;
  if (baseResult.segments?.length && predRevenue != null && predRevenue > 0) {
    const segEbit = baseResult.segments.reduce((sum, s) => sum + (s.yearly[0]?.operatingIncome ?? 0), 0);
    const unalloc = baseDrivers.unallocatedEbit?.[0] ?? 0;
    const combined = (segEbit + unalloc) / predRevenue;
    if (finite(combined)) predMargin = combined;
  } else if (finite(baseDrivers.path.operatingMargin[0])) {
    predMargin = baseDrivers.path.operatingMargin[0]!;
  }
  const actualMargin = factValue("operating_margin_ttm");
  if (predMargin != null && actualMargin != null) {
    const error = actualMargin - predMargin;
    if (finite(error)) {
      const direction = Math.abs(error) < 0.005 ? "matched" : error > 0 ? `beat by ${signedPp(error)}` : `missed by ${signedPp(error)}`;
      const action = Math.abs(error) < 0.005
        ? "maintain current cost-structure and operating-leverage assumptions"
        : error > 0
          ? "test whether margin expansion is structural mix shift or temporary expense timing"
          : "tighten margin expansion slope and audit depreciation or mix headwinds";
      entries.push({
        priorVersionId: prior.versionId,
        priorPeriodEnd: prior.financialPeriodEnd,
        realizedPeriodEnd: currentPeriodEnd,
        metric: "operating_margin",
        predicted: predMargin,
        actual: actualMargin,
        error,
        takeaway: `Realized TTM operating margin ${pct(actualMargin)} (${windowLabel}) ${direction} prior Year-1 projection ${pct(predMargin)}; ${action}.`,
      });
    }
  }

  // 3. Capital expenditure (Year-1 explicit capex vs realized TTM capex magnitude)
  const rawPredCapex = finite(year1.capex) ? year1.capex : finite(baseDrivers.path.capitalPlan?.capex[0]) ? baseDrivers.path.capitalPlan!.capex[0]! : null;
  const predCapex = rawPredCapex != null ? Math.abs(rawPredCapex) : null;
  const rawActualCapex = factValue("capex_ttm");
  const actualCapex = rawActualCapex != null ? Math.abs(rawActualCapex) : null;
  if (predCapex != null && actualCapex != null && predCapex > 1e-6) {
    const error = (actualCapex - predCapex) / predCapex;
    if (finite(error)) {
      const direction = Math.abs(error) < 0.05 ? "aligned with" : error > 0 ? `ran ${signedPct(error)} above` : `came in ${signedPct(error)} below`;
      const action = Math.abs(error) < 0.05
        ? "keep capital-intensity pacing aligned with disclosed guidance"
        : error > 0
          ? "stress-test higher multi-year capital intensity and delayed depreciation peaks"
          : "confirm whether lower spend reflects capital discipline or deferred project timing";
      entries.push({
        priorVersionId: prior.versionId,
        priorPeriodEnd: prior.financialPeriodEnd,
        realizedPeriodEnd: currentPeriodEnd,
        metric: "capex",
        predicted: predCapex,
        actual: actualCapex,
        error,
        takeaway: `Realized TTM capex (${windowLabel}) ${direction} the prior Year-1 capital plan; ${action}.`,
      });
    }
  }

  // 4. Free cash flow (Year-1 projected FCFF vs realized TTM FCF)
  const predFcf = finite(year1.cashFlow) ? year1.cashFlow : null;
  const actualFcf = factValue("fcf_ttm");
  if (predFcf != null && actualFcf != null && Math.abs(predFcf) > 1e-6) {
    const error = (actualFcf - predFcf) / Math.abs(predFcf);
    if (finite(error)) {
      const direction = Math.abs(error) < 0.05 ? "tracked close to" : error > 0 ? `exceeded by ${signedPct(error)}` : `trailed by ${signedPct(error)}`;
      const action = Math.abs(error) < 0.05
        ? "cash conversion assumptions remain well calibrated"
        : error > 0
          ? "check whether working-capital timing inflated trailing cash flow before raising conversion"
          : "recheck reinvestment drag, cash taxes and working-capital outflows in explicit years";
      entries.push({
        priorVersionId: prior.versionId,
        priorPeriodEnd: prior.financialPeriodEnd,
        realizedPeriodEnd: currentPeriodEnd,
        metric: "fcf",
        predicted: predFcf,
        actual: actualFcf,
        error,
        takeaway: `Realized TTM free cash flow (${windowLabel}) ${direction} the prior Year-1 base forecast; ${action}.`,
      });
    }
  }

  return entries;
}
