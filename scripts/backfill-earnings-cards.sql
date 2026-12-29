-- Bind one JSON array of {publicationId, contentSha256} from the reviewed
-- editions. This queues only missing cards, never research.published.
INSERT INTO pipeline_outbox(id, type, ticker, detail, created_at)
SELECT 'earnings-card:' || p.publication_id, 'earnings.card.requested', p.ticker,
       json_object('publicationId', p.publication_id, 'contentSha256', p.content_sha256),
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM json_each(?) requested
JOIN research_publications p ON p.publication_id=json_extract(requested.value,'$.publicationId')
  AND p.content_sha256=json_extract(requested.value,'$.contentSha256')
JOIN research_current_publications c ON c.publication_id=p.publication_id AND c.subject_key=p.subject_key
LEFT JOIN research_earnings_cards card ON card.publication_id=p.publication_id
WHERE p.skill_id='earnings' AND p.accession_number IS NOT NULL
  AND c.ticker=p.ticker AND c.accession_number=p.accession_number
  AND card.card_json IS NULL AND (card.claim_id IS NULL OR card.claimed_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-3 minutes'))
  AND NOT EXISTS (SELECT 1 FROM pipeline_outbox pending WHERE pending.type='earnings.card.requested'
                  AND pending.ticker=p.ticker AND json_extract(pending.detail,'$.publicationId')=p.publication_id)
ON CONFLICT(id) DO NOTHING
RETURNING ticker, id;
