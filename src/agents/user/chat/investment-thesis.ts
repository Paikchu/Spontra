import { normalizeTicker } from "../../../foundation/financials/runtime/policy.ts";

export type InvestmentThesis = { text: string; recordedAt: string };

export function ensureInvestmentTheses(db: SqlStorage) {
  db.exec(`CREATE TABLE IF NOT EXISTS user_investment_theses (
    ticker TEXT PRIMARY KEY, thesis TEXT NOT NULL, recorded_at TEXT NOT NULL
  )`);
}

export function readInvestmentThesis(db: SqlStorage, ticker: string, asOf: string): InvestmentThesis | null {
  const row = db.exec<{ thesis: string; recorded_at: string }>(
    "SELECT thesis, recorded_at FROM user_investment_theses WHERE ticker = ? AND recorded_at <= ?", ticker, asOf,
  ).toArray()[0];
  return row ? { text: row.thesis, recordedAt: row.recorded_at } : null;
}

// Only explicit, complete user commands can change a baseline. Never infer a
// personal thesis from assistant output, a ticker mention, or a research note.
export function handleThesisCommand(db: SqlStorage, text: string, nowIso: string): string | null {
  const match = /^(记录|查看|删除)投资逻辑\s+\$?([a-zA-Z][a-zA-Z0-9.-]{0,15})(?:\s+([\s\S]+))?$/.exec(text.trim());
  if (!match) return null;
  const [, operation, symbol, rest] = match;
  const ticker = normalizeTicker(symbol);
  if (!ticker) return "请提供有效的股票代码。";
  if (operation === "记录") {
    const reason = rest?.trim();
    if (!reason || reason.length > 600) return `请在「记录投资逻辑 ${ticker}」之后写下 1 至 600 字的持有理由。`;
    db.exec(
      `INSERT INTO user_investment_theses(ticker, thesis, recorded_at) VALUES (?, ?, ?)
       ON CONFLICT(ticker) DO UPDATE SET thesis=excluded.thesis, recorded_at=excluded.recorded_at`,
      ticker, reason, nowIso,
    );
    return `已记录 ${ticker} 的投资逻辑。下次重大宏观变化时，若你仍持有该标的，我会对照最新财报复核这条判断。可发送「删除投资逻辑 ${ticker}」停止使用。`;
  }
  if (rest) return null;
  const thesis = readInvestmentThesis(db, ticker, nowIso);
  if (!thesis) return `尚未记录 ${ticker} 的投资逻辑。`;
  if (operation === "查看") return `${ticker} · ${thesis.recordedAt.slice(0, 10)} 记录的投资逻辑\n${thesis.text}`;
  db.exec("DELETE FROM user_investment_theses WHERE ticker = ?", ticker);
  return `已删除 ${ticker} 的投资逻辑，后续分析不再使用。历史会话和已生成的简报保留原文。`;
}
