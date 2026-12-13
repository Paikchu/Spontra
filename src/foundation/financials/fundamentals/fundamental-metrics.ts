import { FUNDAMENTAL_METRIC_CATALOG as sharedCatalog } from "../fundamental-metric-catalog.ts";

export const FUNDAMENTAL_METRIC_CATALOG_VERSION = "fundamental-metrics.v2";

export const FUNDAMENTAL_METRIC_CATALOG = Object.freeze({ ...sharedCatalog });

export type FundamentalMetricKey = keyof typeof FUNDAMENTAL_METRIC_CATALOG;

const metricKeys = new Set<string>(Object.keys(FUNDAMENTAL_METRIC_CATALOG));
const colorRoles = new Set<string>();

for (const [metricKey, definition] of Object.entries(FUNDAMENTAL_METRIC_CATALOG)) {
  if (colorRoles.has(definition.colorRole)) {
    throw new Error(`Duplicate fundamental metric color role: ${definition.colorRole}`);
  }
  colorRoles.add(definition.colorRole);

  if (definition.basis === "derived") {
    if (!metricKeys.has(definition.derivation.numerator) || !metricKeys.has(definition.derivation.denominator)) {
      throw new Error(`Derived fundamental metric ${metricKey} references an unknown source metric.`);
    }
  }
}
