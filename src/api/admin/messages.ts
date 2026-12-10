import type { AdminMessage, AdminMessages, MarketAlert } from './types/admin-messages.ts';
import { FEATURES, type Feature } from '../../foundation/policy/features-contract.ts';
import { isFeature, layersAbove } from '../../foundation/policy/features-runtime.ts';
import type { EventMessage } from '../../pipeline/messages.ts';
import type { EventType } from '../../pipeline/registry.ts';

/**
 * The admin's inbox (`admin_messages`): which company's feature finished a run, and how. A success is noted when the
 * feature publishes (the pipeline routes the event); a failure when a run fails, and then the company's switch for the
 * feature is turned off, so a failed feature stops retrying on its own and switching it on again is the retry.
 */
const RETENTION_MS = 30 * 24 * 60 * 60_000, LIST_LIMIT = 100;

/** Which feature each AI run kind and pipeline task writes. */
export const KIND_FEATURE: Record<string, Feature> = { explainer: 'tree', tree: 'tree', valuation: 'valuation' };
export const TASK_FEATURE: Record<string, Feature> = { memory: 'filings', 'filing-analysis': 'filings', explainer: 'tree', tree: 'tree', valuation: 'valuation' };
/** The tasks whose failed-input state holds a feature back: cleared when the feature is switched on again. */
export const FEATURE_TASKS = (feature: Feature) => Object.entries(TASK_FEATURE).filter(([, f]) => f === feature).map(([task]) => task);
/** The events that mean a feature published something for a company. */
const PUBLISHED: Partial<Record<EventType, Feature>> = {
  'report.published': 'filings',
  'explainer.published': 'tree', 'tree.published': 'tree', 'items.published': 'filings', 'valuation.published': 'valuation',
};

function noteStatements(db: D1Database, ticker: string, feature: Feature, outcome: AdminMessage['outcome'], detail: string | null, at: string): D1PreparedStatement[] {
  return [
    db.prepare(`UPDATE admin_messages SET count = count + 1, detail = ?, updated_at = ? WHERE id = (
      SELECT id FROM admin_messages WHERE ticker = ? AND feature = ? AND outcome = ? AND read_at IS NULL ORDER BY updated_at DESC LIMIT 1)`)
      .bind(detail, at, ticker, feature, outcome),
    db.prepare(`INSERT INTO admin_messages (id, ticker, feature, outcome, detail, count, created_at, updated_at)
      SELECT ?, ?, ?, ?, ?, 1, ?, ? WHERE changes() = 0`)
      .bind(crypto.randomUUID(), ticker, feature, outcome, detail, at, at),
    db.prepare('DELETE FROM admin_messages WHERE updated_at < ?').bind(new Date(Date.parse(at) - RETENTION_MS).toISOString()),
  ];
}

/** Success entries for the publication events in a routed batch, written with the batch. */
export function messageStatements(db: D1Database, events: EventMessage[], at: string): D1PreparedStatement[] {
  return events.flatMap(event => {
    const feature = PUBLISHED[event.type];
    if (!feature || event.ticker === '*') return [];
    const detail = [event.type, event.detail?.form, event.detail?.accession].filter(Boolean).join(' · ');
    return noteStatements(db, event.ticker, feature, 'succeeded', detail, at);
  });
}

/**
 * A failed run of a company's feature: noted in the inbox, and, once no automatic retry is left (`switchOff`), the
 * company's switch turned off. A failure with retries still to come leaves the feature on, so the retry runs. Only
 * generation stops; what was written stays shown (`display` keeps its value). Any dependent layers (`layersAbove`) go
 * off with it. Never throws: bookkeeping must not fail the work it describes.
 */
export async function recordFeatureFailure(db: D1Database | undefined, ticker: string, feature: Feature | undefined, failure: string, at = new Date().toISOString(), switchOff = true): Promise<void> {
  if (!db || !feature || ticker === '*') return;
  const off = (f: Feature) => db.prepare(`INSERT INTO business_feature_settings (ticker, feature, generate, display, updated_at) VALUES (?, ?, 0, 1, ?)
    ON CONFLICT (ticker, feature) DO UPDATE SET generate = 0, display = coalesce(business_feature_settings.display, business_feature_settings.generate, 1), updated_at = excluded.updated_at`)
    .bind(ticker, f, at);
  try {
    await db.batch([...noteStatements(db, ticker, feature, 'failed', failure.slice(0, 1000), at), ...(switchOff ? [feature, ...layersAbove(feature)].map(f => off(f as Feature)) : [])]);
  } catch (error) {
    console.warn(JSON.stringify({ event: 'admin-message', ticker, feature, error: error instanceof Error ? error.message : String(error) }));
  }
}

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
    if (r.reportType !== 'macro' && r.reportType !== 'industry' && r.reportType !== 'capital-flow') return [];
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
