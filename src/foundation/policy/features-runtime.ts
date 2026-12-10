import { FEATURES, LAYER_REQUIRES, LAYERS, type Feature, type Layer } from "./features-contract.ts";

/** Whether a request names one of the switchable features. */
export const isFeature = (value: unknown): value is Feature => typeof value === "string" && (FEATURES as readonly string[]).includes(value);

/** All layers that transitively depend on `layer` via `LAYER_REQUIRES`, in `LAYERS` order. */
export function layersAbove(layer: Layer): Layer[] {
  const closed = new Set<Layer>([layer]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const candidate of LAYERS) {
      if (closed.has(candidate)) continue;
      const req = LAYER_REQUIRES[candidate];
      if (req && closed.has(req)) {
        closed.add(candidate);
        grew = true;
      }
    }
  }
  closed.delete(layer);
  return LAYERS.filter(candidate => closed.has(candidate));
}
