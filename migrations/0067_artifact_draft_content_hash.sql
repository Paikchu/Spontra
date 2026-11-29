ALTER TABLE analysis_artifact_versions ADD COLUMN content_hash TEXT;
CREATE INDEX analysis_artifact_draft_content ON analysis_artifact_versions(artifact_id, content_hash, version DESC)
  WHERE status = 'draft' AND content_hash IS NOT NULL;
