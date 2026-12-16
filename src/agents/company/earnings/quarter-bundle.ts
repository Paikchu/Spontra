import { sha256 } from "../../../lib/sha256.ts";
import type { FilingReportBundleMeta, FilingReportSourceRef, ReportTopicKind } from "./filings-contract.ts";
import type { MaterialRef, MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";

import type { AnalysisEnv } from "../../../operations.ts";
import type { SecFiling } from "./sec/sec.ts";
import { dateOnly, earlierHistoryMaterial } from "./history.ts";
import { isPilotMaterial, listFilingMaterials, readMaterialSnapshot } from "../../../foundation/filing-material/store.ts";
import { resolveEarningsReleasePeriod } from "./earnings-handoff.ts";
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

export const SHARED_FILING_PREFIX = "filing-shared:v1:";
export const filingTopicId = (accession: string) => "earnings:" + accession;
export const isFilingTopic = (topicId: string) => /^earnings:\d{10}-\d{2}-\d{6}$/.test(topicId);
export type SharedFilingLink = Pick<
  FilingReportBundleMeta,
  "canonicalAccession" | "artifactSubject" | "topicId" | "version" | "periodEnd"
> & {
  periodic: string;
  release: string;
  amendment?: string | null;
};

/** The migration creates these links only for previously readable pairs. */
export function attachSharedFilings(topics: Map<string, FilingReportBundleMeta>, links: SharedFilingLink[]) {
  for (const link of links) {
    if (!link || !/^earnings:\d{4}-\d{2}-\d{2}$/.test(link.topicId) || link.topicId !== "earnings:" + link.periodEnd)
      continue;
    const members = [link.periodic, link.release, ...(link.amendment ? [link.amendment] : [])];
    if (!members.includes(link.canonicalAccession) || members.some((id) => !/^\d{10}-\d{2}-\d{6}$/.test(id))) continue;
    const existing = topics.get(link.topicId);
    const meta: FilingReportBundleMeta = existing ?? {
      topicId: link.topicId,
      topicKind: "earnings",
      status: "closed",
      periodEnd: link.periodEnd,
      version: link.version,
      artifactSubject: link.artifactSubject,
      canonicalAccession: link.canonicalAccession,
      fiscalPeriod: null,
      sources: [],
    };
    topics.set(link.topicId, { ...meta, sharedAccessions: members });
  }
}

const topicKey = (ticker: string, topicId: string) => `${REPORT_TOPIC_PREFIX}${ticker}:${topicId}`;
const legacyQuarterBundleKey = (ticker: string, periodEnd: string) =>
  `${LEGACY_QUARTER_BUNDLE_PREFIX}${ticker}:${periodEnd}`;
const quarterAliasKey = (ticker: string, accession: string) => `${QUARTER_ALIAS_PREFIX}${ticker}:${accession}`;

function sourceKey(
  src: Pick<FilingReportSourceRef, "sourceId" | "accessionNumber" | "form" | "filingDate" | "title" | "url">,
): string {
  if (src.sourceId) return src.sourceId;
  if (src.accessionNumber) return `acc:${src.accessionNumber}`;
  return `ext:${src.form}:${src.filingDate}:${src.title ?? src.url ?? ""}`;
}

export function sortTopicSources(sources: readonly FilingReportSourceRef[]): FilingReportSourceRef[] {
  return [...sources].sort((a, b) => {
    const rank = (s: FilingReportSourceRef) =>
      PERIODIC_FORM.test(s.form) ? 0 : s.disclosureKind === "earnings-release" ? 1 : 2;
    const diff = rank(a) - rank(b);
    if (diff !== 0) return diff;
    return (
      b.filingDate.localeCompare(a.filingDate) ||
      (b.accessionNumber ?? b.sourceId ?? "").localeCompare(a.accessionNumber ?? a.sourceId ?? "")
    );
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
    const prev =
      byKey.get(key) ?? (src.sourceId ? [...byKey.values()].find((v) => v.sourceId === src.sourceId) : undefined);
    if (!prev) {
      byKey.set(key, src);
      return;
    }
    const changed = src.contentHash && src.contentHash !== prev.contentHash;
    byKey.set(key, {
      ...prev,
      ...src,
      sourceId: src.sourceId ?? prev.sourceId,
      edgarUrl: src.edgarUrl ?? prev.edgarUrl,
      url: src.url ?? prev.url,
      title: src.title ?? prev.title,
      incorporatedInVersion: changed ? null : (prev.incorporatedInVersion ?? src.incorporatedInVersion ?? null),
      checkedAt: changed ? null : (prev.checkedAt ?? src.checkedAt ?? null),
    });
  };
  for (const s of existingSources) add(s);
  for (const s of incomingSources) add(s);
  return sortTopicSources([...byKey.values()]);
}

export function normalizeStoredTopicMeta(
  raw:
    | (Partial<FilingReportBundleMeta> & {
        periodEnd?: string;
        canonicalAccession?: string;
        sources?: FilingReportSourceRef[];
      })
    | null
    | undefined,
): FilingReportBundleMeta | null {
  if (!raw || typeof raw !== "object") return null;
  const periodEnd = typeof raw.periodEnd === "string" ? raw.periodEnd.slice(0, 10) : "";
  const canonicalAccession = typeof raw.canonicalAccession === "string" ? raw.canonicalAccession : "";
  const topicId =
    typeof raw.topicId === "string" && raw.topicId.trim()
      ? raw.topicId.trim()
      : periodEnd
        ? `earnings:${periodEnd}`
        : canonicalAccession;
  if (!topicId) return null;
  const topicKind: ReportTopicKind = raw.topicKind === "event" ? "event" : "earnings";
  const version = typeof raw.version === "number" && Number.isInteger(raw.version) && raw.version > 0 ? raw.version : 1;
  const artifactSubject =
    typeof raw.artifactSubject === "string" && raw.artifactSubject.trim()
      ? raw.artifactSubject.trim()
      : canonicalAccession || topicId;
  const status: "active" | "closed" = raw.status === "closed" ? "closed" : "active";
  const sources = sortTopicSources(
    Array.isArray(raw.sources)
      ? raw.sources.map((src) => ({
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

function classifyDisclosure(form: string, isEarningsFallback: boolean): FilingReportSourceRef["disclosureKind"] {
  if (AMENDMENT_FORM.test(form)) return "amendment";
  if (PERIODIC_FORM.test(form)) return "periodic-report";
  if (isEarningsFallback) return "earnings-release";
  return "non-earnings-event";
}

async function readExistingTopicRecord(
  db: D1Database,
  ticker: string,
  topicId: string,
): Promise<FilingReportBundleMeta | null> {
  // Matching a date is insufficient: several independent filings can report that date.
  const row = await db
    .prepare("SELECT payload FROM sec_cache WHERE cache_key = ?")
    .bind(topicKey(ticker, topicId))
    .first<{ payload: string }>();
  if (!row) return null;
  const meta = normalizeStoredTopicMeta(JSON.parse(row.payload));
  if (!meta || meta.topicId !== topicId) throw Error("Invalid filing topic " + topicId);
  return meta;
}

async function findPublishedTopicArtifact(
  db: D1Database,
  ticker: string,
  subjects: readonly (string | null | undefined)[],
): Promise<{ subject: string; version: number } | null> {
  const unique = [...new Set(subjects.map((s) => (typeof s === "string" ? s.trim() : "")).filter(Boolean))];
  if (!unique.length) return null;
  const row = await db
    .prepare(
      `SELECT subject, published_version AS publishedVersion
     FROM analysis_artifacts
     WHERE ticker = ? AND kind = 'filing-report' AND published_version IS NOT NULL
       AND subject IN (SELECT value FROM json_each(?))
     ORDER BY CASE WHEN subject = ? THEN 0 ELSE 1 END, published_at DESC
     LIMIT 1`,
    )
    .bind(ticker, JSON.stringify(unique), unique[0]!)
    .first<{ subject: string; publishedVersion: number }>();
  return row ? { subject: row.subject, version: row.publishedVersion } : null;
}

/** An earlier release is evidence even when it has no published report.
 * Match the issuer, cutoff and explicitly disclosed period, never a cover date.
 * Keep it out of the statutory filing's publication identity and source list. */
async function earningsCompanion(env: AnalysisEnv, filing: SecFiling, end: string): Promise<MaterialRef | null> {
  const states = await listFilingMaterials(env, filing.ticker);
  const candidates = states.filter(state => EARNINGS_FORM.test(state.filing.form) && state.filing.filedAt >= end)
    .sort((a, b) => (b.filing.acceptedAt || b.filing.filedAt).localeCompare(a.filing.acceptedAt || a.filing.filedAt));
  for (const state of candidates) {
    if (!earlierHistoryMaterial(state, filing) || Number(state.filing.cik) !== Number(filing.cik)) continue;
    const m = state.filing;
    if (/^8-K/i.test(m.form) && m.items?.trim() && !/(?:^|[^\d.])2\.02(?:$|[^\d.])/.test(m.items)) continue;
    if (await isPilotMaterial(env, filing.ticker, m.accession)) continue;
    const release = await readMaterialSnapshot(env, state.ref);
    if (Number(release.filing.cik) !== Number(filing.cik) || release.filing.accession !== m.accession ||
        release.filing.form !== m.form || release.filing.ticker !== filing.ticker ||
        !earlierHistoryMaterial({ ...state, filing: release.filing }, filing)) continue;
    const period = await resolveEarningsReleasePeriod(env, {
      ...m, cikNumber: Number(m.cik), filingDate: m.filedAt, accessionNumber: m.accession,
      description: m.form, items: m.items ?? "",
    }, release);
    if (period === end) return state.ref;
  }
  return null;
}

/** Only a repeated delivery of the SAME accession may evolve its earnings report. */
export async function buildQuarterBundle(
  env: AnalysisEnv,
  ticker: string,
  filing: SecFiling,
  snapshot: MaterialSnapshot,
  resolvedPeriod?: string | null,
): Promise<QuarterBundleSpec | null> {
  if (
    filing.ticker !== ticker ||
    snapshot.ref.ticker !== ticker ||
    snapshot.filing.ticker !== ticker ||
    filing.accessionNumber !== snapshot.ref.accession ||
    snapshot.filing.accession !== filing.accessionNumber ||
    filing.form !== snapshot.filing.form ||
    !Number(filing.cik) ||
    Number(filing.cik) !== Number(snapshot.filing.cik)
  )
    throw Error("The primary material does not belong to this filing");
  const isPeriodic = PERIODIC_FORM.test(filing.form);
  let periodEnd: string | null = null;
  let primaryIsEarnings = false;

  if (isPeriodic) {
    periodEnd = (filing.reportDate || "").slice(0, 10) || null;
  } else if (EARNINGS_FORM.test(filing.form)) {
    const releasePeriod = resolvedPeriod ?? (await resolveEarningsReleasePeriod(env, filing, snapshot));
    if (!releasePeriod) return null;
    primaryIsEarnings = true;
    periodEnd = releasePeriod.slice(0, 10) || null;
    if (dateOnly(periodEnd) && periodEnd <= filing.filingDate.slice(0, 10)) {
      await ensureEarningsTranscriptQueued(env, {
        ticker,
        periodEnd,
        accession: filing.accessionNumber,
        form: filing.form,
        filingUrl: filing.documentUrl,
        filedAt: filing.filingDate,
      }).catch((error) =>
        console.warn("Transcript queue unavailable", ticker, filing.accessionNumber, String(error).slice(0, 120)),
      );
    }
  } else {
    return null;
  }

  if (!periodEnd) return null;

  if (!dateOnly(periodEnd) || periodEnd > filing.filingDate.slice(0, 10)) throw Error("Invalid earnings period");
  const discoveredSources: FilingReportSourceRef[] = [];
  const companion = isPeriodic ? await earningsCompanion(env, filing, periodEnd) : null;
  const companionMaterials: MaterialRef[] = companion ? [companion] : [];

  const primaryKind = classifyDisclosure(filing.form, primaryIsEarnings);
  discoveredSources.push({
    sourceId: filing.accessionNumber,
    accessionNumber: filing.accessionNumber,
    form: filing.form,
    filingDate: filing.filingDate,
    disclosureKind: primaryKind,
    edgarUrl: filing.indexUrl,
  });

  const db = env.DB!;
  const topicId = filingTopicId(filing.accessionNumber);
  const existing = await readExistingTopicRecord(db, ticker, topicId);
  if (
    existing &&
    (existing.canonicalAccession !== filing.accessionNumber ||
      existing.artifactSubject !== filing.accessionNumber ||
      existing.sources.some((s) => s.accessionNumber && s.accessionNumber !== filing.accessionNumber))
  )
    throw Error("Conflicting accession in earnings report");
  const canonicalPeriodEnd = periodEnd;
  const externalSources: TopicSourceInput[] = [];
  const sinceWindow = new Date(Date.parse(`${canonicalPeriodEnd}T00:00:00Z`) - 15 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const readyCalls = primaryIsEarnings ? await readyTranscripts(db, ticker, sinceWindow).catch(() => []) : [];
  for (const call of readyCalls) {
    if (call.accession !== filing.accessionNumber || !sameQuarterEnd(call.periodEnd, canonicalPeriodEnd)) continue;
    const sourceId = `transcript:${call.id}`;
    const callDate = (call.fetchedAt ?? call.filedAt).slice(0, 10);
    if (callDate > filing.filingDate.slice(0, 10) && !existing?.sources.some((s) => s.sourceId === sourceId)) continue;
    const contentHash = await sha256(call.content);
    discoveredSources.push({
      sourceId,
      form: "TRANSCRIPT",
      filingDate: callDate,
      disclosureKind: "transcript",
      title: call.title,
      contentHash,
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

  const published = await findPublishedTopicArtifact(db, ticker, [filing.accessionNumber]);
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
      artifactSubject: filing.accessionNumber,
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
  const existing = await readExistingTopicRecord(db, input.ticker, input.topicId);
  if (input.topicId.startsWith("earnings:") || input.topicKind === "earnings" || existing?.topicKind === "earnings") {
    if (
      !isFilingTopic(input.topicId) ||
      !existing ||
      existing.topicKind !== "earnings" ||
      input.topicKind === "event" ||
      existing.artifactSubject !== existing.canonicalAccession ||
      existing.topicId !== filingTopicId(existing.canonicalAccession) ||
      input.incomingSources.some(
        (s) =>
          s.material && (s.material.ticker !== input.ticker || s.material.accession !== existing.canonicalAccession),
      )
    ) {
      throw Error("Earnings updates require a specific existing accession. Historical reports are frozen.");
    }
  }
  const incomingRefs: FilingReportSourceRef[] = await Promise.all(
    input.incomingSources.map(async (s) => ({
      ...(s.text ? { contentHash: await sha256(s.text) } : {}),
      sourceId: s.sourceId,
      ...(s.material ? { accessionNumber: s.material.accession } : {}),
      form: s.form,
      filingDate: s.filingDate,
      disclosureKind: s.disclosureKind,
      title: s.title ?? null,
      ...(s.edgarUrl ? { edgarUrl: s.edgarUrl } : {}),
      ...(s.url ? { url: s.url } : {}),
    })),
  );
  const sources = mergeTopicSources(existing?.sources ?? [], incomingRefs);
  const published = await findPublishedTopicArtifact(db, input.ticker, [
    input.topicId,
    existing?.artifactSubject,
    existing?.canonicalAccession,
    ...sources.map((s) => s.accessionNumber),
  ]);
  const companionMaterials = input.incomingSources.flatMap((s) => (s.material ? [s.material] : []));
  const canonicalAccession = companionMaterials[0]?.accession ?? existing?.canonicalAccession ?? input.topicId;

  return {
    meta: {
      topicId: existing?.topicId ?? input.topicId,
      topicKind: input.topicKind ?? existing?.topicKind ?? "event",
      ...(input.title !== undefined
        ? { title: input.title }
        : existing?.title !== undefined
          ? { title: existing.title }
          : {}),
      status: input.status ?? existing?.status ?? "active",
      version: published?.version ?? existing?.version ?? 0,
      artifactSubject: existing?.artifactSubject ?? input.topicId,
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
    incomingSourceIds: input.incomingSources.map((s) => s.sourceId),
    companionMaterials,
    externalSources: input.incomingSources.filter((s) => typeof s.text === "string"),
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
  if (normalized.topicKind === "earnings" && isFilingTopic(normalized.topicId)) {
    const acc = normalized.canonicalAccession;
    if (
      normalized.topicId !== filingTopicId(acc) ||
      normalized.artifactSubject !== acc ||
      normalized.sources.some((source) => source.accessionNumber && source.accessionNumber !== acc)
    ) {
      throw Error("Cannot publish multiple SEC accessions under one filing");
    }
  }
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        "INSERT INTO sec_cache(cache_key, payload, fetched_at) VALUES(?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at",
      )
      .bind(topicKey(ticker, normalized.topicId), JSON.stringify(normalized), at),
  ];
  if (normalized.topicKind === "earnings" && !isFilingTopic(normalized.topicId) && normalized.periodEnd) {
    stmts.push(
      db
        .prepare("DELETE FROM sec_cache WHERE cache_key = ?")
        .bind(legacyQuarterBundleKey(ticker, normalized.periodEnd)),
    );
  }
  const seenAcc = new Set<string>();
  const registerAlias = (accession: string | null | undefined) => {
    if (!accession || seenAcc.has(accession)) return;
    seenAcc.add(accession);
    stmts.push(
      db
        .prepare(
          "INSERT INTO sec_cache(cache_key, payload, fetched_at) VALUES(?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at",
        )
        .bind(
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

/** Reads all persisted living topics (and legacy quarter bundles) for a company, indexed by topicId and member accessions. */
export async function readReportTopics(db: D1Database, ticker: string): Promise<Map<string, FilingReportBundleMeta>> {
  const newPrefix = `${REPORT_TOPIC_PREFIX}${ticker}:`;
  const oldPrefix = `${LEGACY_QUARTER_BUNDLE_PREFIX}${ticker}:`;
  const [newRows, oldRows] = await Promise.all([
    db
      .prepare("SELECT payload FROM sec_cache WHERE cache_key >= ? AND cache_key < ?")
      .bind(newPrefix, `${newPrefix}\uffff`)
      .all<{ payload: string }>(),
    db
      .prepare("SELECT payload FROM sec_cache WHERE cache_key >= ? AND cache_key < ?")
      .bind(oldPrefix, `${oldPrefix}\uffff`)
      .all<{ payload: string }>(),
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
    } catch {
      /* ignore malformed row */
    }
  };
  for (const row of newRows.results) ingest(row.payload);
  for (const row of oldRows.results) ingest(row.payload);
  return byKey;
}
