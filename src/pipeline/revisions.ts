import { MAP_RESOURCES, type MapResource, type MapRevisions } from "../foundation/publishing/revisions-contract.ts";
import type { EventMessage } from "./messages.ts";
import type { EventType } from "./registry.ts";

const REVISES: Partial<Record<EventType, readonly MapResource[]>> = {
  "financials.published": ["company", "capital"],
  "map.derived": ["company", "capital"],
  "research.published": ["company", "filings", "events", "valuation"],
  "filings.indexed": ["filings"],
  "feature.settings": ["company", "filings", "events", "valuation"],
  "activity.indexed": ["events"],
  "activity.published": ["events", "filings"],
  "events.published": ["events"],
};

export function revisionStatements(
  db: D1Database,
  events: Pick<EventMessage, "type" | "ticker" | "at">[],
): D1PreparedStatement[] {
  const latest = new Map<string, { ticker: string; resource: MapResource; at: string }>();
  for (const event of events) {
    for (const resource of REVISES[event.type] ?? []) {
      const key = `${event.ticker}\u0000${resource}`;
      const seen = latest.get(key);
      if (!seen || event.at > seen.at) latest.set(key, { ticker: event.ticker, resource, at: event.at });
    }
  }
  return [...latest.values()].map((row) =>
    db
      .prepare(
        `INSERT INTO publication_revisions (ticker, resource, revision) VALUES (?, ?, ?)
         ON CONFLICT (ticker, resource) DO UPDATE SET revision = max(revision, excluded.revision)`,
      )
      .bind(row.ticker, row.resource, row.at),
  );
}

export async function readRevisions(db: D1Database, ticker: string): Promise<MapRevisions> {
  const rows = (
    await db
      .prepare("SELECT resource, max(revision) revision FROM publication_revisions WHERE ticker IN (?, '*') GROUP BY resource")
      .bind(ticker)
      .all<{ resource: string; revision: string }>()
  ).results;
  const revisions: MapRevisions = {};
  for (const row of rows) {
    if ((MAP_RESOURCES as readonly string[]).includes(row.resource)) {
      revisions[row.resource as MapResource] = row.revision;
    }
  }
  return revisions;
}
