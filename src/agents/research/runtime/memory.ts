import type { ResearchPlan, ResearchSkillId, ResearchSourceRead } from "../contract.ts";
import type { BusinessLine } from "../skills/business/classifier.ts";
import type { ValuationDrivers } from "../skills/business/valuation.ts";

export const MEMORY_CACHE_PREFIX = "research:memory:v1:";
const MAX_VERIFIED_SOURCES = 20;
const MAX_OPEN_QUESTIONS = 12;
const MAX_WATCH_SIGNALS = 12;
const MAX_RECENT_RUNS = 5;
const HISTORY_MULTIPLIER = 3;

export type MemorySourceEntry = {
  title: string;
  sourceType: ResearchSourceRead["sourceType"];
  url?: string;
  dataAsOf: string;
  knownAt?: string;
};

export type MemoryQuestionEntry = {
  question: string;
  skillId: ResearchSkillId;
  dataAsOf: string;
  knownAt?: string;
};

export type MemoryWatchEntry = {
  variable: string;
  hypothesis: string;
  indicator: string;
  reviewAt: string;
  dataAsOf: string;
  knownAt?: string;
};

export type MemoryRunEntry = {
  runId: string;
  publicationId: string;
  skillId: ResearchSkillId;
  title: string;
  dataAsOf: string;
  publishedAt: string;
};

export type CompanyResearchMemory = {
  version: 1;
  ticker: string;
  updatedAt: string;
  businessLines: BusinessLine[];
  businessLinesAsOf?: string;
  businessLinesKnownAt?: string;
  verifiedSources: MemorySourceEntry[];
  openQuestions: MemoryQuestionEntry[];
  watchSignals: MemoryWatchEntry[];
  recentRuns: MemoryRunEntry[];
};

const ELIGIBLE_SKILLS = new Set<ResearchSkillId>(["business", "earnings", "expectations"]);

function memoryKey(ticker: string): string {
  return `${MEMORY_CACHE_PREFIX}${ticker.trim().toUpperCase()}`;
}

function asOfDay(value: string): string {
  return value.slice(0, 10);
}

function timestamp(value: string, endOfDay = false): number {
  if (!value) return NaN;
  return Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(value)
    ? value + (endOfDay ? "T23:59:59.999Z" : "T00:00:00.000Z")
    : value);
}

function isOnOrBefore(entryDate: string, cutoff: string): boolean {
  return timestamp(entryDate) <= timestamp(cutoff, true);
}

function visible(entry: { dataAsOf: string; knownAt?: string }, cutoff: string): boolean {
  return isOnOrBefore(entry.dataAsOf, cutoff)
    && isOnOrBefore(entry.knownAt ?? "", cutoff);
}

function emptyMemory(ticker: string, now: string): CompanyResearchMemory {
  return {
    version: 1,
    ticker: ticker.trim().toUpperCase(),
    updatedAt: now,
    businessLines: [],
    verifiedSources: [],
    openQuestions: [],
    watchSignals: [],
    recentRuns: [],
  };
}

async function readRawMemory(db: D1Database, ticker: string): Promise<CompanyResearchMemory | null> {
  try {
    const row = await db
      .prepare("SELECT payload FROM sec_cache WHERE cache_key = ? LIMIT 1")
      .bind(memoryKey(ticker))
      .first<{ payload: string }>();
    if (!row?.payload) return null;
    const parsed = JSON.parse(row.payload) as Partial<CompanyResearchMemory>;
    if (parsed.version !== 1 || typeof parsed.ticker !== "string") return null;
    const updatedAt = typeof parsed.updatedAt === "string" ? parsed.updatedAt : "";
    // Legacy entries have no individual publication provenance. We can only
    // prove they were available when the entire mutable snapshot was written.
    const withKnownAt = <T extends { knownAt?: string }>(entries: T[] | undefined): T[] =>
      Array.isArray(entries) ? entries.map(entry => ({ ...entry, knownAt: entry.knownAt ?? updatedAt })) : [];
    return {
      version: 1,
      ticker: parsed.ticker,
      updatedAt,
      businessLines: Array.isArray(parsed.businessLines) ? parsed.businessLines : [],
      ...(typeof parsed.businessLinesAsOf === "string" ? { businessLinesAsOf: parsed.businessLinesAsOf } : {}),
      businessLinesKnownAt: parsed.businessLinesKnownAt ?? updatedAt,
      verifiedSources: withKnownAt(parsed.verifiedSources),
      openQuestions: withKnownAt(parsed.openQuestions),
      watchSignals: withKnownAt(parsed.watchSignals),
      recentRuns: Array.isArray(parsed.recentRuns) ? parsed.recentRuns : [],
    };
  } catch {
    return null;
  }
}

type MemoryEntryPayload = {
  title: string;
  businessLines?: BusinessLine[];
  sources: MemorySourceEntry[];
  questions: MemoryQuestionEntry[];
  watchSignals: MemoryWatchEntry[];
};

type MemoryEntryRow = {
  run_id: string;
  publication_id: string;
  skill_id: ResearchSkillId;
  data_as_of: string;
  known_at: string;
  payload_json: string;
};

async function readAppendOnlyEntries(
  db: D1Database,
  ticker: string,
): Promise<Array<MemoryEntryRow & { payload: MemoryEntryPayload }>> {
  try {
    const stmt = db.prepare(
      `SELECT run_id, publication_id, skill_id, data_as_of, known_at, payload_json
       FROM research_memory_entries
       WHERE ticker = ?
       ORDER BY data_as_of ASC, known_at ASC`,
    );
    const bound = stmt.bind(ticker.trim().toUpperCase()) as {
      all?: <T>() => Promise<{ results?: T[] }>;
    };
    if (typeof bound.all !== "function") return [];
    const res = await bound.all<MemoryEntryRow>();
    const out: Array<MemoryEntryRow & { payload: MemoryEntryPayload }> = [];
    for (const row of res.results ?? []) {
      try {
        const parsed = JSON.parse(row.payload_json) as Partial<MemoryEntryPayload>;
        out.push({
          ...row,
          payload: {
            title: typeof parsed.title === "string" ? parsed.title : "",
            ...(Array.isArray(parsed.businessLines) ? { businessLines: parsed.businessLines } : {}),
            sources: Array.isArray(parsed.sources) ? parsed.sources : [],
            questions: Array.isArray(parsed.questions) ? parsed.questions : [],
            watchSignals: Array.isArray(parsed.watchSignals) ? parsed.watchSignals : [],
          },
        });
      } catch {
        // Ignore malformed entry rows rather than failing memory reads.
      }
    }
    return out;
  } catch (error) {
    if (!/no such table/i.test(String(error))) {
      console.warn(
        JSON.stringify({
          event: "research-memory-read-failed",
          ticker: ticker.trim().toUpperCase(),
          error: String(error).slice(0, 200),
        }),
      );
    }
    return [];
  }
}

export async function readCompanyResearchMemory(
  db: D1Database | undefined,
  ticker: string,
  asOf: string,
): Promise<CompanyResearchMemory | null> {
  if (!db) return null;
  const normalizedTicker = ticker.trim().toUpperCase();
  const [entries, raw] = await Promise.all([
    readAppendOnlyEntries(db, normalizedTicker),
    readRawMemory(db, normalizedTicker),
  ]);
  if (!entries.length && !raw) return null;

  const entryRuns: MemoryRunEntry[] = entries.map((entry) => ({
    runId: entry.run_id,
    publicationId: entry.publication_id,
    skillId: entry.skill_id,
    title: entry.payload.title,
    dataAsOf: entry.data_as_of,
    publishedAt: entry.known_at,
  }));
  const entrySources: MemorySourceEntry[] = entries.flatMap((entry) =>
    entry.payload.sources.map((src) => ({ ...src, dataAsOf: src.dataAsOf || entry.data_as_of, knownAt: src.knownAt || entry.known_at })),
  );
  const entryQuestions: MemoryQuestionEntry[] = entries.flatMap((entry) =>
    entry.payload.questions.map((item) => ({ ...item, dataAsOf: item.dataAsOf || entry.data_as_of, knownAt: item.knownAt || entry.known_at })),
  );
  const entryWatchSignals: MemoryWatchEntry[] = entries.flatMap((entry) =>
    entry.payload.watchSignals.map((sig) => ({ ...sig, dataAsOf: sig.dataAsOf || entry.data_as_of, knownAt: sig.knownAt || entry.known_at })),
  );

  const allRuns = [...(raw?.recentRuns ?? []), ...entryRuns];
  const allSources = [...(raw?.verifiedSources ?? []), ...entrySources];
  const allQuestions = [...(raw?.openQuestions ?? []), ...entryQuestions];
  const allWatchSignals = [...(raw?.watchSignals ?? []), ...entryWatchSignals];

  const recentRuns = dedupeLatestVisible(
    allRuns.filter((run) => visible({ ...run, knownAt: run.publishedAt }, asOf)),
    (run) => run.runId,
    MAX_RECENT_RUNS,
  );
  const verifiedSources = dedupeLatestVisible(
    allSources.filter((src) => visible(src, asOf)),
    (src) => src.url || src.title,
    MAX_VERIFIED_SOURCES,
  );
  const openQuestions = dedupeLatestVisible(
    allQuestions.filter((item) => visible(item, asOf)),
    (item) => item.question,
    MAX_OPEN_QUESTIONS,
  );
  const watchSignals = dedupeLatestVisible(
    allWatchSignals.filter((sig) => visible(sig, asOf)),
    (sig) => `${sig.variable}:${sig.hypothesis}`,
    MAX_WATCH_SIGNALS,
  );

  // Prefer the latest point-in-time visible businessLines from append-only entries so historical cutoffs
  // never lose earlier classifications after newer business runs land; fall back to legacy sec_cache.
  const visibleBusinessEntries = entries
    .filter(
      (entry) =>
        entry.skill_id === "business"
        && Boolean(entry.payload.businessLines?.length)
        && visible({ dataAsOf: entry.data_as_of, knownAt: entry.known_at }, asOf),
    )
    .sort((a, b) => timestamp(a.data_as_of) - timestamp(b.data_as_of) || timestamp(a.known_at) - timestamp(b.known_at));
  const latestBusinessEntry = visibleBusinessEntries.at(-1);

  let businessLines: BusinessLine[] = [];
  let businessLinesAsOf: string | undefined;
  let businessLinesKnownAt: string | undefined;
  if (latestBusinessEntry?.payload.businessLines?.length) {
    businessLines = latestBusinessEntry.payload.businessLines;
    businessLinesAsOf = latestBusinessEntry.data_as_of;
    businessLinesKnownAt = latestBusinessEntry.known_at;
  } else if (raw) {
    const hasVisibleBusinessRun = raw.recentRuns.some(
      (run) => run.skillId === "business" && visible({ ...run, knownAt: run.publishedAt }, asOf),
    );
    if (
      isOnOrBefore(raw.businessLinesKnownAt ?? "", asOf)
      && (raw.businessLinesAsOf ? isOnOrBefore(raw.businessLinesAsOf, asOf) : hasVisibleBusinessRun)
    ) {
      businessLines = raw.businessLines;
      businessLinesAsOf = raw.businessLinesAsOf;
      businessLinesKnownAt = raw.businessLinesKnownAt;
    }
  }

  if (!recentRuns.length && !verifiedSources.length && !openQuestions.length && !watchSignals.length && !businessLines.length) {
    return null;
  }

  return {
    version: 1,
    ticker: raw?.ticker ?? normalizedTicker,
    updatedAt: [
      ...recentRuns.map(run => run.publishedAt),
      ...[...verifiedSources, ...openQuestions, ...watchSignals].map(entry => entry.knownAt ?? ""),
      ...(businessLines.length ? [businessLinesKnownAt ?? ""] : []),
    ].filter(Boolean).sort((a, b) => timestamp(a) - timestamp(b)).at(-1) ?? "",
    businessLines,
    ...(businessLines.length && businessLinesAsOf ? { businessLinesAsOf } : {}),
    ...(businessLines.length && businessLinesKnownAt ? { businessLinesKnownAt } : {}),
    verifiedSources,
    openQuestions,
    watchSignals,
    recentRuns,
  };
}

function dedupeExactContent<T extends { dataAsOf: string; knownAt?: string; publishedAt?: string }>(
  items: T[],
  contentKeyOf: (item: T) => string,
  limit: number,
): T[] {
  // Never combine an old data date and a newer publication into a fabricated
  // earlier observation. Keep both if neither observation dominates the other.
  const byContent = new Map<string, T[]>();
  const knownAt = (item: T) => item.knownAt ?? item.publishedAt ?? "";
  const dominates = (a: T, b: T) =>
    isOnOrBefore(a.dataAsOf, b.dataAsOf) && isOnOrBefore(knownAt(a), knownAt(b));
  for (const item of items) {
    const key = contentKeyOf(item);
    if (!key) continue;
    const previous = byContent.get(key) ?? [];
    if (previous.some(entry => dominates(entry, item))) continue;
    byContent.set(key, [...previous.filter(entry => !dominates(item, entry)), item]);
  }
  return [...byContent.values()].flat()
    .sort((a, b) => timestamp(a.dataAsOf) - timestamp(b.dataAsOf)
      || timestamp(knownAt(a)) - timestamp(knownAt(b)))
    .slice(-limit);
}

function dedupeLatestVisible<T extends { dataAsOf: string }>(
  items: T[],
  logicalKeyOf: (item: T) => string,
  limit: number,
): T[] {
  const byKey = new Map<string, T>();
  for (const item of items) {
    const key = logicalKeyOf(item);
    if (!key) continue;
    const prev = byKey.get(key);
    if (!prev || asOfDay(item.dataAsOf) >= asOfDay(prev.dataAsOf)) {
      byKey.set(key, item);
    }
  }
  return [...byKey.values()].slice(-limit);
}

export async function recordCompanyResearchMemory(
  db: D1Database | undefined,
  input: {
    ticker: string;
    skillId: ResearchSkillId;
    runId: string;
    publicationId: string;
    title: string;
    dataAsOf: string;
    publishedAt?: string;
    plan?: ResearchPlan | null;
    sourcesRead?: ResearchSourceRead[];
    valuationDrivers?: ValuationDrivers | null;
  },
): Promise<void> {
  if (!db || !ELIGIBLE_SKILLS.has(input.skillId)) return;
  try {
    const ticker = input.ticker.trim().toUpperCase();
    const now = new Date().toISOString();
    const knownAt = input.publishedAt ?? now;

    const newSources: MemorySourceEntry[] = (input.sourcesRead ?? [])
      .filter((src) => Boolean(src.title?.trim()))
      .map((src) => ({
        title: src.title.slice(0, 160),
        sourceType: src.sourceType,
        ...(src.url ? { url: src.url } : {}),
        dataAsOf: input.dataAsOf,
        knownAt,
      }));

    const newQuestions: MemoryQuestionEntry[] = (input.plan?.items ?? [])
      .flatMap((item) => item.openQuestions ?? [])
      .map((q) => q.trim())
      .filter(Boolean)
      .map((question) => ({
        question: question.slice(0, 220),
        skillId: input.skillId,
        dataAsOf: input.dataAsOf,
        knownAt,
      }));

    const newWatchSignals: MemoryWatchEntry[] = (input.valuationDrivers?.drivers ?? []).map((driver) => ({
      variable: driver.variable.slice(0, 40),
      hypothesis: driver.hypothesis.slice(0, 180),
      indicator: driver.indicator.slice(0, 120),
      reviewAt: driver.reviewAt.slice(0, 80),
      dataAsOf: input.dataAsOf,
      knownAt,
    }));

    const entryPayload: MemoryEntryPayload = {
      title: input.title.slice(0, 140),
      ...(input.skillId === "business" && input.plan?.businessLines?.length
        ? { businessLines: input.plan.businessLines }
        : {}),
      sources: newSources.slice(0, MAX_VERIFIED_SOURCES * 2),
      questions: newQuestions.slice(0, MAX_OPEN_QUESTIONS * 2),
      watchSignals: newWatchSignals.slice(0, MAX_WATCH_SIGNALS * 2),
    };

    try {
      await db
        .prepare(
          `INSERT OR IGNORE INTO research_memory_entries
           (ticker, run_id, publication_id, skill_id, data_as_of, known_at, payload_json)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          ticker,
          input.runId,
          input.publicationId,
          input.skillId,
          input.dataAsOf,
          knownAt,
          JSON.stringify(entryPayload),
        )
        .run();
      return;
    } catch (error) {
      if (!/no such table/i.test(String(error))) {
        throw error;
      }
    }

    // Fallback for legacy / minimal test databases without migration 0110.
    const current = (await readRawMemory(db, ticker)) ?? emptyMemory(ticker, now);
    const updateBusinessLines =
      input.skillId === "business"
      && Boolean(input.plan?.businessLines?.length)
      && (!current.businessLinesAsOf || asOfDay(input.dataAsOf) >= asOfDay(current.businessLinesAsOf));

    const next: CompanyResearchMemory = {
      version: 1,
      ticker,
      updatedAt: now,
      businessLines: updateBusinessLines ? input.plan!.businessLines! : current.businessLines,
      ...(updateBusinessLines
        ? { businessLinesAsOf: input.dataAsOf, businessLinesKnownAt: knownAt }
        : {
            ...(current.businessLinesAsOf ? { businessLinesAsOf: current.businessLinesAsOf } : {}),
            ...(current.businessLinesKnownAt ? { businessLinesKnownAt: current.businessLinesKnownAt } : {}),
          }),
      verifiedSources: dedupeExactContent(
        [...current.verifiedSources, ...newSources],
        (src) => `${src.sourceType}\0${src.url ?? ""}\0${src.title}`,
        MAX_VERIFIED_SOURCES * HISTORY_MULTIPLIER,
      ),
      openQuestions: dedupeExactContent(
        [...current.openQuestions, ...newQuestions],
        (item) => `${item.skillId}\0${item.question}`,
        MAX_OPEN_QUESTIONS * HISTORY_MULTIPLIER,
      ),
      watchSignals: dedupeExactContent(
        [...current.watchSignals, ...newWatchSignals],
        (sig) => `${sig.variable}\0${sig.hypothesis}\0${sig.indicator}\0${sig.reviewAt}`,
        MAX_WATCH_SIGNALS * HISTORY_MULTIPLIER,
      ),
      recentRuns: dedupeExactContent(
        [
          ...current.recentRuns,
          {
            runId: input.runId,
            publicationId: input.publicationId,
            skillId: input.skillId,
            title: input.title.slice(0, 140),
            dataAsOf: input.dataAsOf,
            publishedAt: knownAt,
          },
        ],
        (run) => `${run.runId}\0${run.publicationId}\0${run.skillId}\0${run.title}`,
        MAX_RECENT_RUNS * HISTORY_MULTIPLIER,
      ),
    };

    await db
      .prepare(
        `INSERT INTO sec_cache (cache_key, payload, fetched_at) VALUES (?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at`,
      )
      .bind(memoryKey(ticker), JSON.stringify(next), now)
      .run();
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: "research-memory-write-failed",
        ticker: input.ticker.trim().toUpperCase(),
        runId: input.runId,
        error: String(error).slice(0, 200),
      }),
    );
  }
}
