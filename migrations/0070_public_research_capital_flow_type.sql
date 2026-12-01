-- Allow 'capital-flow' in public_research_reports and record optional flow_scope.
-- D1 executes each migration inside an implicit transaction with foreign keys enforced
-- (PRAGMA foreign_keys=OFF is a no-op inside a transaction), so stage and drop the
-- referencing child table (public_research_versions) before rebuilding the parent table.

CREATE TABLE public_research_versions_backup (
  report_id TEXT NOT NULL,
  version TEXT NOT NULL,
  input_fingerprint TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  state TEXT NOT NULL,
  as_of TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  valid_until TEXT NOT NULL,
  published_at TEXT,
  supersedes TEXT,
  review_json TEXT,
  summary_json TEXT NOT NULL,
  error TEXT
);

INSERT INTO public_research_versions_backup (
  report_id,
  version,
  input_fingerprint,
  r2_key,
  state,
  as_of,
  generated_at,
  valid_until,
  published_at,
  supersedes,
  review_json,
  summary_json,
  error
)
SELECT
  report_id,
  version,
  input_fingerprint,
  r2_key,
  state,
  as_of,
  generated_at,
  valid_until,
  published_at,
  supersedes,
  review_json,
  summary_json,
  error
FROM public_research_versions;

DROP TABLE public_research_versions;

CREATE TABLE public_research_reports_v2 (
  report_id TEXT PRIMARY KEY,
  report_type TEXT NOT NULL CHECK(report_type IN ('macro', 'industry', 'capital-flow')),
  industry_id TEXT,
  flow_scope TEXT,
  current_version TEXT,
  freshness TEXT NOT NULL DEFAULT 'unavailable',
  updated_at TEXT NOT NULL
);

INSERT INTO public_research_reports_v2 (
  report_id,
  report_type,
  industry_id,
  flow_scope,
  current_version,
  freshness,
  updated_at
)
SELECT
  report_id,
  report_type,
  industry_id,
  NULL,
  current_version,
  freshness,
  updated_at
FROM public_research_reports;

DROP TABLE public_research_reports;
ALTER TABLE public_research_reports_v2 RENAME TO public_research_reports;

CREATE TABLE public_research_versions (
  report_id TEXT NOT NULL,
  version TEXT NOT NULL,
  input_fingerprint TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('draft', 'reviewing', 'reviewed', 'published', 'failed', 'withdrawn')),
  as_of TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  valid_until TEXT NOT NULL,
  published_at TEXT,
  supersedes TEXT,
  review_json TEXT,
  summary_json TEXT NOT NULL,
  error TEXT,
  PRIMARY KEY(report_id, version),
  FOREIGN KEY(report_id) REFERENCES public_research_reports(report_id)
);

INSERT INTO public_research_versions (
  report_id,
  version,
  input_fingerprint,
  r2_key,
  state,
  as_of,
  generated_at,
  valid_until,
  published_at,
  supersedes,
  review_json,
  summary_json,
  error
)
SELECT
  report_id,
  version,
  input_fingerprint,
  r2_key,
  state,
  as_of,
  generated_at,
  valid_until,
  published_at,
  supersedes,
  review_json,
  summary_json,
  error
FROM public_research_versions_backup;

DROP TABLE public_research_versions_backup;

CREATE INDEX IF NOT EXISTS public_research_history ON public_research_versions(report_id, published_at);
