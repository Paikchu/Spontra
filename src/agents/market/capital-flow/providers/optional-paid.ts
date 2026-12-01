import type { ProviderSyncResult, SeriesBatchOutput } from "./types.ts";

export type OptionalPaidKeys = {
  FMP_API_KEY?: string;
  ETF_FLOW_API_KEY?: string;
  COINGLASS_API_KEY?: string;
  OPTIONS_FLOW_API_KEY?: string;
  EPFR_API_KEY?: string;
};

type PaidSlotSpec = {
  seriesId: string;
  provider: string;
  envKey: keyof OptionalPaidKeys;
};

const PAID_SLOTS: PaidSlotSpec[] = [
  { seriesId: "paid_etf_fund_flows", provider: "etf-flow-api", envKey: "ETF_FLOW_API_KEY" },
  { seriesId: "paid_epfr_global_equity_flow", provider: "epfr-api", envKey: "EPFR_API_KEY" },
  { seriesId: "paid_coinglass_perp_oi", provider: "coinglass-api", envKey: "COINGLASS_API_KEY" },
  { seriesId: "paid_options_dealer_gex", provider: "options-flow-api", envKey: "OPTIONS_FLOW_API_KEY" },
  { seriesId: "paid_fmp_institutional_flow", provider: "fmp-api", envKey: "FMP_API_KEY" },
];

export function detectOptionalPaidProviders(env: OptionalPaidKeys) {
  return {
    fmpConfigured: Boolean(env.FMP_API_KEY?.trim()),
    etfFlowConfigured: Boolean(env.ETF_FLOW_API_KEY?.trim()),
    coinglassConfigured: Boolean(env.COINGLASS_API_KEY?.trim()),
    optionsFlowConfigured: Boolean(env.OPTIONS_FLOW_API_KEY?.trim()),
    epfrConfigured: Boolean(env.EPFR_API_KEY?.trim()),
  };
}

export function isProviderConfigured(provider: string, env: OptionalPaidKeys & { FRED_API_KEY?: string }): boolean {
  switch (provider) {
    case "fred": return Boolean(env.FRED_API_KEY?.trim());
    case "fmp-api": return Boolean(env.FMP_API_KEY?.trim());
    case "etf-flow-api": return Boolean(env.ETF_FLOW_API_KEY?.trim());
    case "coinglass-api": return Boolean(env.COINGLASS_API_KEY?.trim());
    case "options-flow-api": return Boolean(env.OPTIONS_FLOW_API_KEY?.trim());
    case "epfr-api": return Boolean(env.EPFR_API_KEY?.trim());
    default: return true;
  }
}

/** Adapter slot for optional licensed feeds; marks unconfigured keys cleanly without throwing. */
export async function fetchOptionalPaidSeries(
  enabledSeries: Set<string>,
  env: OptionalPaidKeys,
): Promise<ProviderSyncResult> {
  const series: SeriesBatchOutput[] = [];
  for (const slot of PAID_SLOTS) {
    if (!enabledSeries.has(slot.seriesId)) continue;
    const key = env[slot.envKey]?.trim();
    if (!key) {
      series.push({
        seriesId: slot.seriesId,
        provider: slot.provider,
        points: [],
        rawKey: null,
        contentHash: null,
        error: `${slot.envKey} not configured (optional paid slot)`,
      });
      continue;
    }
    // Licensed adapter endpoint slot ready for paid feed contract binding.
    series.push({
      seriesId: slot.seriesId,
      provider: slot.provider,
      points: [],
      rawKey: null,
      contentHash: null,
      error: `${slot.envKey} detected; feed endpoint adapter pending deployment binding`,
    });
  }
  return { series, errors: [] };
}
