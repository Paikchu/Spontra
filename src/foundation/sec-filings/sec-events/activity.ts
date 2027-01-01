import { cachedBrief, usefulTitle } from "./brief.ts";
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
  review: string | null;
  review_attempts: number;
  claim: string | null;
  retry_at: number;
  historical: number;
  research: string | null;
};

function reviewState(
  row: Row,
  summary: EventSummary | null,
  complete: boolean,
): NonNullable<CompanyEvent["reviewStatus"]> {
  if (complete) return "ready";
  if (row.historical) return "none";
  if (row.financial) {
    if (row.blocked || ["failed", "cancelled"].includes(row.research ?? "")) return "failed";
    return row.research ? "running" : "pending";
  }
  const route = summary?.decision?.route;
  if (route !== "event" && route !== "review") return "none";
  if (row.review_attempts >= 4 || row.blocked) return "failed";
  if (row.claim && row.retry_at > Date.now()) return "running";
  return route === "review" ? "verify" : "pending";
}

export async function readActivity(db: D1Database, ticker: string, accessions?: string[], visible: string[] = []) {
  const { results } = await db
    .prepare(
      `SELECT a.filing,a.summary,a.attempts,a.financial,a.notify,a.historical,a.review,a.review_attempts,a.claim,a.retry_at,
    (SELECT r.status FROM research_runs r WHERE r.subject_key='earnings:'||a.ticker||':'||a.accession ORDER BY r.created_at DESC LIMIT 1) research,
    p.title,p.summary description,p.published_at published,
    json_extract(m.payload,'$.status')='blocked' blocked
    FROM sec_activity a LEFT JOIN sec_cache m ON m.cache_key='filing-material:state:v1:'||a.ticker||':'||a.accession
    LEFT JOIN research_current_publications c ON c.subject_key='earnings:'||a.ticker||':'||a.accession AND c.ticker=a.ticker
    LEFT JOIN research_publications p ON p.publication_id=c.publication_id AND p.accession_number=a.accession AND p.skill_id='earnings'
    WHERE a.ticker=? AND ${
      accessions
        ? "a.accession IN (SELECT value FROM json_each(?))"
        : "(a.accession IN (SELECT value FROM json_each(?)) OR a.accession IN (SELECT accession FROM sec_activity WHERE ticker=? ORDER BY filed_at DESC,accepted_at DESC,accession DESC LIMIT 200))"
    }
    ORDER BY a.filed_at DESC,a.accepted_at DESC,a.accession DESC`,
    )
    .bind(ticker, ...(accessions ? [JSON.stringify(accessions)] : [JSON.stringify(visible), ticker]))
    .all<Row>();
  if (!results.length || !(await shownLayers(db, ticker)).filings) return [];
  return results.map((row) => {
    const filing = JSON.parse(row.filing) as MaterialFiling;
    const initial: EventSummary | null = row.summary ? JSON.parse(row.summary) : null;
    const reviewed: EventSummary | null = row.review ? JSON.parse(row.review) : null;
    const published = row.title && row.published && usefulTitle(row.title, filing.form);
    let summary = initial && usefulTitle(initial.headline, filing.form) ? initial : null;
    if (published) {
      summary = {
        headline: published,
        analystView: row.description || published,
        generatedAt: row.published!,
        bullets: [],
        eventCategory: null,
        decision: {
          importance: "key",
          route: "earnings",
          reason: "已发布财报研究。",
          source: "publication",
          version: 1,
        },
      };
    } else if (summary && reviewed) {
      summary = {
        ...summary,
        analystView: summary.analystView + "\n\n" + reviewed.analystView,
        bullets: reviewed.bullets,
        evidence: [...(summary.evidence ?? []), ...(reviewed.evidence ?? [])],
      };
    }
    const reviewStatus = reviewState(row, summary, Boolean(published || reviewed));
    return {
      filing,
      summary,
      reviewStatus,
      status: summary
        ? ("ready" as const)
        : row.attempts >= 4 || row.blocked
          ? ("unavailable" as const)
          : ("pending" as const),
      financial: !!row.financial || !!published,
      notify:
        !!row.notify && !row.historical && !row.financial && !row.published && summary?.decision?.importance === "key",
    };
  });
}

function present(e: CompanyEvent): CompanyEvent {
  const summary = e.summary && usefulTitle(e.summary.headline, e.form) ? e.summary : cachedBrief(e);
  const d = summary?.decision;
  return {
    ...e,
    summary,
    title: summary?.headline ?? usefulTitle(e.title, e.form),
    analysisStatus: summary ? "ready" : (e.analysisStatus ?? "pending"),
    subtype: d?.subtype,
    group: d?.group,
    importance: d?.importance ?? e.importance,
  };
}

export async function mergeActivity(
  db: D1Database,
  ticker: string,
  base: EventsPublication | null,
): Promise<EventsPublication | null> {
  const rows = await readActivity(
    db,
    ticker,
    undefined,
    base?.events.map((e) => e.id),
  );
  if (!rows.length) return base ? { ...base, events: base.events.map(present) } : null;
  const entries = new Map((base?.events ?? []).map((e) => [e.id, e]));
  for (const { filing: f, summary, status, financial, reviewStatus } of rows) {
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
      summary: summary ?? old?.summary ?? null,
      reviewStatus,
      analysisStatus: status,
      financial,
      title: summary?.headline ?? event.title ?? (items.includes("1.05") ? "重大网络安全事件" : null),
      importance: items.includes("1.05") ? "key" : event.importance,
    });
  }
  return {
    schemaVersion: "events.v1",
    ticker,
    checkedAt: base?.checkedAt ?? rows[0]!.filing.acceptedAt ?? rows[0]!.filing.filedAt,
    pendingInsider: base?.pendingInsider ?? 0,
    events: [...entries.values()].map(present).sort(newestDisclosure),
  };
}
