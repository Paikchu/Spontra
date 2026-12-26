import { outboxInsertMany, outboxStatement, type OutboxEvent } from "../../../pipeline/outbox.ts";

type PublicationEvent = OutboxEvent;
type WriteGuard = { sql: string; binds: unknown[] };

/** Emits `financials.published` when a republication completes (retired `content.published` removed). */
export function contentPublishedStatement(db: D1Database, ticker: string, at = new Date().toISOString(), guard?: WriteGuard, causeId?: string): D1PreparedStatement {
  return outboxStatement(db, { type: "financials.published", ticker, causeId }, at, guard);
}

export function publicationOutboxInserts(event: PublicationEvent, at = new Date().toISOString(), guard?: WriteGuard): Array<{ sql: string; values: unknown[] }> {
  return [outboxInsertMany([event], at, guard)];
}

export function publicationOutboxStatements(db: D1Database, event: PublicationEvent, at = new Date().toISOString(), guard?: WriteGuard): D1PreparedStatement[] {
  return publicationOutboxInserts(event, at, guard).map(statement => db.prepare(statement.sql).bind(...statement.values));
}
