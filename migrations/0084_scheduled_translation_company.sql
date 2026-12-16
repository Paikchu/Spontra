-- An absent row inherits the company's scheduled analysis setting.
CREATE TABLE scheduled_translation_company (
  ticker TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  updated_at TEXT NOT NULL
);
