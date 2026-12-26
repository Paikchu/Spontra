import { type Feature } from "./policy/features-contract.ts";
import { layersAbove } from "./policy/features-runtime.ts";

export const RETENTION_MS = 30 * 24 * 60 * 60_000;

export const KIND_FEATURE: Record<string, Feature> = {
  "research-earnings": "filings",
  "research-business": "tree",
};
export const TASK_FEATURE: Record<string, Feature> = {
  "research-earnings": "filings",
  "research-business": "tree",
};

export const FEATURE_TASKS = (feature: Feature) =>
  Object.entries(TASK_FEATURE)
    .filter(([, f]) => f === feature)
    .map(([task]) => task);

export function noteAdminMessageStatements(
  db: D1Database,
  ticker: string,
  feature: Feature,
  outcome: "succeeded" | "failed",
  detail: string | null,
  at: string,
): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `UPDATE admin_messages SET count = count + 1, detail = ?, updated_at = ? WHERE id = (
      SELECT id FROM admin_messages WHERE ticker = ? AND feature = ? AND outcome = ? AND read_at IS NULL ORDER BY updated_at DESC LIMIT 1)`,
      )
      .bind(detail, at, ticker, feature, outcome),
    db
      .prepare(
        `INSERT INTO admin_messages (id, ticker, feature, outcome, detail, count, created_at, updated_at)
      SELECT ?, ?, ?, ?, ?, 1, ?, ? WHERE changes() = 0`,
      )
      .bind(crypto.randomUUID(), ticker, feature, outcome, detail, at, at),
    db.prepare("DELETE FROM admin_messages WHERE updated_at < ?").bind(new Date(Date.parse(at) - RETENTION_MS).toISOString()),
  ];
}

export async function recordFeatureFailure(
  db: D1Database | undefined,
  ticker: string,
  feature: Feature | undefined,
  failure: string,
  at = new Date().toISOString(),
  switchOff = true,
): Promise<void> {
  if (!db || !feature || ticker === "*") return;
  const off = (f: Feature) =>
    db
      .prepare(
        `INSERT INTO business_feature_settings (ticker, feature, generate, display, updated_at) VALUES (?, ?, 0, 1, ?)
    ON CONFLICT (ticker, feature) DO UPDATE SET generate = 0, display = coalesce(business_feature_settings.display, business_feature_settings.generate, 1), updated_at = excluded.updated_at`,
      )
      .bind(ticker, f, at);
  try {
    await db.batch([
      ...noteAdminMessageStatements(db, ticker, feature, "failed", failure.slice(0, 1000), at),
      ...(switchOff ? [feature, ...layersAbove(feature)].map((f) => off(f as Feature)) : []),
    ]);
  } catch (error) {
    console.warn(JSON.stringify({ event: "admin-message", ticker, feature, error: error instanceof Error ? error.message : String(error) }));
  }
}
