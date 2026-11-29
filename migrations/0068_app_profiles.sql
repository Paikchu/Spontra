CREATE TABLE app_profiles (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE app_profile_watchlist (
  profile_id TEXT NOT NULL REFERENCES app_profiles(id) ON DELETE CASCADE,
  ticker TEXT NOT NULL,
  added_at TEXT NOT NULL,
  PRIMARY KEY (profile_id, ticker)
);

CREATE INDEX app_profile_watchlist_order ON app_profile_watchlist(profile_id, added_at DESC, ticker);
