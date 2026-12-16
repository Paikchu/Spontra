-- One-time snapshot. Never infer a new report's identity from a matching fiscal date.
-- Scheduled discovery must not start new analyses for old, previously absorbed filings.
WITH known(ticker, accession) AS (
  SELECT ticker, accession_number FROM sec_filings
  UNION SELECT ticker, accession_number FROM sec_filing_summaries
  UNION SELECT substr(c.cache_key,length('sec:discovery:v1:')+1),json_extract(j.value,'$.accession')
    FROM sec_cache c, json_each(c.payload,'$.current') j
    WHERE c.cache_key GLOB 'sec:discovery:v1:*'
)
INSERT OR IGNORE INTO sec_cache(cache_key,payload)
SELECT 'filing-cutover:v1:'||ticker, json_group_array(accession)
FROM known WHERE length(accession)=20 GROUP BY ticker;

-- Freeze actual old pairs. A persisted membership wins. For older unbundled
-- reports pick the last earnings release before the statutory filing, only
-- inside that period. A preliminary update must not displace a named source.
WITH topics AS (
  SELECT substr(cache_key,length('report-topic:v1:')+1,
    instr(substr(cache_key,length('report-topic:v1:')+1),':')-1) ticker,
    json_extract(payload,'$.periodEnd') end_day,
    json_extract(payload,'$.canonicalAccession') owner,
    json_extract(payload,'$.artifactSubject') subject,
    json_extract(payload,'$.topicId') topic,
    json_extract(payload,'$.version') edition, payload
  FROM sec_cache WHERE cache_key GLOB 'report-topic:v1:*:earnings:????-??-??'
), docs AS (
  SELECT f.*, (coalesce(length(json_extract(s.payload,'$.report')),0)>0 OR length(coalesce(json_extract(s.payload,'$.headline'),''))>0 OR a.published_version IS NOT NULL) readable,
    json_extract(s.payload,'$.eventCategory') category, a.published_version
  FROM sec_filings f
  LEFT JOIN sec_filing_summaries s ON s.ticker=f.ticker AND s.accession_number=f.accession_number
  LEFT JOIN analysis_artifacts a ON a.ticker=f.ticker AND a.kind='filing-report' AND a.subject=f.accession_number
  WHERE f.form IN ('10-K','10-Q','20-F','40-F','10-K/A','10-Q/A','20-F/A','40-F/A','8-K','6-K')
), candidates AS (
  SELECT p.ticker, p.report_date period, p.accession_number periodic, r.accession_number release,
    t.topic,t.subject,t.edition,t.owner,p.readable p_ready,r.readable r_ready,
    (SELECT d.accession_number FROM docs d WHERE d.ticker=p.ticker AND d.cik=p.cik
      AND d.form=p.form||'/A' AND d.report_date=p.report_date AND d.readable
      ORDER BY d.filing_date DESC,d.accession_number DESC LIMIT 1) amendment,
    p.published_version pv,r.published_version rv,
    EXISTS(SELECT 1 FROM json_each(t.payload,'$.sources') s WHERE json_extract(s.value,'$.accessionNumber')=r.accession_number) member,
    r.filing_date release_day, p.filing_date formal_day
  FROM docs p JOIN docs r ON p.ticker=r.ticker AND p.cik=r.cik
    AND r.form IN ('8-K','6-K') AND p.form IN ('10-K','10-Q','20-F','40-F')
  LEFT JOIN topics t ON t.ticker=p.ticker AND t.end_day=p.report_date
  WHERE (p.readable OR r.readable OR t.topic IS NOT NULL OR EXISTS (SELECT 1 FROM docs d
    WHERE d.ticker=p.ticker AND d.cik=p.cik AND d.form=p.form||'/A' AND d.report_date=p.report_date AND d.readable))
    AND r.filing_date BETWEEN p.report_date AND date(p.report_date,'+120 days')
    AND (EXISTS(SELECT 1 FROM json_each(t.payload,'$.sources') s WHERE json_extract(s.value,'$.accessionNumber')=r.accession_number)
      OR (r.filing_date <= p.filing_date AND (r.category='earnings_update' OR
        (r.form='8-K' AND instr(','||replace(r.items,' ','')||',',',2.02,')>0))
        AND NOT EXISTS (SELECT 1 FROM sec_cache e WHERE e.cache_key='filing-quarter-alias:v1:'||r.ticker||':'||r.accession_number
          AND json_extract(e.payload,'$.topicId')<>coalesce(t.topic,''))
        AND NOT EXISTS (SELECT 1 FROM docs later WHERE later.ticker=p.ticker AND later.form IN ('10-K','10-Q','20-F','40-F')
          AND later.report_date>p.report_date AND later.report_date<=r.filing_date)))
), ranked AS (
  SELECT *,row_number() OVER (PARTITION BY ticker,periodic ORDER BY member DESC,release_day DESC,release DESC) rn,
    row_number() OVER (PARTITION BY ticker,release ORDER BY member DESC,period DESC,formal_day,periodic) pn
  FROM candidates
), pairs AS (
  SELECT ticker, periodic, release, amendment, json_object(
    'periodEnd',period,'periodic',periodic,'release',release,'amendment',amendment,
    'canonicalAccession',coalesce(owner,amendment,CASE WHEN p_ready THEN periodic ELSE release END),
    'artifactSubject',coalesce(subject,amendment,CASE WHEN p_ready THEN periodic ELSE release END),
    'topicId',coalesce(topic,'earnings:'||period),
    'version',coalesce(edition,CASE WHEN p_ready THEN pv ELSE rv END,1)) link
  FROM ranked WHERE rn=1 AND pn=1
)
INSERT OR IGNORE INTO sec_cache(cache_key,payload)
SELECT 'filing-shared:v1:'||ticker||':'||periodic,link FROM pairs
UNION ALL SELECT 'filing-shared:v1:'||ticker||':'||release,link FROM pairs
UNION ALL SELECT 'filing-shared:v1:'||ticker||':'||amendment,link FROM pairs WHERE amendment IS NOT NULL;

-- Invalidate feed and event caches without changing article hashes or publication dates.
UPDATE publication_revisions SET revision = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE resource IN ('filings','events');
