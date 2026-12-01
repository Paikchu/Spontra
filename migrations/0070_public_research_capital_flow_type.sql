-- Allow 'capital-flow' in public_research_reports and record optional flow_scope while preserving public_research_versions FK.
PRAGMA foreign_keys=OFF;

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

PRAGMA foreign_keys=ON;
