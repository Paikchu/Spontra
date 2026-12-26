-- No row is seeded. Only a privileged D1 operator may request this one-off check.
-- Optional USD positions are transient and cleared on enqueue. Never store
-- account identifiers, credentials or device tokens in this table.
CREATE TABLE macro_owner_check (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  action TEXT NOT NULL CHECK (action IN ('start', 'push', 'done')),
  input_json TEXT CHECK (input_json IS NULL OR (action = 'start' AND json_valid(input_json) AND length(input_json) <= 65536)),
  status_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(status_json)),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
