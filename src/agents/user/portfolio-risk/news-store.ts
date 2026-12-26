import type { PortfolioNewsItem, PortfolioNewsStatus } from "./contract.ts";
import type { ReviewedSource } from "./news-review.ts";
import { canDeliverNews } from "./news-assessment.ts";

export const HOUR = 3_600_000;
type Watch = {
  enabled: number;
  lease_until: number;
  cursor: number;
  checked_at: string | null;
  checked_count: number;
  total_count: number;
  state: PortfolioNewsStatus["state"];
  message: string;
};

export async function readNewsStatus(db: D1Database, owner: string, now: number): Promise<PortfolioNewsStatus> {
  const watch = await db.prepare("SELECT * FROM portfolio_news_watch WHERE owner_key = ?").bind(owner).first<Watch>();
  const running = watch && watch.lease_until > now;
  const enabled = !!watch?.enabled;
  const rows = await db.prepare(
    `SELECT alert_json FROM portfolio_news_sources WHERE owner_key = ? AND alert_json IS NOT NULL
     AND reviewed_at >= ? ORDER BY json_extract(alert_json, '$.publishedAt') DESC LIMIT 12`,
  ).bind(owner, now - 7 * 24 * HOUR).all<{ alert_json: string }>();
  return {
    enabled,
    state: !enabled ? "disabled" : running ? "running" : watch.state,
    message: !enabled ? "" : running ? "正在检查持仓新闻。" : watch.message,
    checkedAt: watch?.checked_at ?? null,
    checkedCount: watch?.checked_count ?? 0,
    totalCount: watch?.total_count ?? 0,
    items: rows.results.map(row => JSON.parse(row.alert_json) as PortfolioNewsItem).filter(item => !!item.research),
  };
}

export async function setNewsEnabled(db: D1Database, owner: string, enabled: boolean) {
  await db.prepare(
    `INSERT INTO portfolio_news_watch (owner_key, enabled, message) VALUES (?, ?, ?)
     ON CONFLICT(owner_key) DO UPDATE SET enabled = excluded.enabled, run_id = NULL,
       lease_until = 0, next_check = 0, state = 'waiting', message = excluded.message
     WHERE enabled <> excluded.enabled`,
  ).bind(owner, Number(enabled), enabled ? "将在下次定时任务中检查，也可以立即检查。" : "").run();
}

export async function claimNewsRun(db: D1Database, owner: string, now: number, manual: boolean) {
  if (!manual && new Date(now).getUTCMinutes() < 10) {
    await db.prepare("DELETE FROM portfolio_news_sources WHERE reviewed_at < ?").bind(now - 7 * 24 * HOUR).run();
    await db.prepare("DELETE FROM portfolio_news_symbols WHERE observed_at <= ?").bind(now - 24 * HOUR).run();
  }
  const runId = crypto.randomUUID();
  const claim = await db.prepare(
    `UPDATE portfolio_news_watch SET run_id = ?, lease_until = ?
     WHERE owner_key = ? AND enabled = 1 AND lease_until <= ? AND (next_check <= ? OR ? = 1)
     RETURNING cursor`,
  ).bind(runId, now + 9 * 60_000, owner, now, now, Number(manual)).first<{ cursor: number }>();
  if (!claim) return null;

  const active = "SELECT 1 FROM portfolio_news_watch WHERE owner_key = ? AND run_id = ? AND enabled = 1";
  return {
    runId,
    cursor: claim.cursor,
    async active() {
      return !!await db.prepare(active).bind(owner, runId).first();
    },
    async history() {
      const { results } = await db.prepare(
        `SELECT source_key, headline_key, alert_json, delivered_at, reviewed_at FROM portfolio_news_sources
         WHERE owner_key = ? ORDER BY reviewed_at DESC`,
      ).bind(owner).all<{
        source_key: string; headline_key: string; alert_json: string | null; delivered_at: number | null; reviewed_at: number;
      }>();
      const seen = new Set<string>();
      const recent: PortfolioNewsItem[] = [];
      const pending: PortfolioNewsItem[] = [];
      for (const row of results) {
        const item = row.alert_json ? JSON.parse(row.alert_json) as PortfolioNewsItem : null;
        if (item?.research?.verdict === "unverified" && row.reviewed_at <= now - 6 * HOUR) continue;
        seen.add(row.source_key);
        seen.add(row.headline_key);
        if (!item || !canDeliverNews(item, now)) continue;
        recent.push(item);
        if (!row.delivered_at && Date.parse(item.publishedAt) >= now - 24 * HOUR) pending.push(item);
      }
      return { seen, recent, pending };
    },
    async save(reviewed: ReviewedSource[]) {
      // One statement commits the fingerprints and corresponding pending briefings together.
      const saved = await db.prepare(
        `INSERT INTO portfolio_news_sources (owner_key, source_key, headline_key, reviewed_at, alert_json)
         SELECT ?, json_extract(value,'$.sourceKey'), json_extract(value,'$.headlineKey'), ?, json_extract(value,'$.alert')
         FROM json_each(?) WHERE EXISTS (${active})
         ON CONFLICT(owner_key, source_key) DO UPDATE SET reviewed_at = excluded.reviewed_at,
           alert_json = coalesce(excluded.alert_json, portfolio_news_sources.alert_json)
         WHERE json_extract(portfolio_news_sources.alert_json, '$.research.verdict') = 'unverified'`,
      ).bind(owner, now, JSON.stringify(reviewed), owner, runId).run();
      return !!saved.meta.changes;
    },
    async markDelivered(item: PortfolioNewsItem) {
      await db.prepare(
        "UPDATE portfolio_news_sources SET delivered_at = ? WHERE owner_key = ? AND source_key = ?",
      ).bind(now, owner, item.eventKey.slice("portfolio-news:".length)).run();
    },
    async finish(status: Pick<PortfolioNewsStatus, "state" | "message" | "checkedCount" | "totalCount">, cursor: number) {
      const next = now + (status.state === "ok" ? HOUR : 20 * 60_000);
      await db.prepare(
        `UPDATE portfolio_news_watch SET run_id = NULL, lease_until = 0, next_check = ?, cursor = ?,
           checked_at = ?, checked_count = ?, total_count = ?, state = ?, message = ?
         WHERE owner_key = ? AND run_id = ?`,
      ).bind(next, cursor, new Date(now).toISOString(), status.checkedCount, status.totalCount,
        status.state, status.message, owner, runId).run();
    },
  };
}
