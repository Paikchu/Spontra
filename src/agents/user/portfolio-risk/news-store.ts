import type { PortfolioNewsItem, PortfolioNewsStatus } from "./contract.ts";
import { sameNewsEvent } from "../chat/news-duplicates.ts";
import { branchesOf, type Branch, type Candidate, type QueuedStory } from "./news-review.ts";

export const HOUR = 3_600_000;
type Watch = {
  enabled: number;
  lease_until: number;
  next_check: number;
  cursor: number;
  checked_at: string | null;
  checked_count: number;
  total_count: number;
  state: PortfolioNewsStatus["state"];
  message: string;
};

export type NewsJob = {
  source_key: string;
  candidate_json: string;
  research_run_id: string | null;
  attempts: number;
  next_retry: number;
  delivered_at: number | null;
};

// Preserve source receipts in D1; group their public analyses for the private news page.
function groupNewsHistory(rows: Array<{ alert_json: string; delivered_at: number | null }>) {
  const groups: { item: PortfolioNewsItem; time: number | null }[] = [];
  const asStory = (item: PortfolioNewsItem) => ({ ...item, correction: item.research.verdict === "clarified" });
  for (const row of rows) {
    const item = JSON.parse(row.alert_json) as PortfolioNewsItem;
    if (!item.research) continue;
    const time = row.delivered_at;
    const match = time !== null && groups.find(group => group.time !== null &&
      Math.abs(group.time - time) < 24 * HOUR &&
      [group.item, ...(group.item.related ?? [])].some(previous =>
        [item, ...(item.related ?? [])].some(next =>
          previous.ticker !== next.ticker && (previous.research.verdict === "clarified") === (next.research.verdict === "clarified") &&
          sameNewsEvent(asStory(next), asStory(previous)))));
    if (!match) {
      groups.push({ item, time });
      continue;
    }
    const present = new Set([match.item.ticker, ...(match.item.related ?? []).map(f => f.ticker)]);
    const { related, ...primary } = item;
    for (const finding of [primary, ...(related ?? [])]) {
      if (!present.has(finding.ticker)) (match.item.related ??= []).push(finding);
      present.add(finding.ticker);
    }
  }
  return groups.map(group => group.item);
}

export async function readNewsStatus(db: D1Database, owner: string, now: number): Promise<PortfolioNewsStatus> {
  const watch = await db.prepare("SELECT * FROM portfolio_news_watch WHERE owner_key = ?").bind(owner).first<Watch>();
  const running = watch && watch.lease_until > now;
  const enabled = !!watch?.enabled;
  const rows = await db.prepare(
    `SELECT delivered_at, json_remove(alert_json, '$._checked') AS alert_json FROM portfolio_news_sources WHERE owner_key = ? AND alert_json IS NOT NULL
     AND reviewed_at >= ? ORDER BY json_extract(alert_json, '$.publishedAt') DESC LIMIT 12`,
  ).bind(owner, now - 7 * 24 * HOUR).all<{ alert_json: string; delivered_at: number | null }>();
  const counts = enabled && await db.prepare(
    `SELECT count(*) FILTER (WHERE candidate_json IS NOT NULL) AS pending,
            count(*) FILTER (WHERE candidate_json IS NOT NULL AND alert_json IS NOT NULL AND delivered_at IS NULL) AS unsent,
            count(*) FILTER (WHERE next_retry < 0) AS failed
     FROM portfolio_news_sources WHERE owner_key = ? AND reviewed_at >= ?`,
  ).bind(owner, now - 24 * HOUR).first<{ pending: number; unsent: number; failed: number }>();
  const notes = [];
  if (counts) {
    if (counts.pending > counts.unsent) notes.push(`${counts.pending - counts.unsent} 条新闻等待调研或正在处理。`);
    if (counts.unsent) notes.push(`${counts.unsent} 条简报待重试，请确认已登录个人助手。`);
    if (counts.failed) notes.push(`过去一天有 ${counts.failed} 条新闻调研失败。`);
  }
  return {
    enabled,
    state: !enabled ? "disabled" : running ? "running"
      : watch.state === "ok" && counts && (counts.unsent || counts.failed) ? "partial" : watch.state,
    message: !enabled ? "" : running ? "正在检查持仓新闻。" : watch.message + notes.join(""),
    checkedAt: watch?.checked_at ?? null,
    checkedCount: watch?.checked_count ?? 0,
    totalCount: watch?.total_count ?? 0,
    items: groupNewsHistory(rows.results),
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
     WHERE owner_key = ? AND enabled = 1 AND lease_until <= ?
       AND (next_check <= ? OR ? = 1 OR EXISTS (
         SELECT 1 FROM portfolio_news_sources WHERE owner_key = ? AND candidate_json IS NOT NULL AND next_retry <= ?
       ))
     RETURNING cursor, next_check, checked_count, total_count`,
  ).bind(runId, now + 9 * 60_000, owner, now, now, Number(manual), owner, now).first<Watch>();
  if (!claim) return null;
  const scan = manual || claim.next_check <= now;
  const active = "SELECT 1 FROM portfolio_news_watch WHERE owner_key = ? AND run_id = ? AND enabled = 1";
  return {
    runId,
    scan,
    cursor: claim.cursor,
    checkedCount: claim.checked_count,
    totalCount: claim.total_count,
    async enqueue(candidates: QueuedStory[]) {
      if (!candidates.length) return 0;
      // Keep URL and headline aliases for the full seven-day deduplication period, but
      // only restore the compact per-issuer receipts while the original article is fresh.
      const { results } = await db.prepare(
        `SELECT source_key, headline_key, candidate_json, research_run_id, attempts, next_retry, delivered_at,
                json_extract(alert_json, '$._checked') AS checked,
                json_extract(alert_json, '$.sourceUrl') AS url, json_extract(alert_json, '$.ticker') AS ticker,
                json_extract(alert_json, '$.publishedAt') AS published
         FROM portfolio_news_sources WHERE owner_key = ?
           AND (source_key IN (SELECT value FROM json_each(?)) OR headline_key IN (SELECT value FROM json_each(?)))`,
      ).bind(owner, JSON.stringify(candidates.map(s => s.sourceKey)), JSON.stringify(candidates.map(s => s.headlineKey)))
        .all<NewsJob & { headline_key: string; checked: string | null;
        url: string | null; ticker: string | null; published: string | null }>();
      const byKey = new Map(results.flatMap(row => [[row.source_key, row], [row.headline_key, row]] as const));
      const stories: QueuedStory[] = [];
      let expanded = 0;
      for (const story of candidates) {
        const row = byKey.get(story.sourceKey) ?? byKey.get(story.headlineKey);
        if (!row) {
          stories.push(story);
          continue;
        }
        const pending: Candidate | null = row.candidate_json ? JSON.parse(row.candidate_json) : null;
        if (!pending && (!row.url || !row.published || !row.ticker || !row.research_run_id)) continue;
        // Newly discovered matches use the first article's canonical URL and publication time.
        // Previously settled branches carry their verified run IDs and never need another launch.
        const lead = pending?.lead ?? { ...story.candidate.lead, url: row.url!, publishedAt: row.published!, ticker: row.ticker! };
        if (Date.parse(lead.publishedAt) < now - 24 * HOUR) continue;
        const branches: Branch[] = pending ? branchesOf(pending, row.research_run_id, row.attempts)
          : row.checked ? JSON.parse(row.checked)
          : [{ ticker: lead.ticker, runId: row.research_run_id!, delivered: row.delivered_at != null }];
        const added = story.candidate.branches!.filter(b => !branches.some(old => old.ticker === b.ticker));
        if (!added.length) continue;
        if (!pending && story.sourceKey !== row.source_key) {
          // Never present a later outlet's summary as the original article's words.
          const old = await db.prepare(`SELECT json_extract(reference_inputs_json, '$[0].content') AS original
             FROM research_runs WHERE run_id=? AND trigger_mode='auto' AND skill_id='news'
             AND source_fingerprint=? AND ticker=?`)
            .bind(row.research_run_id, row.source_key, row.ticker).first<{original: string | null}>();
          const original = old?.original && JSON.parse(old.original);
          lead.summary = original?.url === lead.url ? original.summary ?? "" : "";
          if (original?.url === lead.url && original.title) lead.title = original.title;
        }
        const next = JSON.stringify({ lead, branches: branches.concat(added) });
        const updated = await db.prepare(
          `UPDATE portfolio_news_sources SET candidate_json=?, next_retry=0
           WHERE owner_key=? AND source_key=? AND candidate_json IS ? AND next_retry=? AND EXISTS (${active})`,
        ).bind(next, owner, row.source_key, row.candidate_json, row.next_retry, owner, runId).run();
        if (updated.meta.changes) {
          row.candidate_json = next;
          row.next_retry = 0;
          expanded++;
        }
      }
      // Keep small batches even when several hundred stories arrive at once.
      for (let offset = 0; offset < stories.length; offset += 48) {
        await db.prepare(
          `INSERT INTO portfolio_news_sources (owner_key, source_key, headline_key, reviewed_at, candidate_json)
           SELECT ?, json_extract(value,'$.sourceKey'), json_extract(value,'$.headlineKey'), ?, json_extract(value,'$.candidate')
           FROM json_each(?) WHERE EXISTS (${active})
           ON CONFLICT(owner_key, source_key) DO NOTHING`,
        ).bind(owner, now, JSON.stringify(stories.slice(offset, offset + 48)), owner, runId).run();
      }
      return stories.length + expanded;
    },
    async finish(status: Pick<PortfolioNewsStatus, "state" | "message" | "checkedCount" | "totalCount">, cursor: number) {
      if (!scan && status.state !== "error") {
        // Processing a pending result must not postpone the next RSS scan or inflate its coverage.
        await db.prepare("UPDATE portfolio_news_watch SET run_id = NULL, lease_until = 0 WHERE owner_key = ? AND run_id = ?")
          .bind(owner, runId).run();
        return;
      }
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

export function newsJobs(db: D1Database, owner: string, now: number, lease: string | null) {
  const active = "SELECT 1 FROM portfolio_news_watch WHERE owner_key = ? AND enabled = 1 AND (? IS NULL OR run_id = ?)";
  const guard = `owner_key = ? AND source_key = ? AND research_run_id IS ? AND candidate_json = ?
    AND next_retry = ? AND EXISTS (${active})`;
  const keys = (job: NewsJob) => [owner, job.source_key, job.research_run_id, job.candidate_json, job.next_retry, owner, lease, lease];
  return {
    async active() {
      return !!await db.prepare(active).bind(owner, lease, lease).first();
    },
    async load(tickers: string[], runId?: string) {
      const { results } = await db.prepare(
        `SELECT source_key, candidate_json, research_run_id, attempts, next_retry, delivered_at FROM portfolio_news_sources
         WHERE owner_key = ? AND candidate_json IS NOT NULL AND next_retry <= ?
         AND (? IS NULL OR research_run_id = ? OR EXISTS (
           SELECT 1 FROM json_each(candidate_json, '$.branches') WHERE json_extract(value, '$.runId') = ?
         ))
         ORDER BY json_extract(candidate_json, '$.lead.ticker') IN (SELECT value FROM json_each(?)) DESC,
           research_run_id IS NULL, max(next_retry, reviewed_at), rowid LIMIT 32`,
      ).bind(owner, now, runId ?? null, runId ?? null, runId ?? null, JSON.stringify(tickers)).all<NewsJob>();
      return results;
    },
    async update(job: NewsJob, runId: string | null, retryAt: number, attempts: number, candidate = job.candidate_json) {
      const saved = await db.prepare(
        `UPDATE portfolio_news_sources SET research_run_id = ?, next_retry = ?, attempts = ?, candidate_json = ?
         WHERE ${guard}`,
      ).bind(runId, retryAt, attempts, candidate, ...keys(job)).run();
      if (saved.meta.changes) {
        job.research_run_id = runId;
        job.next_retry = retryAt;
        job.candidate_json = candidate;
        job.attempts = attempts;
        return true;
      }
      return false;
    },
    async complete(
      job: NewsJob, item: PortfolioNewsItem | null, outcome: "delivered" | "skipped" | "retry" | "failed",
      deferredUntil?: number,
    ) {
      const pending: Candidate = JSON.parse(job.candidate_json);
      const { branches } = pending;
      if (item && outcome === "delivered" && branches) {
        const sent = new Set([item.ticker, ...(item.related ?? []).map(b => b.ticker)]);
        for (const b of branches) if (sent.has(b.ticker)) b.delivered = true;
      }
      const receipt = item && branches && branches.length > 1 ? { ...item, _checked: branches } : item;
      const retry = outcome === "retry" ? now + 10 * 60_000 : deferredUntil;
      await db.prepare(
        `UPDATE portfolio_news_sources SET reviewed_at = ?, alert_json = coalesce(?, alert_json),
           delivered_at = coalesce(delivered_at, ?), next_retry = ?,
           candidate_json = ? WHERE ${guard}`,
      ).bind(now, receipt ? JSON.stringify(receipt) : null, outcome === "delivered" ? now : null,
        retry ?? (outcome === "failed" ? -1 : 0), retry ? JSON.stringify(pending) : null, ...keys(job)).run();
    },
  };
}
