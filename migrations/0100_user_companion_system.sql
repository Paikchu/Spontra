-- Companion Investment System:
-- Investment profiles, watchlist metadata enrichment, companion push topic flag on
-- macro_push_devices, subscriber summary columns, earnings calendar cache, and
-- market signal technicals cache.

CREATE TABLE user_investment_profiles (
  profile_id TEXT PRIMARY KEY NOT NULL REFERENCES app_profiles(id) ON DELETE CASCADE,
  onboarding_status TEXT NOT NULL DEFAULT 'not_started'
    CHECK (onboarding_status IN ('not_started', 'in_progress', 'completed', 'skipped')),
  onboarding_step TEXT NOT NULL DEFAULT 'style'
    CHECK (onboarding_step IN ('style', 'portfolio_or_watchlist', 'watchlist_capture', 'guardrails_and_cadence', 'done')),
  primary_style TEXT NOT NULL DEFAULT 'hybrid'
    CHECK (primary_style IN (
      'fundamental_long_term',
      'value_contrarian',
      'growth_momentum',
      'technical_swing',
      'income_dividend',
      'options_overlay',
      'hybrid'
    )),
  secondary_styles_json TEXT NOT NULL DEFAULT '[]',
  holding_horizon TEXT NOT NULL DEFAULT 'medium_1_3y'
    CHECK (holding_horizon IN ('short_days_weeks', 'swing_weeks_months', 'medium_1_3y', 'long_3y_plus')),
  risk_tolerance TEXT NOT NULL DEFAULT 'moderate'
    CHECK (risk_tolerance IN ('conservative', 'moderate', 'aggressive')),
  max_drawdown_pct REAL,
  decision_framework_json TEXT NOT NULL DEFAULT '{}',
  reporting_prefs_json TEXT NOT NULL DEFAULT '{}',
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  profile_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

ALTER TABLE app_profile_watchlist ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE app_profile_watchlist ADD COLUMN display_name TEXT;
ALTER TABLE app_profile_watchlist ADD COLUMN is_etf INTEGER NOT NULL DEFAULT 0;
ALTER TABLE app_profile_watchlist ADD COLUMN coverage_tier TEXT NOT NULL DEFAULT 'market_only';
ALTER TABLE app_profile_watchlist ADD COLUMN note TEXT;

ALTER TABLE macro_push_devices ADD COLUMN companion_enabled INTEGER NOT NULL DEFAULT 0 CHECK (companion_enabled IN (0, 1));

ALTER TABLE user_agent_subscribers ADD COLUMN primary_style TEXT NOT NULL DEFAULT 'hybrid';
ALTER TABLE user_agent_subscribers ADD COLUMN onboarding_status TEXT NOT NULL DEFAULT 'not_started';
ALTER TABLE user_agent_subscribers ADD COLUMN timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai';

CREATE TABLE earnings_calendar (
  ticker TEXT NOT NULL,
  report_date TEXT NOT NULL,
  fiscal_date_ending TEXT,
  estimate_eps REAL,
  currency TEXT,
  source TEXT NOT NULL DEFAULT 'alpha_vantage',
  synced_at TEXT NOT NULL,
  PRIMARY KEY (ticker, report_date)
);

CREATE INDEX earnings_calendar_date_idx
  ON earnings_calendar(report_date, ticker);

CREATE TABLE market_signal_cache (
  ticker TEXT PRIMARY KEY NOT NULL,
  as_of_date TEXT NOT NULL,
  live_price REAL NOT NULL,
  prev_close REAL,
  change_pct REAL,
  indicators_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);
