import type { AdminMessage, AdminMessages } from './types/admin-messages.ts';
import { FEATURES, type Feature } from '../../foundation/policy/features-contract.ts';
import { isFeature } from '../../foundation/policy/features-runtime.ts';
import { FEATURE_TASKS, KIND_FEATURE, TASK_FEATURE } from '../../foundation/admin-messages.ts';

/**
 * The admin's inbox (`admin_messages`): which company's feature finished a run, and how.
 */
const LIST_LIMIT = 100;

export { FEATURE_TASKS, KIND_FEATURE, TASK_FEATURE };

/** The newest entry per company and feature, for the whitelist's feature states. */
export async function latestOutcomes(db: D1Database): Promise<Map<string, Pick<AdminMessage, 'outcome' | 'detail' | 'updatedAt'>>> {
  const { results } = await db.prepare(`SELECT ticker, feature, outcome, detail, max(updated_at) updatedAt FROM admin_messages GROUP BY ticker, feature`)
    .bind().all<{ ticker: string; feature: string; outcome: AdminMessage['outcome']; detail: string | null; updatedAt: string }>().catch(() => ({ results: [] }));
  return new Map(results.filter((r): r is typeof r & { feature: Feature } => isFeature(r.feature)).map(r => [`${r.feature}:${r.ticker}`, { outcome: r.outcome, detail: r.detail, updatedAt: r.updatedAt }]));
}

export async function listMessages(db: D1Database): Promise<AdminMessages> {
  const activeFeatures = FEATURES.map(() => '?').join(', ');
  const [rows, unread] = await Promise.all([
    db.prepare(`SELECT id, ticker, feature, outcome, detail, count, created_at createdAt, updated_at updatedAt, read_at readAt FROM admin_messages
      WHERE feature IN (${activeFeatures}) ORDER BY read_at IS NOT NULL, updated_at DESC LIMIT ?`).bind(...FEATURES, LIST_LIMIT).all<AdminMessage>(),
    db.prepare(`SELECT count(*) n FROM admin_messages WHERE feature IN (${activeFeatures}) AND read_at IS NULL`).bind(...FEATURES).first<{ n: number }>(),
  ]);
  return { messages: rows.results.filter(m => isFeature(m.feature)), unread: unread?.n ?? 0 };
}

/** Marks entries read: the ones named, or every unread one. */
export async function markRead(db: D1Database, ids: string[] | null, at = new Date().toISOString()): Promise<void> {
  if (ids) await db.prepare('UPDATE admin_messages SET read_at = ? WHERE read_at IS NULL AND id IN (SELECT value FROM json_each(?))').bind(at, JSON.stringify(ids)).run();
  else await db.prepare('UPDATE admin_messages SET read_at = ? WHERE read_at IS NULL').bind(at).run();
}
