-- A short-lived, independently verified symbol list for a disconnected broker.
-- Never imported into portfolio_cache or used for weights, trading or risk calculations.
CREATE TABLE portfolio_news_symbols (
  owner_key TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  tickers_json TEXT NOT NULL CHECK(json_valid(tickers_json) AND json_type(tickers_json) = 'array'),
  PRIMARY KEY (owner_key, connection_id)
);
