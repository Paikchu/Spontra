import type { AnalysisEnv } from "../../../operations.ts";
import type { MacroSignalCard, MacroCompanyImpact, UserAgentBubble, UserBriefingSeverity } from "./contract.ts";
import { readInvestmentThesis } from "./investment-thesis.ts";
import {
  COMPANY_BATCH_SIZE, missingCompany, reviewCompanyBatch, summarizeCompanies, type CompanyPosition,
} from "./macro-company.ts";

export type MacroDraft = {
  eventKey: string;
  category: "macro_signal" | "guardrail_breach";
  title: string;
  summary: string;
  severity: UserBriefingSeverity;
  bubbles: UserAgentBubble[];
  cards: MacroSignalCard[];
};

export type ReviewCursor = { id: string; offset: number };
export type MacroReview = {
  userId: string;
  asOf: string;
  draft: MacroDraft;
  holdings: CompanyPosition[];
  companies: MacroCompanyImpact[];
};

// A schedule carries only a cursor. Holdings, checkpoints and the draft stay in
// the user's private SQL store, outside the chat model and shared cron payload.
export function ensureReviews(db: SqlStorage) {
  db.exec(`CREATE TABLE IF NOT EXISTS user_macro_reviews (
    id TEXT PRIMARY KEY, event_key TEXT NOT NULL UNIQUE, progress INTEGER NOT NULL,
    updated_at TEXT NOT NULL, payload TEXT NOT NULL
  )`);
}

export function enqueueReview(db: SqlStorage, input: Omit<MacroReview, "companies">): ReviewCursor | null {
  const id = crypto.randomUUID();
  const inserted = db.exec<{ id: string }>(
    "INSERT OR IGNORE INTO user_macro_reviews VALUES (?, ?, 0, ?, ?) RETURNING id",
    id, input.draft.eventKey, input.asOf, JSON.stringify({ ...input, companies: [] }),
  ).toArray();
  return inserted.length ? { id, offset: 0 } : null;
}

export function loadReview(db: SqlStorage, cursor: ReviewCursor): MacroReview | null {
  const row = db.exec<{ payload: string }>("SELECT payload FROM user_macro_reviews WHERE id = ? AND progress = ?",
    cursor.id, cursor.offset).toArray()[0];
  return row ? JSON.parse(row.payload) as MacroReview : null;
}

export function discardReview(db: SqlStorage, cursor: ReviewCursor) {
  db.exec("DELETE FROM user_macro_reviews WHERE id = ? AND progress = ?", cursor.id, cursor.offset);
}

export function stalledReviews(db: SqlStorage, now = Date.now()): ReviewCursor[] {
  return db.exec<ReviewCursor>(
    "SELECT id, progress AS offset FROM user_macro_reviews WHERE updated_at < ? ORDER BY updated_at LIMIT 5",
    new Date(now - 3 * 60_000).toISOString(),
  ).toArray();
}

export async function reviewNextBatch(
  db: SqlStorage, cursor: ReviewCursor, review: MacroReview, env: AnalysisEnv, userHash: string,
  runBatch = reviewCompanyBatch, stillAuthorized?: () => boolean,
): Promise<ReviewCursor | null> {
  const holdings = review.holdings.slice(cursor.offset, cursor.offset + COMPANY_BATCH_SIZE);
  const companies = await runBatch(env, {
    asOf: review.asOf, holdings, cards: review.draft.cards, userHash, stillAuthorized, runId: `macro-${cursor.id}-${cursor.offset}`,
  }, (ticker) => readInvestmentThesis(db, ticker, review.asOf)).catch(() =>
    holdings.map((h) => missingCompany(h, "财报读取或分析中断，未得出结论。")));
  review.companies.push(...companies);
  const offset = review.companies.length;
  const saved = db.exec<{ id: string }>(
    "UPDATE user_macro_reviews SET progress = ?, updated_at = ?, payload = ? WHERE id = ? AND progress = ? RETURNING id",
    offset, new Date().toISOString(), JSON.stringify(review), cursor.id, cursor.offset,
  ).toArray();
  return saved.length ? { id: cursor.id, offset } : null;
}

export function finishReview(review: MacroReview): MacroDraft {
  const { companies, draft, holdings } = review;
  const analysis = summarizeCompanies([
    ...companies,
    ...holdings.slice(companies.length).map((h) => missingCompany(h, "后台分析未能完成，暂不提供公司结论。")),
  ]);
  const [first, ...other] = draft.cards;
  const summary = analysis.summary;
  return {
    ...draft,
    cards: [{ ...first!, companyAnalysis: analysis }, ...other],
    summary: `${summary} ${draft.summary}`.slice(0, 320),
    bubbles: [{ bubbleId: `review_${first!.cardId}`, text: summary }, ...draft.bubbles],
  };
}
