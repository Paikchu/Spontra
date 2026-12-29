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
};

export type MemoryQuestionEntry = {
  question: string;
  skillId: ResearchSkillId;
  dataAsOf: string;
};

export type MemoryWatchEntry = {
  variable: string;
  hypothesis: string;
  indicator: string;
  reviewAt: string;
  dataAsOf: string;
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

function isOnOrBefore(entryDate: string, cutoff: string): boolean {
  if (!entryDate || !cutoff) return false;
  return asOfDay(entryDate) <= asOfDay(cutoff);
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
    return {
      version: 1,
      ticker: parsed.ticker,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
      businessLines: Array.isArray(parsed.businessLines) ? parsed.businessLines : [],
      ...(typeof parsed.businessLinesAsOf === "string" ? { businessLinesAsOf: parsed.businessLinesAsOf } : {}),
      verifiedSources: Array.isArray(parsed.verifiedSources) ? parsed.verifiedSources : [],
      openQuestions: Array.isArray(parsed.openQuestions) ? parsed.openQuestions : [],
      watchSignals: Array.isArray(parsed.watchSignals) ? parsed.watchSignals : [],
      recentRuns: Array.isArray(parsed.recentRuns) ? parsed.recentRuns : [],
    };
  } catch {
    return null;
  }
}

export async function readCompanyResearchMemory(
  db: D1Database | undefined,
  ticker: string,
  asOf: string,
): Promise<CompanyResearchMemory | null> {
  if (!db) return null;
  const raw = await readRawMemory(db, ticker);
  if (!raw) return null;

  const recentRuns = dedupeLatestVisible(
    raw.recentRuns.filter((run) => isOnOrBefore(run.dataAsOf, asOf)),
    (run) => run.runId,
    MAX_RECENT_RUNS,
  );
  const verifiedSources = dedupeLatestVisible(
    raw.verifiedSources.filter((src) => isOnOrBefore(src.dataAsOf, asOf)),
    (src) => src.url || src.title,
    MAX_VERIFIED_SOURCES,
  );
  const openQuestions = dedupeLatestVisible(
    raw.openQuestions.filter((item) => isOnOrBefore(item.dataAsOf, asOf)),
    (item) => item.question,
    MAX_OPEN_QUESTIONS,
  );
  const watchSignals = dedupeLatestVisible(
    raw.watchSignals.filter((sig) => isOnOrBefore(sig.dataAsOf, asOf)),
    (sig) => `${sig.variable}:${sig.hypothesis}`,
    MAX_WATCH_SIGNALS,
  );
  // Suppress businessLines whenever their snapshot date is newer than asOf (with legacy fallback).
  const hasVisibleBusinessRun = raw.recentRuns.some(
    (run) => run.skillId === "business" && isOnOrBefore(run.dataAsOf, asOf),
  );
  const businessLines = raw.businessLinesAsOf
    ? (isOnOrBefore(raw.businessLinesAsOf, asOf) ? raw.businessLines : [])
    : (hasVisibleBusinessRun ? raw.businessLines : []);

  if (!recentRuns.length && !verifiedSources.length && !openQuestions.length && !watchSignals.length && !businessLines.length) {
    return null;
  }

  return {
    version: 1,
    ticker: raw.ticker,
    updatedAt: raw.updatedAt,
    businessLines,
    ...(businessLines.length && raw.businessLinesAsOf ? { businessLinesAsOf: raw.businessLinesAsOf } : {}),
    verifiedSources,
    openQuestions,
    watchSignals,
    recentRuns,
  };
}

function dedupeExactContent<T extends { dataAsOf: string }>(
  items: T[],
  contentKeyOf: (item: T) => string,
  limit: number,
): T[] {
  const byContent = new Map<string, T>();
  for (const item of items) {
    const key = contentKeyOf(item);
    if (!key) continue;
    const prev = byContent.get(key);
    if (!prev) {
      byContent.set(key, item);
      continue;
    }
    const earliest = !prev.dataAsOf || (item.dataAsOf && asOfDay(item.dataAsOf) < asOfDay(prev.dataAsOf))
      ? item.dataAsOf
      : prev.dataAsOf;
    // Content is identical, so keeping the earliest observation date stays point-in-time accurate.
    byContent.set(key, { ...prev, dataAsOf: earliest });
  }
  return [...byContent.values()]
    .sort((a, b) => asOfDay(a.dataAsOf).localeCompare(asOfDay(b.dataAsOf)))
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
    const current = (await readRawMemory(db, ticker)) ?? emptyMemory(ticker, now);

    const newSources: MemorySourceEntry[] = (input.sourcesRead ?? [])
      .filter((src) => Boolean(src.title?.trim()))
      .map((src) => ({
        title: src.title.slice(0, 160),
        sourceType: src.sourceType,
        ...(src.url ? { url: src.url } : {}),
        dataAsOf: input.dataAsOf,
      }));

    const newQuestions: MemoryQuestionEntry[] = (input.plan?.items ?? [])
      .flatMap((item) => item.openQuestions ?? [])
      .map((q) => q.trim())
      .filter(Boolean)
      .map((question) => ({
        question: question.slice(0, 220),
        skillId: input.skillId,
        dataAsOf: input.dataAsOf,
      }));

    const newWatchSignals: MemoryWatchEntry[] = (input.valuationDrivers?.drivers ?? []).map((driver) => ({
      variable: driver.variable.slice(0, 40),
      hypothesis: driver.hypothesis.slice(0, 180),
      indicator: driver.indicator.slice(0, 120),
      reviewAt: driver.reviewAt.slice(0, 80),
      dataAsOf: input.dataAsOf,
    }));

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
        ? { businessLinesAsOf: input.dataAsOf }
        : current.businessLinesAsOf
          ? { businessLinesAsOf: current.businessLinesAsOf }
          : {}),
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
            publishedAt: input.publishedAt ?? now,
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
  } catch {
    /* Cross-run memory persistence is strictly best-effort. */
  }
}
