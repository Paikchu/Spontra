import { ARTIFACT_KINDS, type ArtifactDocument } from "../../foundation/publishing/artifact-contract.ts";
import { extractArtifactTranslation } from "../../foundation/publishing/artifact-runtime/localization.ts";
import { documentHtml } from "../../foundation/publishing/artifact/document.ts";
import { previewToken, readArtifactTranslation, readArtifactVersion, recordCheck, type ArtifactStoreEnv, type StoredArtifact } from "../../foundation/publishing/artifact/store.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { outboxStatement } from "../outbox.ts";
import { sha256 } from "../../lib/sha256.ts";
import { requireTranslationScheduled, TranslationPaused } from "./scheduling.ts";

export type ArtifactSource = {
  resource: "artifact"; scope: string; strings: string[];
  artifact: { id: string; stored: StoredArtifact; plan: ReturnType<typeof extractArtifactTranslation> };
};

export async function readArtifactSources(env: ArtifactStoreEnv, ticker: string): Promise<ArtifactSource[]> {
  const rows = (await env.DB!.prepare("SELECT artifact_id, published_version FROM analysis_artifacts WHERE ticker = ? AND published_version IS NOT NULL AND kind IN (SELECT value FROM json_each(?)) ORDER BY published_at DESC")
    .bind(ticker, JSON.stringify(ARTIFACT_KINDS)).all<{ artifact_id: string; published_version: number }>()).results;
  const sources: ArtifactSource[] = [];
  for (const row of rows) {
    const stored = await readArtifactVersion(env, row.artifact_id, row.published_version);
    if (!stored || stored.document.lang === "zh-CN") continue;
    const plan = extractArtifactTranslation(stored.document);
    sources.push({ resource: "artifact", scope: `${row.artifact_id}@${row.published_version}`, strings: plan.units.map(u => u.text), artifact: { id: row.artifact_id, stored, plan } });
  }
  return sources;
}

export async function artifactSourceSettled(env: Pick<ArtifactStoreEnv, "DB">, source: ArtifactSource, version: string): Promise<boolean> {
  const row = await readArtifactTranslation(env, source.artifact.id, source.artifact.stored.document.version, source.artifact.stored.hash);
  return !!row && row.translator_version === version && (row.status === "ready" || row.status === "failed");
}

export async function artifactTranslationProgress(env: ArtifactStoreEnv, source: ArtifactSource, version: string, completed: number, failed: boolean): Promise<void> {
  const { id, stored, plan } = source.artifact;
  const status = failed ? "failed" : "translating", at = new Date().toISOString();
  const previous = await readArtifactTranslation(env, id, stored.document.version, stored.hash);
  if (previous?.translator_version === version && previous.status === status && previous.completed === completed && previous.total === plan.units.length) return;
  await env.DB!.batch([env.DB!.prepare(`INSERT INTO analysis_artifact_translations
    (artifact_id, source_version, source_hash, locale, translator_version, status, completed, total, updated_at)
    VALUES (?, ?, ?, 'zh-CN', ?, ?, ?, ?, ?)
    ON CONFLICT(artifact_id, source_version, locale) DO UPDATE SET source_hash=excluded.source_hash,
      translator_version=excluded.translator_version, status=excluded.status, completed=excluded.completed,
      total=excluded.total, error=NULL, updated_at=excluded.updated_at`)
    .bind(id, stored.document.version, stored.hash, version, status, completed, plan.units.length, at),
    outboxStatement(env.DB!, { type: "translations.published", ticker: stored.document.ticker }, at)]);
}

export type TranslationReview = (pairs: Array<{ source: string; target: string; context: string; values: Readonly<Record<string, string>> }>) => Promise<{ problems: string[]; translations: string[] }>;
export class ArtifactTranslationDeferred extends Error {}

/** A translation has its own R2 object and D1 pointer; the original artifact is never rewritten. */
export async function publishArtifactTranslation(env: AnalysisEnv, source: ArtifactSource, values: ReadonlyMap<string, string>, version: string,
  runId: string, review: TranslationReview): Promise<boolean> {
  const { id, stored, plan } = source.artifact;
  if (await artifactSourceSettled(env, source, version)) return false;
  const db = env.DB!, doc = stored.document;
  let translated: ArtifactDocument;
  try {
    await requireTranslationScheduled(env, doc.ticker);
    const reviewed = await review(plan.units.map(u => ({ source: u.text, target: values.get(u.id)!, context: u.context, values: u.values })));
    if (reviewed.problems.length) throw new Error(reviewed.problems.join("; "));
    await requireTranslationScheduled(env, doc.ticker);
    translated = plan.apply(new Map(plan.units.map((unit, index) => [unit.id, reviewed.translations[index]!] as const)));
    const html = documentHtml(translated), hash = await sha256(`${html}\n${stored.css}`);
    const key = `artifact-translations/${id.replace(/:/g, "/")}/v${doc.version}/zh-CN/${version}/${hash}.json`;
    await env.SEC_FILINGS!.put(key, JSON.stringify({ document: translated, html, css: stored.css, hash, degraded: stored.degraded } satisfies StoredArtifact), { httpMetadata: { contentType: "application/json" } });
    await requireTranslationScheduled(env, doc.ticker);
    const checkingAt = new Date().toISOString();
    await db.batch([db.prepare("UPDATE analysis_artifact_translations SET status='checking', r2_key=?, hash=?, updated_at=? WHERE artifact_id=? AND source_version=? AND locale='zh-CN' AND source_hash=?")
      .bind(key, hash, checkingAt, id, doc.version, stored.hash), outboxStatement(db, { type: "translations.published", ticker: doc.ticker }, checkingAt)]);
    const token = await previewToken(env, doc.kind, doc.ticker, doc.subject, doc.version, Date.now(), "zh-CN");
    const origin = env.SPONTRA_PUBLIC_ORIGIN!;
    const url = new URL("/article-preview", origin);
    url.searchParams.set("lang", "zh-CN"); url.searchParams.set("token", token);
    // Translation checks exercise the actual report and its interactions, without another content-generation run.
    await requireTranslationScheduled(env, doc.ticker);
    const { probeRenderedArtifact } = await import("../../foundation/visual-qa/index.ts");
    const probe = await probeRenderedArtifact(env.BROWSER, url.href, doc.blocks.map(b => b.id), { expectedHash: hash, captureScreenshots: false });
    const qa = {
      issues: probe.issues,
      scores: null,
      ...(probe.unavailable ? { unavailable: probe.unavailable } : {}),
      ...(probe.errors.length ? { errors: probe.errors } : {}),
      shots: probe.shots.length,
      coverage: { shots: probe.shots.length, covered: probe.covered, measured: probe.measured, metrics: probe.metrics },
    };
    await requireTranslationScheduled(env, doc.ticker);
    await recordCheck(env, doc.kind, doc.ticker, doc.subject, doc.version, "translation:zh-CN", 1, { sourceHash: stored.hash, translatedHash: hash, ...qa });
    if (qa.unavailable || qa.errors?.length) throw new ArtifactTranslationDeferred(qa.unavailable || qa.errors!.join("; "));
    if (qa.issues.some(i => i.severity === "blocker" || i.severity === "major"))
      throw new Error(qa.issues.filter(i => i.severity !== "minor").map(i => `${i.block}: ${i.problem}`).join("; "));
    await requireTranslationScheduled(env, doc.ticker);
    const at = new Date().toISOString();
    await db.batch([
      db.prepare("UPDATE analysis_artifact_translations SET status='ready', completed=total, error=NULL, published_r2_key=r2_key, published_hash=hash, published_at=?, updated_at=? WHERE artifact_id=? AND source_version=? AND locale='zh-CN' AND source_hash=?")
        .bind(at, at, id, doc.version, stored.hash),
      outboxStatement(db, { type: "translations.published", ticker: doc.ticker }, at),
    ]);
    return true;
  } catch (error) {
    if (error instanceof TranslationPaused) throw error;
    const failedAt = new Date().toISOString();
    await db.batch([db.prepare("UPDATE analysis_artifact_translations SET status=?, error=?, updated_at=? WHERE artifact_id=? AND source_version=? AND locale='zh-CN' AND source_hash=?")
      .bind(error instanceof ArtifactTranslationDeferred ? "translating" : "failed", error instanceof Error ? error.message.slice(0, 4000) : String(error).slice(0, 4000), failedAt, id, doc.version, stored.hash),
      outboxStatement(db, { type: "translations.published", ticker: doc.ticker }, failedAt)]);
    console.error(JSON.stringify({ event: "artifact-translation-failed", artifact: id, version: doc.version, error: error instanceof Error ? error.message : String(error) }));
    if (error instanceof ArtifactTranslationDeferred) throw error;
    return false;
  }
}
