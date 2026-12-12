import type { FilingReportBundleMeta, FilingReportSourceRef, ReportTopicKind } from "./filings-contract.ts";
import type { MaterialRef, MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";
import { listFilingMaterials, readMaterialSnapshot } from "../../../foundation/filing-material/index.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { SecFiling } from "./sec/sec.ts";
import { earningsReleasePeriod, resolveEarningsReleasePeriod } from "./earnings-handoff.ts";
import { ensureEarningsTranscriptQueued, readyTranscripts } from "./transcripts/library.ts";

const PERIODIC_FORM = /^(?:10-Q|10-K|20-F|40-F)(?:\/A)?$/i;
const AMENDMENT_FORM = /\/A$/i;
const EARNINGS_FORM = /^(?:8-K|6-K)(?:\/A)?$/i;

export type TopicSourceInput = {
  sourceId: string;
  form: string;
  filingDate: string;
  disclosureKind: FilingReportSourceRef["disclosureKind"];
  title?: string | null;
  url?: string | null;
  edgarUrl?: string | null;
  text?: string;
  material?: MaterialRef;
};

export type QuarterBundleSpec = {
  meta: FilingReportBundleMeta;
  priorArtifactSubject: string | null;
  priorVersion: number | null;
  incomingSourceIds: string[];
  companionMaterials: MaterialRef[];
  externalSources?: TopicSourceInput[];
};

export type TopicBundleSpec = QuarterBundleSpec;

export const REPORT_TOPIC_PREFIX = "report-topic:v1:";
export const LEGACY_QUARTER_BUNDLE_PREFIX = "filing-quarter-report:v1:";
export const QUARTER_ALIAS_PREFIX = "filing-quarter-alias:v1:";

const topicKey = (ticker: string, topicId: string) => `${REPORT_TOPIC_PREFIX}${ticker}:${topicId}`;
const legacyQuarterBundleKey = (ticker: string, periodEnd: string) => `${LEGACY_QUARTER_BUNDLE_PREFIX}${ticker}:${periodEnd}`;
const quarterAliasKey = (ticker: string, accession: string) => `${QUARTER_ALIAS_PREFIX}${ticker}:${accession}`;

function sourceKey(src: Pick<FilingReportSourceRef, "sourceId" | "accessionNumber" | "form" | "filingDate" | "title" | "url">): string {
  if (src.sourceId) return src.sourceId;
  if (src.accessionNumber) return `acc:${src.accessionNumber}`;
  return `ext:${src.form}:${src.filingDate}:${src.title ?? src.url ?? ""}`;
}

export function sortTopicSources(sources: readonly FilingReportSourceRef[]): FilingReportSourceRef[] {
  return [...sources].sort((a, b) => {
    const rank = (s: FilingReportSourceRef) => (
      PERIODIC_FORM.test(s.form)
        ? 0
        : s.disclosureKind === "earnings-release"
          ? 1
          : 2
    );
    const diff = rank(a) - rank(b);
    if (diff !== 0) return diff;
    return b.filingDate.localeCompare(a.filingDate)
      || (b.accessionNumber ?? b.sourceId ?? "").localeCompare(a.accessionNumber ?? a.sourceId ?? "");
  });
}

export function mergeTopicSources(
  existingSources: readonly FilingReportSourceRef[],
  incomingSources: readonly FilingReportSourceRef[],
): FilingReportSourceRef[] {
  const byKey = new Map<string, FilingReportSourceRef>();
  const add = (raw: FilingReportSourceRef) => {
    const src: FilingReportSourceRef = {
      ...raw,
      sourceId: raw.sourceId ?? raw.accessionNumber ?? sourceKey(raw),
    };
    const key = src.accessionNumber ? `acc:${src.accessionNumber}` : sourceKey(src);
    const prev = byKey.get(key) ?? (src.sourceId ? [...byKey.values()].find(v => v.sourceId === src.sourceId) : undefined);
    if (!prev) {
      byKey.set(key, src);
      return;
    }
    byKey.set(key, {
      ...prev,
      ...src,
      sourceId: src.sourceId ?? prev.sourceId,
      edgarUrl: src.edgarUrl ?? prev.edgarUrl,
      url: src.url ?? prev.url,
      title: src.title ?? prev.title,
      incorporatedInVersion: prev.incorporatedInVersion ?? src.incorporatedInVersion ?? null,
      checkedAt: prev.checkedAt ?? src.checkedAt ?? null,
    });
  };
  for (const s of existingSources) add(s);
  for (const s of incomingSources) add(s);
  return sortTopicSources([...byKey.values()]);
}

export function normalizeStoredTopicMeta(
  raw: Partial<FilingReportBundleMeta> & { periodEnd?: string; canonicalAccession?: string; sources?: FilingReportSourceRef[] } | null | undefined,
): FilingReportBundleMeta | null {
  if (!raw || typeof raw !== "object") return null;
  const periodEnd = typeof raw.periodEnd === "string" ? raw.periodEnd.slice(0, 10) : "";
  const canonicalAccession = typeof raw.canonicalAccession === "string" ? raw.canonicalAccession : "";
  const topicId = typeof raw.topicId === "string" && raw.topicId.trim()
    ? raw.topicId.trim()
    : periodEnd
      ? `earnings:${periodEnd}`
      : canonicalAccession;
  if (!topicId) return null;
  const topicKind: ReportTopicKind = raw.topicKind === "event" ? "event" : "earnings";
  const version = typeof raw.version === "number" && Number.isInteger(raw.version) && raw.version > 0 ? raw.version : 1;
  const artifactSubject = typeof raw.artifactSubject === "string" && raw.artifactSubject.trim()
    ? raw.artifactSubject.trim()
    : canonicalAccession || topicId;
  const status: "active" | "closed" = raw.status === "closed" ? "closed" : "active";
  const sources = sortTopicSources(
    Array.isArray(raw.sources)
      ? raw.sources.map(src => ({
          ...src,
          sourceId: src.sourceId ?? src.accessionNumber ?? sourceKey(src),
        }))
      : [],
  );
  return {
    topicId,
    topicKind,
    ...(raw.title !== undefined ? { title: raw.title } : {}),
    status,
    version,
    artifactSubject,
    periodEnd,
    fiscalPeriod: raw.fiscalPeriod ?? null,
    canonicalAccession: canonicalAccession || artifactSubject,
    sources,
    ...(raw.updatedAt ? { updatedAt: raw.updatedAt } : {}),
    ...(raw.headline !== undefined ? { headline: raw.headline } : {}),
    ...(raw.overallSignal !== undefined ? { overallSignal: raw.overallSignal } : {}),
    ...(Array.isArray(raw.highlights) ? { highlights: raw.highlights } : {}),
    ...(raw.reportText !== undefined ? { reportText: raw.reportText } : {}),
  };
}

export function sameQuarterEnd(a: string, b: string): boolean {
  if (a === b) return true;
  const da = Date.parse(`${a.slice(0, 10)}T00:00:00Z`);
  const db = Date.parse(`${b.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(da) || !Number.isFinite(db)) return false;
  return Math.abs(da - db) <= 10 * 86_400_000;
}

function classifyDisclosure(
  form: string,
  isEarningsFallback: boolean,
): FilingReportSourceRef["disclosureKind"] {
  if (AMENDMENT_FORM.test(form)) return "amendment";
  if (PERIODIC_FORM.test(form)) return "periodic-report";
  if (isEarningsFallback) return "earnings-release";
  return "non-earnings-event";
}

async function readExistingTopicRecord(
  db: D1Database,
  ticker: string,
  topicId: string,
  periodEnd?: string | null,
): Promise<FilingReportBundleMeta | null> {
  const row = await db.prepare("SELECT payload FROM sec_cache WHERE cache_key = ?")
    .bind(topicKey(ticker, topicId)).first<{ payload: string }>().catch(() => null);
  if (row) {
    try { return normalizeStoredTopicMeta(JSON.parse(row.payload)); } catch { /* ignore */ }
  }
  if (periodEnd) {
    const earningsPrefix = `${REPORT_TOPIC_PREFIX}${ticker}:earnings:`;
    const candidates = await db.prepare("SELECT payload FROM sec_cache WHERE cache_key >= ? AND cache_key < ?")
      .bind(earningsPrefix, `${earningsPrefix}\uffff`).all<{ payload: string }>().catch(() => ({ results: [] }));
    for (const candidate of candidates.results) {
      try {
        const meta = normalizeStoredTopicMeta(JSON.parse(candidate.payload));
        if (meta && sameQuarterEnd(meta.periodEnd, periodEnd)) return meta;
      } catch { /* ignore */ }
    }
    const legacy = await db.prepare("SELECT payload FROM sec_cache WHERE cache_key = ?")
      .bind(legacyQuarterBundleKey(ticker, periodEnd)).first<{ payload: string }>().catch(() => null);
    if (legacy) {
      try { return normalizeStoredTopicMeta(JSON.parse(legacy.payload)); } catch { /* ignore */ }
    }
  }
  return null;
}

async function findPublishedTopicArtifact(
  db: D1Database,
  ticker: string,
  subjects: readonly (string | null | undefined)[],
): Promise<{ subject: string; version: number } | null> {
  const unique = [...new Set(subjects.map(s => (typeof s === "string" ? s.trim() : "")).filter(Boolean))];
  if (!unique.length) return null;
  const row = await db.prepare(
    `SELECT subject, published_version AS publishedVersion
     FROM analysis_artifacts
     WHERE ticker = ? AND kind = 'filing-report' AND published_version IS NOT NULL
       AND subject IN (SELECT value FROM json_each(?))
     ORDER BY CASE WHEN subject = ? THEN 0 ELSE 1 END, published_at DESC
     LIMIT 1`,
  ).bind(ticker, JSON.stringify(unique), unique[0]!).first<{ subject: string; publishedVersion: number }>().catch(() => null);
  return row ? { subject: row.subject, version: row.publishedVersion } : null;
}

/**
 * Discovers same-quarter structured SEC earnings disclosures (8-K Item 2.02 and 10-Q/10-K/20-F/40-F + /A)
 * directly from L1 MaterialSnapshots. Returns null for other filings so `topic-router.ts` can classify them
 * into earnings follow-ups, active events, new event topics, or noise.
 */
export async function buildQuarterBundle(
  env: AnalysisEnv,
  ticker: string,
  filing: SecFiling,
  snapshot: MaterialSnapshot,
): Promise<QuarterBundleSpec | null> {
  const isPeriodic = PERIODIC_FORM.test(filing.form);
  let periodEnd: string | null = null;
  let primaryIsEarnings = false;

  if (isPeriodic) {
    periodEnd = (filing.reportDate || "").slice(0, 10) || null;
  } else if (EARNINGS_FORM.test(filing.form)) {
    const releasePeriod = await resolveEarningsReleasePeriod(env, filing, snapshot);
    if (!releasePeriod) return null;
    primaryIsEarnings = true;
    periodEnd = releasePeriod.slice(0, 10) || null;
    if (periodEnd) {
      await ensureEarningsTranscriptQueued(env, {
        ticker,
        periodEnd,
        accession: filing.accessionNumber,
        form: filing.form,
        filingUrl: filing.documentUrl,
        filedAt: filing.filingDate,
      });
    }
  } else {
    return null;
  }

  if (!periodEnd) return null;

  const readyMaterials = (await listFilingMaterials(env, ticker)).filter(m => m.status === "ready");
  const discoveredSources: FilingReportSourceRef[] = [];
  const companionMaterials: MaterialRef[] = [];

  const primaryKind = classifyDisclosure(filing.form, primaryIsEarnings);
  discoveredSources.push({
    sourceId: filing.accessionNumber,
    accessionNumber: filing.accessionNumber,
    form: filing.form,
    filingDate: filing.filingDate,
    disclosureKind: primaryKind,
    edgarUrl: filing.indexUrl,
  });

  for (const mat of readyMaterials) {
    if (mat.status !== "ready" || mat.filing.accession === filing.accessionNumber) continue;
    const matIsPeriodic = PERIODIC_FORM.test(mat.filing.form);
    const matIsCurrent = EARNINGS_FORM.test(mat.filing.form);
    if (!matIsPeriodic && !matIsCurrent) continue;

    // Fast pre-filter by filing date window around periodEnd to avoid reading unrelated historical snapshots.
    const matFiledMs = Date.parse(`${mat.filing.filedAt.slice(0, 10)}T00:00:00Z`);
    const periodMs = Date.parse(`${periodEnd}T00:00:00Z`);
    if (Number.isFinite(matFiledMs) && Number.isFinite(periodMs)) {
      const diffDays = (matFiledMs - periodMs) / 86_400_000;
      if (diffDays < -15 || diffDays > 140) continue;
    }

    let matPeriodEnd: string | null = null;
    let matIsEarnings = false;
    if (matIsPeriodic) {
      matPeriodEnd = (mat.filing.reportDate || "").slice(0, 10) || null;
    } else {
      const matSnap = await readMaterialSnapshot(env, mat.ref).catch(() => null);
      if (matSnap) {
        const fakeFiling: SecFiling = {
          ticker: mat.filing.ticker,
          cik: mat.filing.cik,
          cikNumber: Number(mat.filing.cik) || 0,
          companyName: mat.filing.companyName,
          form: mat.filing.form,
          filingDate: mat.filing.filedAt,
          acceptedAt: mat.filing.acceptedAt,
          reportDate: mat.filing.reportDate,
          accessionNumber: mat.filing.accession,
          primaryDocument: mat.filing.primaryDocument,
          description: mat.filing.form,
          items: mat.filing.items ?? "",
          documentUrl: mat.filing.documentUrl,
          indexUrl: mat.filing.indexUrl,
        };
        matPeriodEnd = earningsReleasePeriod(fakeFiling, matSnap);
        matIsEarnings = Boolean(matPeriodEnd);
      }
    }

    if (!matPeriodEnd || !sameQuarterEnd(matPeriodEnd, periodEnd)) continue;

    const matKind = classifyDisclosure(mat.filing.form, matIsEarnings);
    discoveredSources.push({
      sourceId: mat.filing.accession,
      accessionNumber: mat.filing.accession,
      form: mat.filing.form,
      filingDate: mat.filing.filedAt,
      disclosureKind: matKind,
      edgarUrl: mat.filing.indexUrl,
    });
    companionMaterials.push(mat.ref);
  }

  const db = env.DB!;
  const existing = await readExistingTopicRecord(db, ticker, `earnings:${periodEnd}`, periodEnd);
  const topicId = existing?.topicId ?? `earnings:${periodEnd}`;
  const canonicalPeriodEnd = existing?.periodEnd || periodEnd;
  const externalSources: TopicSourceInput[] = [];
  const sinceWindow = new Date(Date.parse(`${canonicalPeriodEnd}T00:00:00Z`) - 15 * 86_400_000).toISOString().slice(0, 10);
  const readyCalls = await readyTranscripts(db, ticker, sinceWindow).catch(() => []);
  for (const call of readyCalls) {
    if (!sameQuarterEnd(call.periodEnd, canonicalPeriodEnd)) continue;
    const sourceId = `transcript:${call.id}`;
    const callDate = (call.fetchedAt ?? call.filedAt).slice(0, 10);
    discoveredSources.push({
      sourceId,
      form: "TRANSCRIPT",
      filingDate: callDate,
      disclosureKind: "transcript",
      title: call.title,
      ...(call.sourceUrl ? { url: call.sourceUrl } : {}),
    });
    externalSources.push({
      sourceId,
      form: "TRANSCRIPT",
      filingDate: callDate,
      disclosureKind: "transcript",
      title: call.title,
      ...(call.sourceUrl ? { url: call.sourceUrl } : {}),
      text: call.content,
    });
  }
  const sources = mergeTopicSources(existing?.sources ?? [], discoveredSources);

  // Locate the latest existing published Artifact for this topic, preferring the stable topic subject
  // and falling back seamlessly to any legacy per-accession subject already published.
  const published = await findPublishedTopicArtifact(db, ticker, [
    topicId,
    existing?.artifactSubject,
    existing?.canonicalAccession,
    ...sources.map(s => s.accessionNumber),
  ]);

  const incomingSet = new Set<string>([filing.accessionNumber]);
  for (const src of sources) {
    if (src.incorporatedInVersion == null && (src.accessionNumber || src.sourceId)) {
      incomingSet.add(src.accessionNumber ?? src.sourceId!);
    }
  }

  return {
    meta: {
      topicId,
      topicKind: "earnings",
      ...(existing?.title !== undefined ? { title: existing.title } : {}),
      status: existing?.status ?? "active",
      version: published?.version ?? existing?.version ?? 0,
      artifactSubject: topicId,
      periodEnd: canonicalPeriodEnd,
      fiscalPeriod: existing?.fiscalPeriod ?? null,
      canonicalAccession: filing.accessionNumber,
      sources,
      ...(existing?.updatedAt ? { updatedAt: existing.updatedAt } : {}),
      ...(existing?.headline !== undefined ? { headline: existing.headline } : {}),
      ...(existing?.overallSignal !== undefined ? { overallSignal: existing.overallSignal } : {}),
      ...(existing?.highlights ? { highlights: existing.highlights } : {}),
      ...(existing?.reportText !== undefined ? { reportText: existing.reportText } : {}),
    },
    priorArtifactSubject: published?.subject ?? null,
    priorVersion: published?.version ?? null,
    incomingSourceIds: [...incomingSet],
    companionMaterials,
    ...(externalSources.length ? { externalSources } : {}),
  };
}

/**
 * General entry point for attaching any routed material (non-2.02 SEC event, non-US disclosure,
 * transcript, follow-up news, or Web Search finding) to a living topic Artifact.
 */
export async function buildEventTopicBundle(
  env: AnalysisEnv,
  input: {
    ticker: string;
    topicId: string;
    topicKind?: ReportTopicKind;
    title?: string | null;
    status?: "active" | "closed";
    periodEnd?: string;
    fiscalPeriod?: string | null;
    incomingSources: TopicSourceInput[];
  },
): Promise<TopicBundleSpec> {
  const db = env.DB!;
  const existing = await readExistingTopicRecord(db, input.ticker, input.topicId, input.periodEnd ?? null);
  const incomingRefs: FilingReportSourceRef[] = input.incomingSources.map(s => ({
    sourceId: s.sourceId,
    ...(s.material ? { accessionNumber: s.material.accession } : {}),
    form: s.form,
    filingDate: s.filingDate,
    disclosureKind: s.disclosureKind,
    title: s.title ?? null,
    ...(s.edgarUrl ? { edgarUrl: s.edgarUrl } : {}),
    ...(s.url ? { url: s.url } : {}),
  }));
  const sources = mergeTopicSources(existing?.sources ?? [], incomingRefs);
  const published = await findPublishedTopicArtifact(db, input.ticker, [
    input.topicId,
    existing?.artifactSubject,
    existing?.canonicalAccession,
    ...sources.map(s => s.accessionNumber),
  ]);
  const companionMaterials = input.incomingSources.flatMap(s => (s.material ? [s.material] : []));
  const canonicalAccession = companionMaterials[0]?.accession
    ?? existing?.canonicalAccession
    ?? input.topicId;

  return {
    meta: {
      topicId: existing?.topicId ?? input.topicId,
      topicKind: input.topicKind ?? existing?.topicKind ?? "event",
      ...(input.title !== undefined ? { title: input.title } : existing?.title !== undefined ? { title: existing.title } : {}),
      status: input.status ?? existing?.status ?? "active",
      version: published?.version ?? existing?.version ?? 0,
      artifactSubject: existing?.topicId ?? input.topicId,
      periodEnd: existing?.periodEnd || input.periodEnd || new Date().toISOString().slice(0, 10),
      fiscalPeriod: input.fiscalPeriod ?? existing?.fiscalPeriod ?? null,
      canonicalAccession,
      sources,
      ...(existing?.updatedAt ? { updatedAt: existing.updatedAt } : {}),
      ...(existing?.headline !== undefined ? { headline: existing.headline } : {}),
      ...(existing?.overallSignal !== undefined ? { overallSignal: existing.overallSignal } : {}),
      ...(existing?.highlights ? { highlights: existing.highlights } : {}),
      ...(existing?.reportText !== undefined ? { reportText: existing.reportText } : {}),
    },
    priorArtifactSubject: published?.subject ?? null,
    priorVersion: published?.version ?? null,
    incomingSourceIds: input.incomingSources.map(s => s.sourceId),
    companionMaterials,
    externalSources: input.incomingSources.filter(s => typeof s.text === "string"),
  };
}

/** D1 statements that persist a living topic's ledger and accession aliases. */
export function topicRecordStatements(
  db: D1Database,
  ticker: string,
  meta: FilingReportBundleMeta,
  at: string,
): D1PreparedStatement[] {
  const normalized = normalizeStoredTopicMeta(meta) ?? meta;
  const stmts: D1PreparedStatement[] = [
    db.prepare(
      "INSERT INTO sec_cache(cache_key, payload, fetched_at) VALUES(?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at",
    ).bind(topicKey(ticker, normalized.topicId), JSON.stringify(normalized), at),
  ];
  if (normalized.topicKind === "earnings" && normalized.periodEnd) {
    stmts.push(
      db.prepare("DELETE FROM sec_cache WHERE cache_key = ?")
        .bind(legacyQuarterBundleKey(ticker, normalized.periodEnd)),
    );
  }
  const seenAcc = new Set<string>();
  const registerAlias = (accession: string | null | undefined) => {
    if (!accession || seenAcc.has(accession)) return;
    seenAcc.add(accession);
    stmts.push(
      db.prepare(
        "INSERT INTO sec_cache(cache_key, payload, fetched_at) VALUES(?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at",
      ).bind(
        quarterAliasKey(ticker, accession),
        JSON.stringify({
          topicId: normalized.topicId,
          canonicalAccession: normalized.canonicalAccession,
          artifactSubject: normalized.artifactSubject,
          periodEnd: normalized.periodEnd,
        }),
        at,
      ),
    );
  };
  registerAlias(normalized.canonicalAccession);
  for (const src of normalized.sources) {
    registerAlias(src.accessionNumber);
  }
  return stmts;
}

export const quarterBundleStatements = topicRecordStatements;

/** Reads all persisted living topics (and legacy quarter bundles) for a company, indexed by topicId and member accessions. */
export async function readReportTopics(
  db: D1Database,
  ticker: string,
): Promise<Map<string, FilingReportBundleMeta>> {
  const newPrefix = `${REPORT_TOPIC_PREFIX}${ticker}:`;
  const oldPrefix = `${LEGACY_QUARTER_BUNDLE_PREFIX}${ticker}:`;
  const [newRows, oldRows] = await Promise.all([
    db.prepare("SELECT payload FROM sec_cache WHERE cache_key >= ? AND cache_key < ?")
      .bind(newPrefix, `${newPrefix}\uffff`).all<{ payload: string }>(),
    db.prepare("SELECT payload FROM sec_cache WHERE cache_key >= ? AND cache_key < ?")
      .bind(oldPrefix, `${oldPrefix}\uffff`).all<{ payload: string }>(),
  ]);
  const byKey = new Map<string, FilingReportBundleMeta>();
  const ingest = (rawPayload: string) => {
    try {
      const meta = normalizeStoredTopicMeta(JSON.parse(rawPayload));
      if (!meta) return;
      if (!byKey.has(meta.topicId)) byKey.set(meta.topicId, meta);
      if (!byKey.has(meta.canonicalAccession)) byKey.set(meta.canonicalAccession, meta);
      for (const src of meta.sources) {
        if (src.accessionNumber && !byKey.has(src.accessionNumber)) byKey.set(src.accessionNumber, meta);
      }
    } catch { /* ignore malformed row */ }
  };
  for (const row of newRows.results) ingest(row.payload);
  for (const row of oldRows.results) ingest(row.payload);
  return byKey;
}

export const readQuarterBundles = readReportTopics;

/** Resolves a member accession to its living topic + canonical accession. */
export async function resolveQuarterCanonicalAccession(
  db: D1Database,
  ticker: string,
  accession: string,
): Promise<{ topicId?: string; canonicalAccession: string; artifactSubject?: string; periodEnd: string } | null> {
  const row = await db.prepare("SELECT payload FROM sec_cache WHERE cache_key = ?")
    .bind(quarterAliasKey(ticker, accession)).first<{ payload: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.payload) as { topicId?: string; canonicalAccession: string; artifactSubject?: string; periodEnd: string };
  } catch {
    return null;
  }
}
