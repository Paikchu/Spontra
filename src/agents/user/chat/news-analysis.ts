import type { AnalysisEnv } from "../../../operations.ts";
import type { NewsFinding } from "../../research/news-contract.ts";
import type { PortfolioNewsImpact, PortfolioNewsItem } from "../portfolio-risk/contract.ts";
import type { NewsBatch } from "./contract.ts";
import { findNewsBriefing, newsCompany, type NewsCoverage } from "./news-briefing.ts";
import { analyzeNewsImpacts, type NewsImpact } from "./news-impact.ts";

type Input = {
  finding: NewsFinding;
  batch: NewsBatch;
  coverage: NewsCoverage;
  userHash: string;
  stillAuthorized: () => Promise<boolean>;
};

export function ensureNewsImpacts(db: SqlStorage) {
  db.exec(`CREATE TABLE IF NOT EXISTS user_news_impacts (
    event_key TEXT NOT NULL, ticker TEXT NOT NULL, result_json TEXT,
    attempts INTEGER NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY(event_key, ticker)
  )`);
}

function quiet(finding: NewsFinding, unavailable: boolean): NewsFinding {
  return {
    ...finding,
    summary: unavailable ? "未能完成相关公司的影响分析。" : "该事件对当前匹配的公司没有可识别的新影响。",
    impact: "",
    research: { ...finding.research, verdict: unavailable ? "unverified" : "unchanged", watchFor: "" },
  };
}

// The event remains public. Only this per-user store knows which companies were
// considered together, including negative decisions. Never persist account data
// in the response returned to the monitor.
export class PortfolioNewsAnalysis {
  private readonly inFlight = new Map<string, Promise<void>>();

  async resolve(
    db: SqlStorage, env: AnalysisEnv, input: Input, analyze = analyzeNewsImpacts,
  ): Promise<PortfolioNewsItem | null> {
    const { finding, batch, coverage } = input;
    const anchor = newsCompany(finding);
    if (!anchor || !/^portfolio-news:[a-f0-9]{64}$/.test(finding.eventKey)) return null;
    const tickers = [...new Set(batch.tickers.filter(t => coverage.tickers.includes(t) && /^[A-Z0-9][A-Z0-9.-]{0,15}$/.test(t)))];
    if (!tickers.length) return null;

    // Serialize paid work on the same article. A concurrent callback can also
    // carry an expanded candidate set; reread the durable cache after it settles.
    const key = finding.eventKey;
    while (this.inFlight.has(key)) await this.inFlight.get(key);
    const now = new Date().toISOString();
    const prior = findNewsBriefing(db, tickers.map(ticker => ({ ...anchor, ticker })), now);
    const ready = new Map<string, NewsImpact>();
    const attempts = new Map<string, number>();
    for (const row of db.exec<{ticker: string; result_json: string | null; attempts: number}>(
      "SELECT ticker,result_json,attempts FROM user_news_impacts WHERE event_key=?", key,
    ).toArray()) {
      attempts.set(row.ticker, row.attempts);
      if (row.result_json) ready.set(row.ticker, JSON.parse(row.result_json));
    }
    for (const saved of prior?.companies ?? []) {
      if (ready.has(saved.ticker) || !saved.impact) continue;
      ready.set(saved.ticker, { ticker: saved.ticker, impact: saved.impact, watchFor: saved.watchFor, relevant: true });
    }
    const primary = finding.ticker;
    const canReuse = finding.impact.trim() && (!finding.participants?.length ||
      finding.participants.some(p => p.ticker === primary));
    // Briefings written before per-company storage still have their original
    // public impact in the research receipt. Do not analyze that issuer again.
    if (canReuse && prior?.exact && prior.companies.some(c => c.ticker === primary) && !ready.has(primary)) {
      ready.set(primary, { ticker: primary, relevant: true, impact: finding.impact, watchFor: finding.research.watchFor });
    }
    // A single already-analyzed primary needs only local position/guardrail formatting.
    if (canReuse && tickers.length === 1 && tickers[0] === primary && !ready.has(primary)) return finding;

    const missing = () => tickers.filter(t => !ready.has(t) && (attempts.get(t) ?? 0) < 2);
    const needed = missing();
    if (needed.length) {
      const work = (async () => {
        let answers: NewsImpact[];
        try {
          answers = await analyze(env, { finding, tickers: needed, runId: batch.runId,
            userHash: input.userHash, stillAuthorized: input.stillAuthorized });
        } catch (error) {
          if (error instanceof Error && error.message === "portfolio_access_changed") throw error;
          answers = [];
        }
        if (!await input.stillAuthorized()) throw new Error("portfolio_access_changed");
        // Save successes even if another row was malformed. A bounded retry on
        // the next scheduled wake includes only missing companies, never the article research.
        for (const ticker of needed) {
          const result = answers.find(row => row.ticker === ticker);
          if (result) ready.set(ticker, result);
          attempts.set(ticker, (attempts.get(ticker) ?? 0) + 1);
          db.exec(`INSERT INTO user_news_impacts (event_key,ticker,result_json,attempts,updated_at)
              VALUES(?,?,?,?,?) ON CONFLICT(event_key,ticker) DO UPDATE SET
              result_json=excluded.result_json,attempts=excluded.attempts,updated_at=excluded.updated_at`,
            key, ticker, result ? JSON.stringify(result) : null, attempts.get(ticker)!, now);
        }
        if (missing().length) throw new Error("news_impact_incomplete");
      })();
      this.inFlight.set(key, work);
      try { await work; } finally { this.inFlight.delete(key); }
    }
    const items = tickers.flatMap<PortfolioNewsImpact>(ticker => {
      const row = ready.get(ticker);
      if (!row) return ticker === primary && canReuse ? [finding] : [];
      if (!row.relevant) return [];
      return [{ ...finding, ticker, eventEvidence: true, impact: row.impact, research: { ...finding.research, watchFor: row.watchFor } }];
    });
    if (!items.length) return quiet(finding, tickers.some(ticker => !ready.has(ticker)));
    return items.length === 1 ? items[0] : { ...items[0], related: items.slice(1) };
  }
}
