-- Legacy registrations opted in to macro alerts only. The news switch is per installation.
ALTER TABLE macro_push_devices ADD COLUMN macro_enabled INTEGER NOT NULL DEFAULT 1 CHECK (macro_enabled IN (0, 1));
ALTER TABLE macro_push_devices ADD COLUMN portfolio_news_enabled INTEGER NOT NULL DEFAULT 0 CHECK (portfolio_news_enabled IN (0, 1));
