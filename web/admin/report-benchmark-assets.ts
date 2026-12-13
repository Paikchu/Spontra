/// <reference types="vite/client" />

export const BENCHMARK_SCREENSHOTS: Record<string, string> = import.meta.glob<string>(
  "@/benchmarks/screenshots/**/*.{png,jpg,jpeg,webp}",
  { eager: true, import: "default" },
);

export async function loadRawBenchmarkDataset(): Promise<unknown> {
  const mod = await import("@/benchmarks/filing-analysis-benchmark.json");
  return mod.default ?? mod;
}
