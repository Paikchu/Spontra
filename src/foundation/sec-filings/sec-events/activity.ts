import type { MaterialFiling } from "../../filing-material/contract.ts";
import { shownLayers } from "../../policy/feature-settings.ts";
import type { CompanyEvent, EventSummary, EventsPublication } from "./events-contract.ts";
import { classifyEvent, parseItems } from "./events-runtime.ts";
import { newestDisclosure } from "../sec/chronology.ts";

type Row = {
  title: string | null;
  description: string | null;
  published: string | null;
  filing: string;
  summary: string | null;
  attempts: number;
  financial: number;
  notify: number;
  blocked: number;
};
export async function readActivity(db: D1Database, ticker: string, accessions?: string[]) {
  const { results } = await db
    .prepare(
      `SELECT a.filing,a.summary,a.attempts,a.financial,a.notify,
    p.title,p.summary description,p.published_at published,
    json_extract(m.payload,'$.status')='blocked' blocked
    FROM sec_activity a LEFT JOIN sec_cache m ON m.cache_key='filing-material:state:v1:'||a.ticker||':'||a.accession
    LEFT JOIN research_current_publications c ON c.subject_key='earnings:'||a.ticker||':'||a.accession AND c.ticker=a.ticker
    LEFT JOIN research_publications p ON p.publication_id=c.publication_id AND p.accession_number=a.accession AND p.skill_id='earnings'
    WHERE a.ticker=? ${accessions ? "AND a.accession IN (SELECT value FROM json_each(?))" : ""}
    ORDER BY a.filed_at DESC,a.accepted_at DESC,a.accession DESC LIMIT 200`,
    )
    .bind(ticker, ...(accessions ? [JSON.stringify(accessions)] : []))
    .all<Row>();
  if (!results.length || !(await shownLayers(db, ticker)).filings) return [];
  return results.map((row) => ({
    filing: JSON.parse(row.filing) as MaterialFiling,
    summary:
      row.title && row.published
        ? {
            headline: row.title,
            analystView: row.description || row.title,
            generatedAt: row.published,
            bullets: [],
            eventCategory: null,
          }
        : row.summary
          ? (JSON.parse(row.summary) as EventSummary)
          : null,
    status:
      row.summary || row.published
        ? ("ready" as const)
        : row.attempts >= 4 || row.blocked
          ? ("unavailable" as const)
          : ("pending" as const),
    financial: !!row.financial,
    notify: !!row.notify && !row.published,
  }));
}

export async function mergeActivity(
  db: D1Database,
  ticker: string,
  base: EventsPublication | null,
): Promise<EventsPublication | null> {
  const rows = await readActivity(db, ticker);
  if (!rows.length) return base;
  const entries = new Map((base?.events ?? []).map((e) => [e.id, e]));
  for (const { filing: f, summary, status, financial } of rows) {
    const old = entries.get(f.accession);
    const items = parseItems(f.items ?? "");
    const event: CompanyEvent = old ?? {
      id: f.accession,
      ticker,
      form: f.form,
      items,
      description: f.form,
      filedAt: f.filedAt,
      acceptedAt: f.acceptedAt,
      eventDate: f.reportDate || f.filedAt,
      class: classifyEvent(f.form, items),
      edgarUrl: f.indexUrl,
      documentUrl: f.documentUrl,
      exhibits: [],
      insider: null,
      summary: null,
      title: null,
      importance: "normal",
    };
    entries.set(f.accession, {
      ...event,
      summary,
      analysisStatus: status,
      financial,
      title: summary?.headline ?? event.title ?? (items.includes("1.05") ? "重大网络安全事件" : f.form + " 申报"),
      importance: items.includes("1.05") ? "key" : event.importance,
    });
  }
  return {
    schemaVersion: "events.v1",
    ticker,
    checkedAt: base?.checkedAt ?? rows[0]!.filing.acceptedAt ?? rows[0]!.filing.filedAt,
    pendingInsider: base?.pendingInsider ?? 0,
    events: [...entries.values()].sort(newestDisclosure),
  };
}
