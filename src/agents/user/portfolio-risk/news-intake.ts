import { sha256 } from "../../../lib/sha256.ts";
import { isFreshPublication, type NewsLead } from "../../research/news-contract.ts";
import { compareNews, isObviousRecap } from "./news-match.ts";
import type { ComparisonDecision, ComparisonPair } from "./news-compare.ts";
import { readCandidate, type Candidate, type LegacyBranch, type QueuedStory } from "./news-review.ts";

export type CompareBatch = (pairs: ComparisonPair[]) => Promise<ComparisonDecision[]>;
type Intake = {
  lead: NewsLead;
  editions: string[];
  urls: string[];
  decision: "new" | "update" | "stale";
};
type HistoryRow = {
  source_key: string;
  headline_key: string;
  candidate_json: string | null;
  intake_json: string | null;
  attempts: number;
  original: string | null;
  checked: string | null;
  ticker: string | null;
  url: string | null;
  published: string | null;
  research_run_id: string | null;
  status: string | null;
  next_retry: number;
};
type Entry = {
  key: string;
  headline: string;
  info: Intake;
  candidate: Candidate;
  row?: HistoryRow;
  added?: boolean;
  dirty?: boolean;
  replaces?: HistoryRow;
};
type Link = { lead: NewsLead; score: number; relation: ComparisonDecision; pair?: number };

const folded = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

// Publication time is deliberately excluded. Changing a feed timestamp cannot
// make an old edition new. The same URL can, however, publish a material revision.
function edition(lead: NewsLead) {
  return sha256(JSON.stringify([folded(lead.title), folded(lead.summary)]));
}

function restore(row: HistoryRow): Entry | null {
  const pending = row.candidate_json ? readCandidate(row.candidate_json) : null;
  const checked = row.checked ? (JSON.parse(row.checked) as LegacyBranch[] | { anchor: string; tickers: string[] }) : null;
  const info: Intake | null = row.intake_json && JSON.parse(row.intake_json);
  let original: NewsLead | undefined;
  if (!info && !pending && row.original) {
    try {
      original = JSON.parse(row.original);
    } catch {
      /* pre-upgrade record */
    }
  }
  const lead = info?.lead ?? pending?.lead ?? original;
  if (!lead?.title || !lead.url || typeof lead.summary !== "string") return null;
  const tickers =
    pending?.tickers ?? (Array.isArray(checked) ? checked.map((b) => b.ticker) : (checked?.tickers ?? [lead.ticker]));
  return {
    row,
    key: row.source_key,
    headline: row.headline_key,
    candidate: pending ?? { lead, tickers },
    info: info ?? { lead, editions: [], urls: [row.source_key], decision: "new" },
  };
}

function link(current: NewsLead, previous: NewsLead, sameUrl: boolean): Link | null {
  const { relation, score } = compareNews(current, previous);
  if (relation === "different" && !sameUrl) return null;
  if (
    relation === "same" ||
    (sameUrl &&
      relation !== "update" &&
      current.publishedAt === previous.publishedAt &&
      !!current.summary &&
      current.summary === previous.summary)
  ) {
    return { lead: previous, relation: "same", score: 2 };
  }
  // Even a changed value can be a quote, a price move or a reporting error.
  // Compare only likely matches, never the entire feed or the user's portfolio.
  return { lead: previous, relation: relation === "update" ? "update" : "unknown", score: sameUrl ? 1 : score };
}

// Four small batches keep even a noisy scan inside the nine-minute lease.
// Defer excess ambiguous matches rather than paying for one full investigation each.
const PAIR_BUDGET = 64;
async function comparePairs(pairs: ComparisonPair[], compare: CompareBatch, active: () => Promise<boolean>) {
  const results: ComparisonDecision[] = [];
  for (let offset = 0; offset < Math.min(pairs.length, PAIR_BUDGET); offset += 16) {
    if (!(await active())) break;
    const part = pairs.slice(offset, offset + 16);
    const answers = await compare(part).catch(() => []);
    results.push(...part.map((_, i) => answers[i] ?? ("unknown" as const)));
  }
  return results;
}

export async function enqueueNews(
  db: D1Database,
  owner: string,
  lease: string,
  now: number,
  candidates: QueuedStory[],
  compare: CompareBatch,
) {
  const active = "SELECT 1 FROM portfolio_news_watch WHERE owner_key=? AND run_id=? AND enabled=1";
  const stats = { added: 0, expanded: 0, merged: 0, indexed: 0, updates: 0, stale: 0, compared: 0, deferred: 0 };
  if (!candidates.length) return stats;
  const { results } = await db
    .prepare(
      `SELECT s.source_key,s.headline_key,s.candidate_json,s.intake_json,s.research_run_id,s.attempts,s.next_retry,r.status,
      CASE WHEN s.intake_json IS NULL AND json_valid(r.reference_inputs_json)
        THEN json_extract(r.reference_inputs_json,'$[0].content') END AS original,
      json_extract(s.alert_json,'$._checked') AS checked,
      json_extract(s.alert_json,'$.ticker') AS ticker, json_extract(s.alert_json,'$.sourceUrl') AS url,
      json_extract(s.alert_json,'$.publishedAt') AS published
      FROM portfolio_news_sources s LEFT JOIN research_runs r ON s.research_run_id=r.run_id
      AND r.skill_id='news' AND r.trigger_mode='auto' AND r.source_fingerprint=s.source_key
      WHERE s.owner_key=? AND s.reviewed_at>=? ORDER BY s.reviewed_at DESC`,
    )
    .bind(owner, now - 7 * 86_400_000)
    .all<HistoryRow>();
  const owners = new Map<NewsLead, Entry>();
  const exact = new Map<string, NewsLead>();
  const urlOwners = new Map<string, NewsLead>();
  const prior: NewsLead[] = [];
  const legacy = new Map<string, HistoryRow>();
  for (const row of results) {
    const entry = restore(row);
    if (!entry) {
      legacy.set(row.source_key, row);
      legacy.set(row.headline_key, row);
      continue;
    }
    const { info } = entry;
    owners.set(info.lead, entry);
    for (const key of info.editions) exact.set(key, info.lead);
    if (info.decision === "stale") continue;
    for (const key of info.urls) {
      const latest = urlOwners.get(key);
      if (!latest || info.lead.publishedAt > latest.publishedAt) urlOwners.set(key, info.lead);
    }
    prior.push(info.lead);
  }
  const pairs: ComparisonPair[] = [];
  const planned: Array<{ story: QueuedStory; version: string; links: Link[]; recap: boolean; reusedUrl: boolean }> = [];
  // Resolve the oldest report first. A subsequent rewrite cannot reset the
  // first report's time, and a new milestone can replace a not-yet-started lead.
  for (const story of [...candidates].sort((a, b) =>
    a.candidate.lead.publishedAt.localeCompare(b.candidate.lead.publishedAt),
  )) {
    const { lead } = story.candidate;
    if (!isFreshPublication(lead.publishedAt, now)) continue;
    const version = await edition(lead);
    const seen = exact.get(version);
    const urlOwner = urlOwners.get(story.sourceKey);
    const recap = !seen && isObviousRecap(lead, now);
    const links: Link[] = [];
    if (seen) links.push({ lead: seen, relation: "same", score: 2 });
    else if (!recap) {
      // Old deployments did not retain RSS text for every settled row.
      const old = legacy.get(story.sourceKey) ?? legacy.get(story.headlineKey);
      if (old) {
        if (!old.research_run_id || !old.url || !old.published || !old.ticker) continue;
        const original = { ...lead, ticker: old.ticker, url: old.url, publishedAt: old.published, summary: "" };
        const entry = restore({ ...old, original: JSON.stringify(original) })!;
        owners.set(original, entry);
        links.push({ lead: original, relation: "same", score: 2 });
      } else {
        for (const other of prior) {
          const hit = link(lead, other, other === urlOwner);
          if (hit) links.push(hit);
        }
        links.sort((a, b) => b.score - a.score);
        links.length = Math.min(links.length, links[0]?.relation === "same" ? 1 : 2);
        for (const hit of links) {
          if (hit.relation === "same") continue;
          hit.pair = pairs.push({ current: lead, previous: hit.lead }) - 1;
        }
      }
    }
    planned.push({ story, version, links, recap, reusedUrl: !!urlOwner });
    if (!seen && !recap) {
      prior.unshift(lead);
      exact.set(version, lead);
    }
    if (!recap && owners.get(seen ?? lead)?.info.decision !== "stale") {
      urlOwners.set(story.sourceKey, seen ?? lead);
    }
  }

  const decisions = await comparePairs(pairs, compare, async () => !!(await db.prepare(active).bind(owner, lease).first()));
  stats.compared = decisions.length;
  const changed = new Set<Entry>();
  for (const { story, version, links, recap, reusedUrl } of planned) {
    const { candidate, sourceKey, headlineKey } = story;
    const { lead } = candidate;
    let stale = recap;
    let parent: Entry | undefined;
    let update = false;
    let uncertain = false;
    for (const hit of links) {
      const entry = owners.get(hit.lead);
      if (!entry) {
        uncertain = true;
        continue;
      }
      const verdict = hit.pair === undefined ? hit.relation : decisions[hit.pair];
      if (!verdict || (verdict === "unknown" && hit.relation !== "update" && hit.score >= 0.55)) {
        uncertain = true;
        continue;
      }
      if (verdict === "stale") {
        stale = true;
        break;
      }
      if (verdict === "same") {
        parent = entry;
        update = false;
        break;
      }
      if (!parent && (verdict === "update" || (verdict === "unknown" && hit.relation === "update"))) {
        parent = entry;
        update = true;
      }
    }
    if (!parent && !stale && (reusedUrl || uncertain)) {
      stats.deferred++;
      continue;
    }
    if (parent && !stale && (!update || Date.parse(lead.publishedAt) < Date.parse(parent.info.lead.publishedAt))) {
      owners.set(lead, parent);
      if (parent.info.decision === "stale") continue;
      const newCopy = !parent.info.editions.includes(version);
      const newOutlet = !parent.info.urls.includes(sourceKey);
      if (newCopy || newOutlet) {
        // Seeding a fingerprint for a pre-upgrade row is not a new duplicate.
        const backfill = parent.row && !parent.row.intake_json && !newOutlet &&
          parent.info.editions.length === 0 && (await edition(parent.info.lead)) === version;
        if (newCopy) parent.info.editions.push(version);
        if (newOutlet) parent.info.urls.push(sourceKey);
        parent.dirty = true;
        if (backfill) stats.indexed++;
        else stats.merged++;
      }
      if (isFreshPublication(parent.info.lead.publishedAt, now)) {
        for (const ticker of candidate.tickers) {
          if (parent.candidate.tickers.includes(ticker)) continue;
          parent.candidate.tickers.push(ticker);
          parent.added = true;
        }
      }
      if (parent.dirty || parent.added) changed.add(parent);
      continue;
    }
    let key = stale ? await sha256("stale:" + version) : sourceKey;
    let editions = [version];
    let urls = [sourceKey];
    let replaces: HistoryRow | undefined;
    if (update && parent && !stale) {
      const old = parent.row;
      const queued = old && !old.research_run_id && old.attempts === 0 && old.candidate_json && !parent.candidate.after;
      if (!old || queued) {
        // Nothing has launched for this version. Retain any earlier baseline and
        // compact consecutive revisions into just the latest investigation.
        replaces = old ?? parent.replaces;
        editions = [...parent.info.editions, version];
        urls = [...new Set([...parent.info.urls, sourceKey])];
        candidate.tickers = [...new Set([...parent.candidate.tickers, ...candidate.tickers])];
        if (parent.info.lead.previous) lead.previous = parent.info.lead.previous;
        if (parent.candidate.after) candidate.after = parent.candidate.after;
        changed.delete(parent);
      } else if (old.status === "completed" && old.research_run_id) {
        lead.previous = { runId: old.research_run_id };
      } else if (old.candidate_json) {
        candidate.after = parent.key;
      } else if (reusedUrl) {
        continue;
      }
      if (reusedUrl && (lead.previous || candidate.after)) {
        lead.revision = version;
        key = await sha256(lead.url + "\n" + version);
      }
    }
    if (stale) stats.stale++;
    const entry: Entry = {
      key,
      headline: headlineKey,
      candidate,
      info: { lead, editions, urls, decision: stale ? "stale" : update ? "update" : "new" },
      replaces,
    };
    if (parent && (!parent.row || replaces) && update && !stale) {
      for (const [article, group] of owners) if (group === parent) owners.set(article, entry);
    }
    owners.set(lead, entry);
    changed.add(entry);
  }

  // Only one collector holds the owner lease. A completed callback may have
  // advanced a pending row during comparison, so never overwrite its new state.
  const fresh: Entry[] = [];
  stats.updates = [...changed].filter((item) => !item.row && item.info.decision === "update").length;
  for (const item of changed) {
    const metadata = JSON.stringify(item.info);
    if (item.replaces) {
      const row = item.replaces;
      const saved = await db
        .prepare(
          `UPDATE portfolio_news_sources SET source_key=?,headline_key=?,candidate_json=?,intake_json=?,reviewed_at=?,next_retry=0
          WHERE owner_key=? AND source_key=? AND candidate_json=? AND attempts=0 AND research_run_id IS NULL
          AND EXISTS (${active})`,
        )
        .bind(
          item.key,
          item.headline,
          JSON.stringify(item.candidate),
          metadata,
          now,
          owner,
          row.source_key,
          row.candidate_json,
          owner,
          lease,
        )
        .run();
      if (saved.meta.changes) stats.added++;
    } else if (!item.row) {
      fresh.push(item);
      if (item.info.decision !== "stale") stats.added++;
    } else {
      const row = item.row;
      if (item.added && (row.candidate_json || row.research_run_id)) {
        const saved = await db
          .prepare(
            `UPDATE portfolio_news_sources SET candidate_json=?,intake_json=?,next_retry=0
          WHERE owner_key=? AND source_key=? AND candidate_json IS ? AND next_retry=? AND EXISTS (${active})`,
          )
          .bind(JSON.stringify(item.candidate), metadata, owner, item.key, row.candidate_json, row.next_retry, owner, lease)
          .run();
        if (saved.meta.changes) stats.expanded++;
      } else if (item.dirty) {
        await db
          .prepare(
            `UPDATE portfolio_news_sources SET intake_json=? WHERE owner_key=? AND source_key=? AND EXISTS (${active})`,
          )
          .bind(metadata, owner, item.key, owner, lease)
          .run();
      }
    }
  }
  for (let i = 0; i < fresh.length; i += 24) {
    const batch = fresh.slice(i, i + 24).map(({ key, headline, candidate, info }) => ({
      key,
      headline,
      candidate: info.decision === "stale" ? null : candidate,
      info,
    }));
    await db
      .prepare(
        `INSERT INTO portfolio_news_sources(owner_key,source_key,headline_key,reviewed_at,candidate_json,intake_json)
      SELECT ?,json_extract(value,'$.key'),json_extract(value,'$.headline'),?,
        json_extract(value,'$.candidate'),json_extract(value,'$.info') FROM json_each(?) WHERE EXISTS (${active})
      ON CONFLICT(owner_key, source_key) DO NOTHING`,
      )
      .bind(owner, now, JSON.stringify(batch), owner, lease)
      .run();
  }
  return stats;
}
