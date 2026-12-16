import type { AdminMessage, AdminMessages, MarketAlert } from './types/admin-messages.ts';
import { FEATURES, type Feature } from '../../foundation/policy/features-contract.ts';
import { isFeature } from '../../foundation/policy/features-runtime.ts';
import { FEATURE_TASKS, KIND_FEATURE, recordFeatureFailure, RETENTION_MS, TASK_FEATURE } from '../../foundation/admin-messages.ts';

/**
 * The admin's inbox (`admin_messages`): which company's feature finished a run, and how. A success is noted when the
 * feature publishes (the pipeline routes the event); a failure when a run fails, and then the company's switch for the
 * feature is turned off, so a failed feature stops retrying on its own and switching it on again is the retry.
 */
const LIST_LIMIT = 100;

export { FEATURE_TASKS, KIND_FEATURE, recordFeatureFailure, TASK_FEATURE };

/** The newest entry per company and feature, for the whitelist's feature states. */
export async function latestOutcomes(db: D1Database): Promise<Map<string, Pick<AdminMessage, 'outcome' | 'detail' | 'updatedAt'>>> {
  const { results } = await db.prepare(`SELECT ticker, feature, outcome, detail, max(updated_at) updatedAt FROM admin_messages GROUP BY ticker, feature`)
    .bind().all<{ ticker: string; feature: string; outcome: AdminMessage['outcome']; detail: string | null; updatedAt: string }>().catch(() => ({ results: [] }));
  return new Map(results.filter((r): r is typeof r & { feature: Feature } => isFeature(r.feature)).map(r => [`${r.feature}:${r.ticker}`, { outcome: r.outcome, detail: r.detail, updatedAt: r.updatedAt }]));
}

export async function listMessages(db: D1Database): Promise<AdminMessages> {
  const cutoff = new Date(Date.now() - RETENTION_MS).toISOString();
  const activeFeatures = FEATURES.map(() => '?').join(', ');
  type MarketAlertRow = {
    id: string; reportType: string | null; reportId: string; industryId: string | null;
    state: string; versionState: string | null; version: string | null; detail: string | null; updatedAt: string;
  };
  const [rows, unread, marketRows] = await Promise.all([
    db.prepare(`SELECT id, ticker, feature, outcome, detail, count, created_at createdAt, updated_at updatedAt, read_at readAt FROM admin_messages
      WHERE feature IN (${activeFeatures}) ORDER BY read_at IS NOT NULL, updated_at DESC LIMIT ?`).bind(...FEATURES, LIST_LIMIT).all<AdminMessage>(),
    db.prepare(`SELECT count(*) n FROM admin_messages WHERE feature IN (${activeFeatures}) AND read_at IS NULL`).bind(...FEATURES).first<{ n: number }>(),
    db.prepare(`SELECT r.run_id AS id, json_extract(r.params_json, '$.type') AS reportType, r.report_id AS reportId,
      json_extract(r.params_json, '$.scope.industryId') AS industryId, r.state AS state, v.state AS versionState,
      r.result_version AS version, r.error AS detail, r.updated_at AS updatedAt
      FROM public_research_runs r
      LEFT JOIN public_research_versions v ON v.report_id = r.report_id AND v.version = r.result_version
      WHERE r.updated_at >= ? AND (
        r.state IN ('failed', 'review_failed')
        OR (json_extract(r.params_json, '$.type') = 'industry' AND r.result_version IS NOT NULL AND v.state IN ('draft', 'reviewed') AND v.published_at IS NULL)
      )
      ORDER BY r.updated_at DESC LIMIT 30`).bind(cutoff).all<MarketAlertRow>().catch(() => ({ results: [] })),
  ]);
  const marketAlerts: MarketAlert[] = marketRows.results.flatMap(r => {
    if (r.reportType !== 'macro' && r.reportType !== 'industry') return [];
    return [{
      id: r.id,
      reportType: r.reportType,
      reportId: r.reportId,
      industryId: r.industryId,
      kind: (r.state === 'failed' || r.state === 'review_failed') ? 'failed' : r.versionState === 'reviewed' ? 'ready_to_publish' : 'pending_review',
      state: r.state,
      version: r.version,
      detail: r.detail,
      updatedAt: r.updatedAt,
    }];
  });
  return { messages: rows.results.filter(m => isFeature(m.feature)), unread: unread?.n ?? 0, marketAlerts };
}

/** Marks entries read: the ones named, or every unread one. */
export async function markRead(db: D1Database, ids: string[] | null, at = new Date().toISOString()): Promise<void> {
  if (ids) await db.prepare('UPDATE admin_messages SET read_at = ? WHERE read_at IS NULL AND id IN (SELECT value FROM json_each(?))').bind(at, JSON.stringify(ids)).run();
  else await db.prepare('UPDATE admin_messages SET read_at = ? WHERE read_at IS NULL').bind(at).run();
}
