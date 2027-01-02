CREATE TABLE auth_identities (
  provider TEXT NOT NULL,
  provider_subject TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES app_profiles(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  email_verified INTEGER NOT NULL DEFAULT 0 CHECK (email_verified IN (0, 1)),
  display_name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT NOT NULL,
  PRIMARY KEY (provider, provider_subject)
);

CREATE INDEX auth_identities_user_idx ON auth_identities(user_id);
CREATE INDEX auth_identities_email_idx ON auth_identities(lower(email));

CREATE TABLE auth_sessions (
  session_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES app_profiles(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  client_type TEXT NOT NULL CHECK (client_type IN ('ios', 'web')),
  refresh_token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_used_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX auth_sessions_user_active_idx ON auth_sessions(user_id, revoked_at);
CREATE INDEX auth_sessions_expires_idx ON auth_sessions(expires_at);

CREATE TABLE auth_oauth_states (
  state_hash TEXT PRIMARY KEY NOT NULL,
  client_type TEXT NOT NULL CHECK (client_type IN ('ios', 'web')),
  origin TEXT NOT NULL,
  return_to TEXT NOT NULL,
  code_challenge TEXT,
  nonce TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT
);

CREATE INDEX auth_oauth_states_expires_idx ON auth_oauth_states(expires_at);

CREATE TABLE auth_exchange_codes (
  code_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES app_profiles(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  client_type TEXT NOT NULL CHECK (client_type IN ('ios', 'web')),
  code_challenge TEXT,
  redirect_uri TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT
);

CREATE INDEX auth_exchange_codes_expires_idx ON auth_exchange_codes(expires_at);
