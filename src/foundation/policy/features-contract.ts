export const LAYERS = ["map", "filings", "tree", "valuation"] as const;
export type Layer = typeof LAYERS[number];
export const FEATURES = ["filings", "tree", "valuation"] as const;
export type Feature = typeof FEATURES[number];
export const LAYER_REQUIRES: Record<Layer, Layer | null> = { map: null, filings: "map", tree: "map", valuation: "map" };
