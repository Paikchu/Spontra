export const PRIMARY_MAP_RESOURCES = ["company", "capital", "valuation"] as const;
export const STREAM_MAP_RESOURCES = ["events", "filings"] as const;
export const MAP_RESOURCES = [...PRIMARY_MAP_RESOURCES, ...STREAM_MAP_RESOURCES] as const;
export type MapResource = (typeof MAP_RESOURCES)[number];
export type MapRevisions = Partial<Record<MapResource, string>>;

export const DISPLAY_CONFIG_TOKEN = /^[01]{4,5}(?:-[01])?$/;

export type RevisionsResponse = { schemaVersion: "revisions.v1"; ticker: string; revisions: MapRevisions; config?: string };

export const REVISION = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
