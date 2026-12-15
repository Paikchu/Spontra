import type { TranslationEntry, TranslationResourceSummary, TranslationsAdmin } from "../../api/admin/types/translations-admin.ts";
import type { Locale } from "../../lib/locale.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { D1SecRepository } from "../../agents/company/earnings/sec/d1.ts";
import { readSources, tableKey, TRANSLATION_VERSION, type TranslationSource } from "./translate.ts";
import { sha256 } from "../../lib/sha256.ts";
import { previewToken, readArtifactTranslation } from "../../foundation/publishing/artifact/store.ts";
import { modelFor } from "../../ai/config.ts";
import { hasConfiguredLlmProvider } from "../../ai/providers/index.ts";
import { scheduledAnalysisPauses } from "../scheduled-analysis.ts";

const MAX_ENTRIES = 1500;
type Row = { source_sha256: string; text: string | null; status: "ready" | "rejected"; problems: string | null; created_at: string };

/**
 * What the admin shows for one company's Chinese: per resource how much is translated and when its table was
 * written, the run in progress, and every string with its translation or the reasons it was
 * rejected. Read-only; computed from the same sources the translator reads.
 */
export async function translationsAdmin(env: AnalysisEnv, ticker: string, locale: Locale = "zh-CN",
  read: () => Promise<TranslationSource[]> = () => readSources(env.DB!, ticker, env)): Promise<TranslationsAdmin> {
  const db = env.DB!;
  const repository = new D1SecRepository(db);
  const sources = await read();
  const unique = [...new Set(sources.flatMap(s => s.strings))];
  const hashes = await Promise.all(unique.map(sha256));
  const hashOf = new Map(unique.map((text, i) => [text, hashes[i]!]));
  const rows = new Map<string, Row>();
  for (let i = 0; i < hashes.length; i += 500) {
    for (const row of (await db.prepare("SELECT source_sha256, text, status, problems, created_at FROM i18n_strings WHERE locale = ? AND source_sha256 IN (SELECT value FROM json_each(?))")
      .bind(locale, JSON.stringify(hashes.slice(i, i + 500))).all<Row>()).results) rows.set(row.source_sha256, row);
  }
  const [started, pauses] = await Promise.all([
    repository.getCache<{ instanceId: string; startedAt: string }>(`pipeline:workflow:translate:${ticker}`).catch(() => null),
    scheduledAnalysisPauses(db),
  ]);
  const scheduled = pauses.at(ticker, "translate") === null;
  const entries: TranslationEntry[] = [];
  const resources = await Promise.all(sources.map(async (source): Promise<TranslationResourceSummary> => {
    let translated = 0, rejected = 0;
    for (const text of source.strings) {
      const row = rows.get(hashOf.get(text)!);
      const status = row?.status ?? "pending";
      if (status === "ready") translated++; else if (status === "rejected") rejected++;
      entries.push({ resource: source.resource, scope: source.scope, source: text, text: row?.text ?? null, status, problems: row?.problems ? JSON.parse(row.problems) as string[] : [], at: row?.created_at ?? null });
    }
    if (source.resource === "artifact") {
      const doc = source.artifact.stored.document;
      const row = await readArtifactTranslation(env, source.artifact.id, doc.version, source.artifact.stored.hash);
      const lang: Locale = row?.r2_key ? "zh-CN" : "en";
      const token = await previewToken(env, doc.kind, ticker, doc.subject, doc.version, Date.now(), lang === "zh-CN" ? lang : undefined);
      const url = new URL("/article-preview", env.SPONTRA_PUBLIC_ORIGIN);
      url.searchParams.set("token", token);
      url.searchParams.set("lang", lang);
      return { resource: source.resource, scope: source.scope, total: source.strings.length, translated, rejected,
        publishedAt: row?.published_at ?? (row?.status === "ready" ? row.updated_at : null), publication: { status: row?.status ?? "pending", error: row?.error ?? null }, preview: { href: url.href, lang } };
    }
    const table = (await repository.getCache<{ at: string }>(tableKey(locale, source.resource, ticker, source.scope)).catch(() => null))?.payload;
    return { resource: source.resource, scope: source.scope, total: source.strings.length, translated, rejected, publishedAt: table?.at ?? null, publication: null, preview: null };
  }));
  const order = { rejected: 0, pending: 1, ready: 2 } as const;
  entries.sort((a, b) => order[a.status] - order[b.status]);
  return {
    ticker, locale, version: TRANSLATION_VERSION, scheduled, automatic: pauses.translations.get(ticker) ?? null, enabled: !!env.TRANSLATE_WORKFLOW && !!env.PIPELINE_EVENTS && !!env.PIPELINE_TASKS && env.TRANSLATION_ENABLED !== "false" && hasConfiguredLlmProvider(env, modelFor(env, "translate")),
    run: started?.payload ?? null,
    resources: resources.filter(r => r.total > 0 || r.publishedAt),
    entries: entries.slice(0, MAX_ENTRIES), truncated: entries.length > MAX_ENTRIES,
  };
}
