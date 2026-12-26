import { type Feature } from "./policy/features-contract.ts";

const RETENTION_MS = 30 * 24 * 60 * 60_000;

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
