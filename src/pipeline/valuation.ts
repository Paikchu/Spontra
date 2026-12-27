import type { AnalysisEnv } from "../operations.ts";
import {
  closingPrices,
  findActiveRunBySubject,
  launchResearchRun,
  readPublishedResearch,
  refreshReason,
  sourceState,
} from "../agents/research/index.ts";
import { companyPolicyEnvironment, featureTickersFor } from "../foundation/financials/data/company-policy.ts";
import { sha256 } from "../lib/sha256.ts";
import { outboxStatement } from "./outbox.ts";
import type { TaskImplementation, TaskOutcome } from "./tasks.ts";

const dayMs = 86_400_000;
const version = "research-valuation.v1";

export const valuationTask = {
  version,
  async run(env, ticker, { now }, launch = launchResearchRun): Promise<TaskOutcome> {
    const db = env.DB!;
    const skip = (skipped: string): TaskOutcome => ({ status: "done", detail: { skipped } });
    if (!featureTickersFor(await companyPolicyEnvironment(env), "valuation").includes(ticker))
      return skip("valuation feature disabled");
    const subjectKey = "valuation:" + ticker;
    // Existing flags from the retired product must not silently start a first model.
    const current = await readPublishedResearch(env, subjectKey);
    if (!current?.valuation) return skip("initial valuation requires admin publication");
    const b = current.valuation.basis;
    const state = await sourceState(db, ticker, b.financialVersion, now);
    const reason = refreshReason(current.valuation, state, now);
    if (!reason) return skip("inputs unchanged");
    if (!state.businessId) return skip("business assumptions unavailable");
    if (await findActiveRunBySubject(db, subjectKey))
      return { status: "later", afterMs: 120_000, detail: { waiting: "valuation in progress" } };
    const inProgress = await db
      .prepare(
        `SELECT run_id FROM research_runs
      WHERE ticker=? AND skill_id IN ('business','earnings') AND status IN ('planning','running','writing')
        AND updated_at>? LIMIT 1`,
      )
      .bind(ticker, new Date(+now - 3600000).toISOString())
      .first();
    if (inProgress) return { status: "later", afterMs: 120_000, detail: { waiting: "upstream research" } };
    const financials = await db
      .prepare(
        `SELECT c.version_id AS currentId FROM financial_complete_versions v
      JOIN financial_complete_current c ON c.cik=v.cik WHERE v.version_id=?`,
      )
      .bind(b.financialVersion)
      .first<{ currentId: string }>();
    if (!financials) return skip("financials unavailable");
    const fingerprint = await sha256(
      JSON.stringify([
        version,
        current.publicationId,
        state.businessId,
        state.earningsId,
        financials.currentId,
        state.accession,
        current.valuation.proposal.reviewAt,
      ]),
    );
    const tried = await db
      .prepare(`SELECT run_id FROM research_runs WHERE subject_key=? AND source_fingerprint=? LIMIT 1`)
      .bind(subjectKey, fingerprint)
      .first();
    if (tried) return skip("input already attempted");
    const result = await launch(env, {
      skillId: "valuation",
      ticker,
      triggerMode: "auto",
      sourceFingerprint: fingerprint,
    });
    if (result.reused) return { status: "later", afterMs: 120_000, detail: { waiting: "concurrent run" } };
    return { status: "done", detail: { reason, runId: result.run.runId } };
  },
} satisfies TaskImplementation;

// Price polling is deliberately independent of AI. Record only completed sessions,
// never rewrite a historical price with a later, possibly split-adjusted quote.
export async function refreshValuationData(
  env: Pick<AnalysisEnv, "DB">,
  now = new Date(),
  fetcher: typeof fetch = fetch,
) {
  if (!env.DB) return { checked: 0, quotes: 0, requests: 0 };
  const db = env.DB,
    at = now.toISOString();
  const nyDay = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const rows = await db
    .prepare(
      `SELECT v.publication_id,v.ticker,v.review_on,v.review_requested_at,v.last_price_check,
      (SELECT max(q.trading_day) FROM research_valuation_closes q WHERE q.ticker=v.ticker) AS price_day
    FROM research_current_publications p JOIN research_valuation_versions v ON v.publication_id=p.publication_id
    WHERE p.skill_id='valuation' AND (v.last_price_check IS NULL OR v.last_price_check<? OR (v.review_on<=? AND v.review_requested_at IS NULL))
    ORDER BY v.last_price_check,v.ticker LIMIT 12`,
    )
    .bind(new Date(+now - 55 * 60_000).toISOString(), at.slice(0, 10))
    .all<{
      publication_id: string;
      ticker: string;
      review_on: string;
      review_requested_at: string | null;
      last_price_check: string | null;
      price_day: string | null;
    }>();
  let quotes = 0,
    requests = 0;
  const jobs = [...rows.results];
  async function lane() {
    while (jobs.length) {
      const row = jobs.shift()!;
      const id = row.publication_id;
      const updates: D1PreparedStatement[] = [];
      if (row.review_on <= at.slice(0, 10) && !row.review_requested_at) {
        updates.push(
          outboxStatement(
            db,
            { type: "valuation.review_requested", ticker: row.ticker, detail: { publicationId: id } },
            at,
            {
              sql: "EXISTS(SELECT 1 FROM research_valuation_versions WHERE publication_id=? AND review_requested_at IS NULL)",
              binds: [id],
            },
          ),
        );
        updates.push(
          db
            .prepare("UPDATE research_valuation_versions SET review_requested_at=? WHERE publication_id=?")
            .bind(at, id),
        );
        requests++;
      }
      const today = Date.parse(nyDay);
      const weekday = new Date(today).getUTCDay();
      const needsQuote =
        !row.price_day ||
        today - Date.parse(row.price_day) > 3 * dayMs ||
        (weekday > 0 && weekday < 6 && row.price_day < nyDay && now.getUTCHours() >= 17);
      if (needsQuote) {
        const result = await closingPrices(row.ticker, now, (input, init) =>
          fetcher(input, { ...init, signal: AbortSignal.timeout(8000) }),
        ).catch(() => null);
        const quote = result?.quote;
        if (quote && (!row.price_day || quote.day > row.price_day)) {
          updates.push(
            db
              .prepare(
                `INSERT INTO research_valuation_closes(ticker,trading_day,close,currency,recorded_at,source_url,closed_at)
            VALUES(?,?,?,?,?,?,?) ON CONFLICT(ticker,trading_day) DO NOTHING`,
              )
              .bind(row.ticker, quote.day, quote.price, quote.currency, at, quote.url, quote.closedAt ?? null),
          );
          updates.push(
            db
              .prepare(
                `INSERT INTO publication_revisions(ticker,resource,revision) VALUES(?,'valuation',?)
            ON CONFLICT(ticker,resource) DO UPDATE SET revision=max(revision,excluded.revision)`,
              )
              .bind(row.ticker, at),
          );
          quotes++;
        }
      }
      updates.push(
        db.prepare("UPDATE research_valuation_versions SET last_price_check=? WHERE publication_id=?").bind(at, id),
      );
      await db.batch(updates);
    }
  }
  await Promise.all([lane(), lane(), lane()]);
  return { checked: rows.results.length, quotes, requests };
}
