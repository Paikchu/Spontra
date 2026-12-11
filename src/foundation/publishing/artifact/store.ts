import type { ArtifactDocument, ArtifactKind, PublishedArtifact, PublishedArtifactVersionSummary } from "../artifact-contract.ts";
import { sha256 } from "../../../lib/sha256.ts";
import { documentHtml } from "./document.ts";
import { isLocale, type Locale } from "../../../lib/locale.ts";
import { contentPublishedStatement } from "../publication/publish.ts";

/**
 * Optional agent-layer enrichment hook injected by callers (e.g. `company/earnings`) so `foundation/publishing`
 * stays decoupled from agent modules.
 */
export type ArtifactEnricher = {
  enrichPublished?: (env: ArtifactStoreEnv, id: string, stored: StoredArtifact, artifact: PublishedArtifact) => Promise<void>;
  enrichPreview?: (env: ArtifactStoreEnv, id: string, version: number, canonical: StoredArtifact, artifact: PublishedArtifact) => Promise<void>;
};

/**
 * Artifact persistence: every draft the visual review renders and every
 * published version is an immutable R2 object holding the document, its HTML and its compiled CSS; D1 points at the
 * published version and records each check. A published version is exactly the HTML that passed its checks.
 */
type Bucket = { get(key: string): Promise<{ text(): Promise<string> } | null>; put(key: string, value: string, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown> };
export type ArtifactStoreEnv = { DB?: D1Database; SEC_FILINGS: Bucket; REPORT_ADMIN_PASSWORD?: string; DEEPSEEK_API_KEY?: string; OPENROUTER_API_KEY?: string };
export type StoredArtifact = { document: ArtifactDocument; html: string; css: string; hash: string; degraded: string[] };
type Stored = StoredArtifact;
export type ArtifactTranslationRow = {
  artifact_id: string; source_version: number; source_hash: string; locale: "zh-CN"; translator_version: string;
  status: "translating" | "checking" | "ready" | "failed"; completed: number; total: number;
  r2_key: string | null; hash: string | null; error: string | null; updated_at: string;
  published_r2_key: string | null; published_hash: string | null; published_at: string | null;
};

export const artifactId = (kind: ArtifactKind, ticker: string, subject: string) => `${kind}:${ticker}:${subject}`;
const objectKey = (id: string, version: number, hash: string) => `artifacts/${id.replace(/[^A-Za-z0-9:._-]/g, "_").replace(/:/g, "/")}/v${version}-${hash}.json`;

/** Saves immutable bytes. Repeated draft reviews can share the same version and rendered hash. */
export async function saveVersion(env: ArtifactStoreEnv, document: Omit<ArtifactDocument, "version">, css: string, status: "draft" | "published", runId: string | null): Promise<{ version: number; hash: string; html: string }> {
  const db = env.DB!;
  const id = artifactId(document.kind, document.ticker, document.subject);
  const content = (doc: Omit<ArtifactDocument, "version">) => JSON.stringify([{ ...doc, version: 0 }, css]);
  const contentHash = await sha256(content(document));
  if (status === "draft") {
    const same = await db.prepare(`SELECT v.version FROM analysis_artifact_versions v JOIN analysis_artifacts a USING (artifact_id)
      WHERE v.artifact_id = ? AND v.status = 'draft' AND v.content_hash = ?
        AND v.version > coalesce(a.published_version, 0)
      ORDER BY v.version DESC LIMIT 1`).bind(id, contentHash).first<{ version: number }>();
    const legacy = same ? null : await db.prepare(`SELECT v.version FROM analysis_artifact_versions v JOIN analysis_artifacts a USING (artifact_id)
      WHERE v.artifact_id = ? AND v.status = 'draft' AND v.content_hash IS NULL
        AND v.version > coalesce(a.published_version, 0)
      ORDER BY v.version DESC LIMIT 1`).bind(id).first<{ version: number }>();
    const version = same?.version ?? legacy?.version;
    if (version !== undefined) {
      const stored = await readArtifactVersion(env, id, version);
      if (stored && stored.css === css && content(stored.document) === content(document)
          && stored.html === documentHtml(stored.document) && stored.hash === await sha256(`${stored.html}\n${css}`)) {
        if (legacy) await db.prepare("UPDATE analysis_artifact_versions SET content_hash = ? WHERE artifact_id = ? AND version = ?")
          .bind(contentHash, id, version).run();
        return { version, hash: stored.hash, html: stored.html };
      }
    }
  }
  const next = ((await db.prepare("SELECT MAX(version) v FROM analysis_artifact_versions WHERE artifact_id = ?").bind(id).first<{ v: number | null }>())?.v ?? 0) + 1;
  const full: ArtifactDocument = { ...document, version: next };
  const html = documentHtml(full);
  const hash = await sha256(`${html}\n${css}`);
  const degraded = full.blocks.filter(b => b.state === "conservative" || b.state === "safe-layout").map(b => b.id);
  // Concurrent candidates can choose the same next version. Their bytes must never overwrite each other.
  const bytes = JSON.stringify({ document: full, html, css, hash, degraded } satisfies Stored);
  const key = objectKey(id, next, await sha256(bytes));
  await env.SEC_FILINGS.put(key, bytes, { httpMetadata: { contentType: "application/json" } });
  const at = new Date().toISOString();
  const [, inserted] = await db.batch([
    db.prepare(`INSERT INTO analysis_artifacts (artifact_id, kind, ticker, subject, title, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(artifact_id) DO UPDATE SET title = excluded.title, updated_at = excluded.updated_at`).bind(id, full.kind, full.ticker, full.subject, full.title, at),
    db.prepare(`INSERT INTO analysis_artifact_versions (artifact_id, version, status, r2_key, hash, run_id, created_at, content_hash)
      VALUES (?, ?, 'draft', ?, ?, ?, ?, ?) ON CONFLICT (artifact_id, version) DO NOTHING`).bind(id, next, key, hash, runId, at, contentHash),
  ]);
  // A concurrent save may have claimed this number. Look up its content before allocating again.
  return inserted?.meta.changes ? { version: next, hash, html } : saveVersion(env, document, css, status, runId);
}

export type ArtifactHead = { id: string; version: number | null };

export async function readArtifactHead(db: D1Database, id: string): Promise<ArtifactHead> {
  const row = await db.prepare("SELECT published_version FROM analysis_artifacts WHERE artifact_id = ?")
    .bind(id).first<{ published_version: number | null }>();
  return { id, version: row?.published_version ?? null };
}

/** D1 rolls back the whole batch when the expected head changed. */
export function artifactHeadGuard(db: D1Database, head: ArtifactHead): D1PreparedStatement {
  return db.prepare(`INSERT INTO analysis_artifacts (artifact_id, kind, ticker, subject, title, updated_at)
    SELECT ?, NULL, '', '', '', '' WHERE
    (SELECT published_version FROM analysis_artifacts WHERE artifact_id = ?) IS NOT ?`)
    .bind(head.id, head.id, head.version);
}

export const isArtifactPublicationConflict = (error: unknown) =>
  error instanceof Error && error.message.includes("NOT NULL constraint failed: analysis_artifacts.kind");

/** Marks a saved version published; the caller commits any statements of its own (events, pointers) in the same batch. */
export function publishStatements(env: ArtifactStoreEnv, kind: ArtifactKind, ticker: string, subject: string, version: number, hash: string, degraded: string[], at: string, bases: readonly ArtifactHead[]): D1PreparedStatement[] {
  const db = env.DB!;
  const id = artifactId(kind, ticker, subject);
  return [
    ...bases.map(base => artifactHeadGuard(db, base)),
    // A reviewed draft may be older than the head even when the caller read that head correctly.
    db.prepare(`INSERT INTO analysis_artifacts (artifact_id, kind, ticker, subject, title, updated_at)
      SELECT ?, NULL, '', '', '', '' WHERE NOT EXISTS(
        SELECT 1 FROM analysis_artifact_versions v JOIN analysis_artifacts a USING (artifact_id)
        WHERE v.artifact_id = ? AND v.version = ? AND v.hash = ?
          AND v.version > coalesce(a.published_version, 0))`).bind(id, id, version, hash),
    // A legacy current pointer proves actual publication. Preserve that proof before moving it; never backfill unknown old rows.
    db.prepare(`INSERT INTO analysis_artifact_checks(artifact_id,version,stage,round,result,created_at)
      SELECT a.artifact_id,a.published_version,'publication',0,json_object('hash',a.published_hash,'legacyCurrent',1),COALESCE(a.published_at,a.updated_at)
      FROM analysis_artifacts a JOIN analysis_artifact_versions v ON v.artifact_id=a.artifact_id AND v.version=a.published_version AND v.hash=a.published_hash
      WHERE a.artifact_id=? AND NOT EXISTS(SELECT 1 FROM analysis_artifact_checks p WHERE p.artifact_id=a.artifact_id AND p.version=a.published_version AND p.stage='publication' AND json_extract(p.result,'$.hash')=a.published_hash)`).bind(id),
    db.prepare("UPDATE analysis_artifact_versions SET status = 'superseded' WHERE artifact_id = ? AND status = 'published'").bind(id),
    db.prepare("UPDATE analysis_artifact_versions SET status = 'published' WHERE artifact_id = ? AND version = ? AND hash = ?").bind(id, version, hash),
    db.prepare("UPDATE analysis_artifacts SET published_version = ?, published_hash = ?, published_at = ?, degraded = ?, updated_at = ? WHERE artifact_id = ?").bind(version, hash, at, JSON.stringify(degraded), at, id),
    db.prepare(`INSERT INTO analysis_artifact_checks(artifact_id,version,stage,round,result,created_at)
      SELECT artifact_id,version,'publication',0,json_object('hash',hash),? FROM analysis_artifact_versions
      WHERE artifact_id=? AND version=? AND hash=?`).bind(at, id, version, hash),
    contentPublishedStatement(db, ticker, at),
  ];
}

export async function readArtifactVersion(env: ArtifactStoreEnv, id: string, version: number): Promise<(Stored & { createdAt: string }) | null> {
  const row = await env.DB!.prepare("SELECT r2_key, created_at FROM analysis_artifact_versions WHERE artifact_id = ? AND version = ?").bind(id, version).first<{ r2_key: string; created_at: string }>();
  const object = row ? await env.SEC_FILINGS.get(row.r2_key) : null;
  return object ? { ...JSON.parse(await object.text()) as Stored, createdAt: row!.created_at } : null;
}

type JoinedArtifactRow = {
  version: number;
  r2_key: string;
  hash: string;
  published_at: string;
  tr_status: ArtifactTranslationRow["status"] | null;
  tr_completed: number | null;
  tr_total: number | null;
  tr_r2_key: string | null;
  tr_hash: string | null;
  tr_updated_at: string | null;
  tr_published_r2_key: string | null;
  tr_published_hash: string | null;
  tr_published_at: string | null;
};

async function resolveJoinedArtifact(
  env: ArtifactStoreEnv,
  id: string,
  row: JoinedArtifactRow,
  locale?: Locale | null,
  options: { requirePublicationProof?: boolean; enricher?: ArtifactEnricher; ticker?: string; kind?: ArtifactKind; subject?: string } = {},
): Promise<PublishedArtifact | null> {
  if (locale === "zh-CN") {
    const publishedKey = row.tr_published_r2_key ?? (row.tr_status === "ready" ? row.tr_r2_key : null);
    const publishedAt = row.tr_published_at ?? (row.tr_status === "ready" ? row.tr_updated_at : null);
    const expectedHash = row.tr_published_hash ?? row.tr_hash;
    if (publishedKey && publishedAt && expectedHash) {
      const object = await env.SEC_FILINGS.get(publishedKey);
      if (object) {
        const edition = JSON.parse(await object.text()) as Stored;
        const doc = edition.document;
        const identityOk = doc?.lang === "zh-CN"
          && doc.version === row.version
          && (!options.ticker || doc.ticker === options.ticker)
          && (!options.kind || doc.kind === options.kind)
          && (!options.subject || doc.subject === options.subject)
          && edition.hash === expectedHash
          && await sha256(`${edition.html}\n${edition.css}`) === expectedHash;
        if (identityOk) {
          const translation: NonNullable<PublishedArtifact["translation"]> = row.tr_status === "ready"
            ? { locale: "zh-CN", status: "ready" }
            : { locale: "zh-CN", status: row.tr_status ?? "pending", completed: row.tr_completed ?? 0, total: row.tr_total ?? 0 };
          const artifact: PublishedArtifact = { ...toPublished(id, edition, publishedAt), sourceHash: row.hash, translation };
          await options.enricher?.enrichPublished?.(env, id, { ...edition, hash: row.hash }, artifact);
          return artifact;
        }
      }
    }
  }
  const object = await env.SEC_FILINGS.get(row.r2_key);
  if (!object) return null;
  const stored = JSON.parse(await object.text()) as Stored;
  if (options.requirePublicationProof && (stored.hash !== row.hash || await sha256(`${stored.html}\n${stored.css}`) !== row.hash)) {
    return null;
  }
  return localizedEdition(env, id, stored, row.published_at, locale, options.enricher);
}

/** The published artifact for a subject, as the map reads it. */
export async function readPublishedArtifact(env: ArtifactStoreEnv, kind: ArtifactKind, ticker: string, subject: string, locale?: Locale | null, enricher?: ArtifactEnricher): Promise<PublishedArtifact | null> {
  const id = artifactId(kind, ticker, subject);
  const row = await env.DB!.prepare(`SELECT v.version, v.r2_key, v.hash, a.published_at,
      t.status AS tr_status, t.completed AS tr_completed, t.total AS tr_total,
      t.r2_key AS tr_r2_key, t.hash AS tr_hash, t.updated_at AS tr_updated_at,
      t.published_r2_key AS tr_published_r2_key, t.published_hash AS tr_published_hash, t.published_at AS tr_published_at
    FROM analysis_artifacts a
    JOIN analysis_artifact_versions v ON v.artifact_id = a.artifact_id AND v.version = a.published_version
    LEFT JOIN analysis_artifact_translations t
      ON t.artifact_id = v.artifact_id AND t.source_version = v.version AND t.source_hash = v.hash AND t.locale = 'zh-CN'
    WHERE a.artifact_id = ? AND a.published_version IS NOT NULL`)
    .bind(id).first<JoinedArtifactRow>().catch(() => null);
  if (!row) return null;
  return resolveJoinedArtifact(env, id, row, locale, { enricher, ticker, kind, subject });
}

/** A reader's saved report keeps the exact source edition even after its current publication changes. */
export async function readArtifactEdition(env: ArtifactStoreEnv, id: string, version: number, locale?: Locale | null, options: { requirePublicationProof?: boolean; enricher?: ArtifactEnricher } = {}): Promise<PublishedArtifact | null> {
  const proof = options.requirePublicationProof ? ` AND ((a.published_version=v.version AND a.published_hash=v.hash) OR EXISTS(
    SELECT 1 FROM analysis_artifact_checks p WHERE p.artifact_id=v.artifact_id AND p.version=v.version AND p.stage='publication' AND json_extract(p.result,'$.hash')=v.hash))` : "";
  const row = await env.DB!.prepare(`SELECT v.version, v.r2_key, v.hash,
      COALESCE(CASE WHEN a.published_version = v.version THEN a.published_at END, v.created_at) published_at,
      t.status AS tr_status, t.completed AS tr_completed, t.total AS tr_total,
      t.r2_key AS tr_r2_key, t.hash AS tr_hash, t.updated_at AS tr_updated_at,
      t.published_r2_key AS tr_published_r2_key, t.published_hash AS tr_published_hash, t.published_at AS tr_published_at
    FROM analysis_artifact_versions v
    JOIN analysis_artifacts a ON a.artifact_id = v.artifact_id
    LEFT JOIN analysis_artifact_translations t
      ON t.artifact_id = v.artifact_id AND t.source_version = v.version AND t.source_hash = v.hash AND t.locale = 'zh-CN'
    WHERE v.artifact_id = ? AND v.version = ? AND v.status IN ('published','superseded')${proof}`)
    .bind(id, version).first<JoinedArtifactRow>();
  if (!row) return null;
  return resolveJoinedArtifact(env, id, row, locale, options);
}

/** Lists published and superseded artifact editions across candidate subjects for historical inspection. */
export async function listPublishedArtifactEditions(
  env: Pick<ArtifactStoreEnv, "DB">,
  kind: ArtifactKind,
  ticker: string,
  subjects: readonly string[],
  options: { requirePublicationProof?: boolean; limit?: number } = {},
): Promise<PublishedArtifactVersionSummary[]> {
  const uniqueSubjects = [...new Set(subjects.map(s => s.trim()).filter(Boolean))];
  if (!env.DB || !uniqueSubjects.length) return [];
  const ids = uniqueSubjects.map(subject => artifactId(kind, ticker, subject));
  const placeholders = ids.map(() => "?").join(", ");
  const requireProof = options.requirePublicationProof !== false;
  const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 50)));
  const proof = requireProof
    ? ` AND ((a.published_version = v.version AND a.published_hash = v.hash) OR EXISTS(
        SELECT 1 FROM analysis_artifact_checks p
        WHERE p.artifact_id = v.artifact_id AND p.version = v.version
          AND p.stage = 'publication' AND json_extract(p.result, '$.hash') = v.hash
      ))`
    : "";
  const sql = `SELECT a.subject AS subject, v.version AS version, v.hash AS hash, v.run_id AS run_id,
      CASE WHEN a.published_version = v.version AND a.published_hash = v.hash THEN 1 ELSE 0 END AS is_head,
      COALESCE(
        CASE WHEN a.published_version = v.version AND a.published_hash = v.hash THEN a.published_at END,
        (SELECT MAX(p.created_at) FROM analysis_artifact_checks p
          WHERE p.artifact_id = v.artifact_id AND p.version = v.version
            AND p.stage = 'publication' AND json_extract(p.result, '$.hash') = v.hash),
        v.created_at
      ) AS published_at
    FROM analysis_artifact_versions v
    JOIN analysis_artifacts a ON a.artifact_id = v.artifact_id
    WHERE v.artifact_id IN (${placeholders})
      AND v.status IN ('published', 'superseded')${proof}
    ORDER BY published_at DESC, v.version DESC
    LIMIT ?`;
  const rows = await env.DB.prepare(sql)
    .bind(...ids, limit)
    .all<{ subject: string; version: number; hash: string; run_id: string | null; is_head: number; published_at: string }>()
    .catch(() => ({ results: [] as Array<{ subject: string; version: number; hash: string; run_id: string | null; is_head: number; published_at: string }> }));

  const seen = new Set<string>();
  const deduped: Array<{ subject: string; version: number; hash: string; runId: string | null; publishedAt: string; isCurrent: boolean }> = [];
  for (const row of rows.results) {
    const key = `${row.subject}:${row.version}:${row.hash}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push({
      subject: row.subject,
      version: row.version,
      hash: row.hash,
      runId: row.run_id ?? null,
      publishedAt: row.published_at,
      isCurrent: Boolean(row.is_head),
    });
  }
  if (!deduped.length) return [];

  const runIds = [...new Set(deduped.map((item) => item.runId).filter((id): id is string => Boolean(id)))];
  const subjectsPlaceholder = uniqueSubjects.map(() => "?").join(", ");
  const modelByRun = new Map<string, string>();
  const modelByEdition = new Map<string, string>();

  const traceRows = await env.DB
    .prepare(
      `SELECT run_id, article_key, article_version, model
       FROM agent_article_traces
       WHERE article_kind = ? AND ticker = ?
         AND (article_key IN (${subjectsPlaceholder})${runIds.length ? ` OR run_id IN (${runIds.map(() => "?").join(", ")})` : ""})
         AND model IS NOT NULL AND model != ''
       ORDER BY CASE WHEN mode != 'no-revision' THEN 0 ELSE 1 END, created_at DESC`,
    )
    .bind(kind, ticker, ...uniqueSubjects, ...runIds)
    .all<{ run_id: string; article_key: string; article_version: string | null; model: string }>()
    .catch(() => null);

  for (const row of traceRows?.results ?? []) {
    if (row.run_id && !modelByRun.has(row.run_id)) modelByRun.set(row.run_id, row.model);
    if (row.article_key && row.article_version && !modelByEdition.has(`${row.article_key}:${row.article_version}`)) {
      modelByEdition.set(`${row.article_key}:${row.article_version}`, row.model);
    }
  }

  const missingRunIds = runIds.filter((runId) => !modelByRun.has(runId));
  if (missingRunIds.length) {
    const usageRows = await env.DB
      .prepare(
        `SELECT run_id, model
         FROM ai_usage
         WHERE run_id IN (${missingRunIds.map(() => "?").join(", ")})
           AND model IS NOT NULL AND model != '' AND model != 'search-fetch-api'
         ORDER BY CASE WHEN stage LIKE 'filing-t%' THEN 0 WHEN stage NOT LIKE '%review%' AND kind = 'filing' THEN 1 ELSE 2 END, id ASC`,
      )
      .bind(...missingRunIds)
      .all<{ run_id: string; model: string }>()
      .catch(() => null);
    for (const row of usageRows?.results ?? []) {
      if (row.run_id && !modelByRun.has(row.run_id)) modelByRun.set(row.run_id, row.model);
    }
  }

  return deduped.map(({ runId, ...item }) => ({
    ...item,
    model: (runId ? modelByRun.get(runId) : undefined) ?? modelByEdition.get(`${item.subject}:${item.version}`) ?? null,
  }));
}

export async function localizedEdition(env: ArtifactStoreEnv, id: string, stored: StoredArtifact, at: string, locale?: Locale | null, enricher?: ArtifactEnricher): Promise<PublishedArtifact> {
  const original = toPublished(id, stored, at);
  await enricher?.enrichPublished?.(env, id, stored, original);
  if (locale !== "zh-CN" || original.lang === "zh-CN") return original;
  const translated = await readArtifactTranslation(env, id, stored.document.version, stored.hash);
  const publishedKey = translated?.published_r2_key ?? (translated?.status === "ready" ? translated.r2_key : null);
  const publishedAt = translated?.published_at ?? (translated?.status === "ready" ? translated.updated_at : null);
  if (publishedKey && publishedAt) {
    const object = await env.SEC_FILINGS.get(publishedKey);
    if (object) {
      const edition = JSON.parse(await object.text()) as Stored;
      const expectedHash = translated?.published_hash ?? translated?.hash;
      const doc = edition.document;
      if (doc?.ticker === stored.document.ticker && doc.kind === stored.document.kind && doc.subject === stored.document.subject
        && doc.version === stored.document.version && doc.lang === "zh-CN" && edition.hash === expectedHash
        && await sha256(`${edition.html}\n${edition.css}`) === expectedHash) {
        const translation: NonNullable<PublishedArtifact["translation"]> = translated?.status === "ready"
          ? { locale: "zh-CN", status: "ready" }
          : { locale: "zh-CN", status: translated?.status ?? "pending", completed: translated?.completed ?? 0, total: translated?.total ?? 0 };
        return {
          ...toPublished(id, edition, publishedAt),
          sourceHash: original.sourceHash,
          filingImpact: original.filingImpact,
          filingImpactState: original.filingImpactState,
          researchContext: original.researchContext,
          researchFreshness: original.researchFreshness,
          ...(edition.document.dataProvenance || original.dataProvenance
            ? { dataProvenance: edition.document.dataProvenance ?? original.dataProvenance }
            : {}),
          translation,
        };
      }
    }
  }
  return { ...original, translation: { locale: "zh-CN", status: translated?.status === "ready" ? "pending" : translated?.status ?? "pending", completed: translated?.completed ?? 0, total: translated?.total ?? 0 } };
}

export function readArtifactTranslation(env: Pick<ArtifactStoreEnv, "DB">, id: string, version: number, sourceHash: string): Promise<ArtifactTranslationRow | null> {
  return env.DB!.prepare("SELECT * FROM analysis_artifact_translations WHERE artifact_id = ? AND source_version = ? AND source_hash = ? AND locale = 'zh-CN'")
    .bind(id, version, sourceHash).first<ArtifactTranslationRow>();
}

/** The published document itself, blocks and sources, for a session that revises it or a check that reads it again. */
export async function readPublishedDocument(env: ArtifactStoreEnv, kind: ArtifactKind, ticker: string, subject: string): Promise<ArtifactDocument | null> {
  const id = artifactId(kind, ticker, subject);
  const row = await env.DB!.prepare("SELECT published_version FROM analysis_artifacts WHERE artifact_id = ? AND published_version IS NOT NULL").bind(id).first<{ published_version: number }>().catch(() => null);
  return row ? (await readArtifactVersion(env, id, row.published_version))?.document ?? null : null;
}

const workKey = (id: string) => `artifacts/${id.replace(/[^A-Za-z0-9:._-]/g, "_").replace(/:/g, "/")}/work.json`;
/**
 * What the session that wrote the published version held beyond the document: its notes, leads, computed figures and the texts of the sources it read, so the next session can revise the
 * report and a recheck can read every source back without a model.
 */
export async function saveWorkState(env: ArtifactStoreEnv, kind: ArtifactKind, ticker: string, subject: string, work: unknown): Promise<void> {
  await env.SEC_FILINGS.put(workKey(artifactId(kind, ticker, subject)), JSON.stringify(work), { httpMetadata: { contentType: "application/json" } });
}
export async function readWorkState<T>(env: ArtifactStoreEnv, kind: ArtifactKind, ticker: string, subject: string): Promise<T | null> {
  const object = await env.SEC_FILINGS.get(workKey(artifactId(kind, ticker, subject))).catch(() => null);
  try { return object ? JSON.parse(await object.text()) as T : null; } catch { return null; }
}

const toPublished = (id: string, s: Stored, at: string): PublishedArtifact => ({
  ...(s.document.researchContext ? { researchContext: s.document.researchContext } : {}),
  id, kind: s.document.kind, ticker: s.document.ticker, subject: s.document.subject, version: s.document.version,
  title: s.document.kind === "filing-report" ? s.document.blocks.find(b => b.id === "summary")?.title ?? s.document.title : s.document.title,
  html: s.html, css: s.css, hash: s.hash, publishedAt: at, degraded: s.degraded,
  lang: isLocale(s.document.lang) ? s.document.lang : "en", translation: null,
  ...(s.document.dataProvenance ? { dataProvenance: s.document.dataProvenance } : {}),
});

/** Records one check's result against a version, for the admin's record of how each block was settled. */
export async function recordCheck(env: ArtifactStoreEnv, kind: ArtifactKind, ticker: string, subject: string, version: number, stage: string, round: number, result: unknown): Promise<void> {
  await env.DB!.prepare("INSERT INTO analysis_artifact_checks (artifact_id, version, stage, round, result, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(artifactId(kind, ticker, subject), version, stage, round, JSON.stringify(result).slice(0, 200_000), new Date().toISOString()).run().catch(() => undefined);
}

const PREVIEW_MS = 30 * 60_000;
const b64 = (bytes: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function previewKey(env: ArtifactStoreEnv) {
  const secret = env.REPORT_ADMIN_PASSWORD || env.DEEPSEEK_API_KEY || env.OPENROUTER_API_KEY;
  if (!secret) throw new Error("artifact preview: no key material");
  return crypto.subtle.importKey("raw", new TextEncoder().encode(`artifact-preview:${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

/** A short-lived link token for one draft version, so the visual review can open it in the real stage. */
export async function previewToken(env: ArtifactStoreEnv, kind: ArtifactKind, ticker: string, subject: string, version: number, now = Date.now(), locale?: "zh-CN"): Promise<string> {
  const body = b64(new TextEncoder().encode(JSON.stringify({ a: artifactId(kind, ticker, subject), v: version, e: now + PREVIEW_MS, ...(locale ? { l: locale } : {}) })));
  return `${body}.${b64(await crypto.subtle.sign("HMAC", await previewKey(env), new TextEncoder().encode(body)))}`;
}

/** The draft a valid, unexpired preview token names; null for anything else. */
export async function readPreview(env: ArtifactStoreEnv, token: string, now = Date.now(), enricher?: ArtifactEnricher): Promise<PublishedArtifact | null> {
  const [body, signature] = token.split(".");
  if (!body || !signature || token.length > 1000) return null;
  const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), c => c.charCodeAt(0));
  try {
    if (!await crypto.subtle.verify("HMAC", await previewKey(env), bytes(signature), new TextEncoder().encode(body))) return null;
    const claim = JSON.parse(new TextDecoder().decode(bytes(body))) as { a: string; v: number; e: number; l?: "zh-CN" };
    if (!(claim.e > now)) return null;
    let stored = await readArtifactVersion(env, claim.a, claim.v);
    const canonical = stored;
    if (stored && claim.l === "zh-CN") {
      const translated = await readArtifactTranslation(env, claim.a, claim.v, stored.hash);
      const object = translated?.r2_key ? await env.SEC_FILINGS.get(translated.r2_key) : null;
      stored = object ? { ...JSON.parse(await object.text()) as Stored, createdAt: translated!.updated_at } : null;
    }
    if (!stored || !canonical) return null;
    const artifact = toPublished(claim.a, stored, stored.createdAt);
    await enricher?.enrichPreview?.(env, claim.a, claim.v, canonical, artifact);
    return artifact;
  } catch { return null; }
}
