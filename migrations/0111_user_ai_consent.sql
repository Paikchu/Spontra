CREATE TABLE user_ai_consents (
  profile_id TEXT PRIMARY KEY NOT NULL REFERENCES app_profiles(id) ON DELETE CASCADE,
  granted INTEGER NOT NULL DEFAULT 0 CHECK (granted IN (0, 1)),
  disclosure_version TEXT,
  granted_at TEXT,
  revoked_at TEXT,
  updated_at TEXT NOT NULL
);
