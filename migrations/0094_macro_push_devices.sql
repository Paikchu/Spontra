CREATE TABLE macro_push_devices (
  installation_id TEXT PRIMARY KEY NOT NULL,
  device_token TEXT NOT NULL UNIQUE,
  environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
  user_sub TEXT NOT NULL,
  binding_id TEXT NOT NULL,
  registered_at INTEGER NOT NULL
);

CREATE INDEX macro_push_devices_user_idx ON macro_push_devices (user_sub, registered_at DESC);
