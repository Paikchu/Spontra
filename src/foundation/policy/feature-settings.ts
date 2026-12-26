import { FEATURES, LAYER_REQUIRES, type Feature, type Layer } from "./features-contract.ts";

export type FeatureDefaultsEnv = { SEC_AI_ENABLED?: string; BUSINESS_TREE_ENABLED?: string; VALUATION_ENABLED?: string };

function resolveLayers(map: boolean, choices: ReadonlyMap<Feature, boolean>): Record<Layer, boolean> {
  const layers = { map } as Record<Layer, boolean>;
  for (const feature of FEATURES) layers[feature] = layers[LAYER_REQUIRES[feature]!] && (choices.get(feature) ?? false);
  return layers;
}

export async function shownLayers(db: D1Database, ticker: string): Promise<Record<Layer, boolean>> {
  const [company, features] = await Promise.all([
    db.prepare("SELECT enabled FROM financial_company_settings WHERE ticker = ?").bind(ticker).first<{ enabled: number }>(),
    db.prepare("SELECT feature, coalesce(display, generate) shown FROM business_feature_settings WHERE ticker = ?")
      .bind(ticker).all<{ feature: Feature; shown: number | null }>(),
  ]);
  return resolveLayers(company?.enabled === 1, new Map(features.results.filter(row => row.shown !== null).map(row => [row.feature, !!row.shown])));
}

export async function writeFeatureSetting(db: D1Database, ticker: string, feature: Feature, on: boolean, now: string): Promise<void> {
  const bit = on ? 1 : 0;
  await db.prepare(`INSERT INTO business_feature_settings (ticker, feature, generate, display, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (ticker, feature) DO UPDATE SET generate = excluded.generate, display = excluded.display, updated_at = excluded.updated_at`)
    .bind(ticker, feature, bit, ticker === "*" ? null : bit, now).run();
}
