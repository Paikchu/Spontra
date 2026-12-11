-- Active UserAgent subscribers index for event-driven proactive briefings and risk-guardrail fan-out.
-- Each user's conversation state, guardrails, and briefings live inside their isolated UserAgent Durable Object SQLite.

CREATE TABLE user_agent_subscribers (
  user_sub TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  has_portfolio_access INTEGER NOT NULL DEFAULT 0,
  last_seen_at TEXT NOT NULL
);

CREATE INDEX user_agent_subscribers_portfolio_idx
  ON user_agent_subscribers(has_portfolio_access, last_seen_at DESC);
