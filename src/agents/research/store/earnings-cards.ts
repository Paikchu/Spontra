import { retryableReviewOutput } from "../../../ai/model-stream.ts";
import { isEarningsFiling, type FilingReportCard } from "../../../foundation/sec-filings/index.ts";
import { sha256 } from "../../../lib/sha256.ts";
import { callWorkerSecModel, type AnalysisEnv } from "../../../operations.ts";
import { CARD_PROMPT, CARD_RUBRIC_VERSION, readEarningsCard, reportLines, validateEarningsCard } from "../skills/earnings/card.ts";
import { getResearchSkillVersion } from "./skills.ts";

type Target = { ticker: string; publicationId: string; contentSha256: string };

type Edition = {
  body_r2_key: string;
  skill_version: number;
  form: string;
  items: string;
  accession_number: string;
};

const CLAIM_MS = 180_000;
const REQUEST_MS = 60_000;

// Read cards in one query even for a page of past versions. Only the matching
// publication and digest may share a card. Missing scores are distinct from neutral.
export async function earningsCards(db: D1Database, ids: string[]) {
  const cards = new Map<string, FilingReportCard>();
  if (!ids.length) return cards;
  const { results } = await db.prepare(
    `SELECT c.publication_id, c.card_json FROM research_earnings_cards c
     JOIN research_publications p ON p.publication_id=c.publication_id AND p.content_sha256=c.content_sha256
     WHERE c.publication_id IN (SELECT value FROM json_each(?)) AND c.card_json IS NOT NULL
       AND p.skill_id='earnings' AND p.ticker=c.ticker`,
  ).bind(JSON.stringify(ids)).all<{ publication_id: string; card_json: string }>().catch(() => {
    // A temporary failure reading an optional card must not hide the report.
    console.warn(JSON.stringify({ event: "earnings-cards-unavailable", count: ids.length }));
    return { results: [] };
  });
  for (const row of results) {
    const card = readEarningsCard(row.card_json);
    if (card) cards.set(row.publication_id, card);
  }
  return cards;
}

async function extract(
  env: AnalysisEnv, target: Target, edition: Edition, body: string, call: typeof callWorkerSecModel,
) {
  const skill = await getResearchSkillVersion(env.DB, env, "earnings", edition.skill_version);
  const lines = reportLines(body);
  const { ticker, publicationId } = target;
  let correction: { issue: string; draft?: FilingReportCard } | undefined;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const raw = await call(env, fetch, "earnings-card-" + attempt, CARD_PROMPT,
        { ticker, form: edition.form, accessionNumber: edition.accession_number, lines, correction },
        skill.modelId, REQUEST_MS, {
          providerId: skill.providerId ?? undefined, ticker, reasoning: "low", maxTokens: 4096,
          runId: "card:" + publicationId, kind: "research-earnings-card",
        });
      const checked = validateEarningsCard(raw, lines);
      if (checked.ok) return checked.card;
      if (attempt === 2 && checked.shorter) return checked.shorter;
      correction = { issue: checked.issue, ...("draft" in checked ? { draft: checked.draft } : {}) };
    } catch (error) {
      if (!retryableReviewOutput(error)) throw error;
      correction = { issue: "上次输出不完整，请精简并只返回完整的 JSON 对象。" };
    }
  }
  throw new InvalidCard(correction?.issue);
}

class InvalidCard extends Error {}

// The same operation handles automatic publication and explicit backfills.
// Never launch research, write R2, switch publication pointers or notify subscribers here.
export async function scorePublishedEarnings(
  env: AnalysisEnv, target: Target, call: typeof callWorkerSecModel = callWorkerSecModel,
) {
  const db = env.DB;
  if (!db) throw new Error("D1 unavailable");
  const { ticker, publicationId, contentSha256 } = target;
  const edition = await db.prepare(
    `SELECT p.body_r2_key, p.accession_number, r.skill_version, f.form, COALESCE(f.items,'') AS items
     FROM research_current_publications c
     JOIN research_publications p ON p.publication_id=c.publication_id AND p.subject_key=c.subject_key
     JOIN sec_filings f ON f.ticker=p.ticker AND f.accession_number=p.accession_number
     JOIN research_runs r ON r.run_id=p.run_id
     WHERE p.publication_id=? AND p.ticker=? AND p.content_sha256=? AND p.skill_id='earnings'
       AND c.ticker=p.ticker AND c.accession_number=p.accession_number
       AND NOT EXISTS (SELECT 1 FROM research_earnings_cards a WHERE a.publication_id=p.publication_id AND a.card_json IS NOT NULL)`,
  ).bind(publicationId, ticker, contentSha256).first<Edition>();
  if (!edition || !isEarningsFiling(edition)) return "skipped";

  // A duplicate delivery, including one from an ambiguous queue acknowledgement,
  // cannot start a second paid request while the first one is still live.
  const claim = crypto.randomUUID();
  const now = Date.now();
  const acquired = await db.prepare(
    `INSERT INTO research_earnings_cards(publication_id, content_sha256, ticker, rubric_version, claim_id, claimed_at)
     VALUES(?, ?, ?, ?, ?, ?)
     ON CONFLICT(publication_id) DO UPDATE SET claim_id=excluded.claim_id, claimed_at=excluded.claimed_at,
       rubric_version=excluded.rubric_version, attempts=attempts+1, last_error=NULL
     WHERE card_json IS NULL AND content_sha256=excluded.content_sha256 AND (claim_id IS NULL OR claimed_at<?)
     RETURNING publication_id`,
  ).bind(publicationId, contentSha256, ticker, CARD_RUBRIC_VERSION, claim, new Date(now).toISOString(),
    new Date(now - CLAIM_MS).toISOString()).first();
  if (!acquired) return "busy";

  try {
    const body = await (await env.SEC_FILINGS.get(edition.body_r2_key))?.text();
    if (!body || await sha256(body) !== contentSha256) throw new Error("Published Markdown unavailable or changed");
    const card = await extract(env, target, edition, body, call);
    const saved = await db.prepare(
      `UPDATE research_earnings_cards SET card_json=?, scored_at=?, claim_id=NULL
       WHERE publication_id=? AND claim_id=? AND card_json IS NULL AND EXISTS (
         SELECT 1 FROM research_current_publications c JOIN research_publications p ON c.publication_id=p.publication_id
         WHERE p.publication_id=? AND p.content_sha256=? AND p.skill_id='earnings'
           AND c.ticker=? AND c.accession_number=? AND c.subject_key=p.subject_key)
       RETURNING publication_id`,
    ).bind(JSON.stringify(card), new Date().toISOString(), publicationId, claim, publicationId, contentSha256,
      ticker, edition.accession_number).first();
    if (!saved) {
      await db.prepare("DELETE FROM research_earnings_cards WHERE publication_id=? AND claim_id=? AND card_json IS NULL")
        .bind(publicationId, claim).run();
      return "superseded";
    }
    return "scored";
  } catch (error) {
    const invalid = error instanceof InvalidCard;
    await db.prepare(
      "UPDATE research_earnings_cards SET claim_id=NULL, last_error=? WHERE publication_id=? AND claim_id=?",
    ).bind(invalid ? error.message : "无法读取报告或调用评分服务", publicationId, claim).run();
    if (invalid) return "invalid";
    throw error;
  }
}
