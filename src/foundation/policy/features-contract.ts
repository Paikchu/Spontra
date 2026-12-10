/**
 * The four analysis layers a company is switched through. `map` is the data foundation;
 * the three features above it (`filings`, `tree`, `valuation`) are toggled independently over `map`:
 *  1. `map`       the financial map: every past report's statements from EDGAR, nothing else. Its switch is the
 *                 whitelist (`financial_company_settings`).
 *  2. `filings`   SEC filing analysis: the filing library, each filing's summary, memory and filing reports.
 *  3. `tree`      the business breakdown: the mind map, written explanation of each business, and business guide.
 *  4. `valuation` the valuation assessment over statements, filings, and business data.
 */
export const LAYERS = ["map", "filings", "tree", "valuation"] as const;
export type Layer = typeof LAYERS[number];
/** The three features above the map, whose independent switches live in `business_feature_settings`. */
export const FEATURES = ["filings", "tree", "valuation"] as const;
export type Feature = typeof FEATURES[number];
/** Each upper feature depends only on `map` (`财务报表`); closing `map` closes all upper features. */
export const LAYER_REQUIRES: Record<Layer, Layer | null> = { map: null, filings: "map", tree: "map", valuation: "map" };
/** A feature's switches as they apply to one company: whether Spontra Analysis runs it and whether the map shows it. */
export type FeatureSwitches = { generate: boolean; display: boolean };
