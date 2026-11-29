-- A reader pins the complete directory it opened. Documents can be shared by versions.
CREATE TABLE business_map_documents (
 ticker TEXT NOT NULL,
 document_id TEXT NOT NULL,
 payload TEXT NOT NULL,
 PRIMARY KEY (ticker, document_id)
);

CREATE TABLE business_map_versions (
 ticker TEXT NOT NULL,
 version TEXT NOT NULL,
 directory TEXT NOT NULL,
 PRIMARY KEY (ticker, version)
);

CREATE TABLE business_map_current (
 ticker TEXT PRIMARY KEY,
 version TEXT NOT NULL,
 expected_version TEXT,
 FOREIGN KEY (ticker, version) REFERENCES business_map_versions(ticker, version)
);

CREATE TRIGGER business_map_document_immutable
BEFORE UPDATE ON business_map_documents WHEN NEW.payload != OLD.payload
BEGIN
 SELECT RAISE(ABORT, 'immutable business map document');
END;

CREATE TRIGGER business_map_version_immutable
BEFORE UPDATE ON business_map_versions WHEN NEW.directory != OLD.directory
BEGIN
 SELECT RAISE(ABORT, 'immutable business map directory');
END;

-- Check the version the producer started with, inside the same D1 write transaction.
CREATE TRIGGER business_map_compare_current BEFORE INSERT ON business_map_current
WHEN (SELECT version FROM business_map_current WHERE ticker = NEW.ticker) IS NOT NEW.expected_version
 AND (SELECT version FROM business_map_current WHERE ticker = NEW.ticker) IS NOT NEW.version
BEGIN
 SELECT RAISE(ABORT, 'business map current version changed');
END;

CREATE TRIGGER business_map_first_revision AFTER INSERT ON business_map_current
BEGIN
 INSERT INTO publication_revisions (ticker, resource, revision)
 VALUES (NEW.ticker, 'businessMap', strftime('%Y-%m-%dT%H:%M:%fZ','now'))
 ON CONFLICT(ticker,resource) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER business_map_next_revision AFTER UPDATE OF version ON business_map_current
WHEN NEW.version != OLD.version
BEGIN
 UPDATE publication_revisions SET revision=max(strftime('%Y-%m-%dT%H:%M:%fZ','now'),
  strftime('%Y-%m-%dT%H:%M:%fZ',revision,'+0.001 seconds'))
 WHERE ticker=NEW.ticker AND resource='businessMap';
END;
