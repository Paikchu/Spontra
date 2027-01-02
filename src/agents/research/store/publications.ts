import { sha256 } from "../../../lib/sha256.ts";
import { outboxStatement } from "../../../pipeline/outbox.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import {
  AI_RESEARCH_DISCLAIMER,
  isResearchReportSkillId,
  type ResearchPublicationDetail,
  type ResearchPublicationSummary,
  type ResearchPublicationVersionInfo,
  type ResearchSkillId,
  type TocEntry,
} from "../contract.ts";
import { extractMarkdownSection, validateMarkdownReport } from "../reports/validate.ts";
import { valuationDriversSchema, type ValuationDrivers } from "../skills/business/valuation.ts";

import { decodeModel, encodeModel, isReviewedModel, lineageInsert } from "../skills/valuation/publication.ts";
import type { ReviewedModel } from "../skills/valuation/model.ts";
import { earningsCards } from "./earnings-cards.ts";

type PublicationRow = {
  publication_id: string;
  subject_key: string;
  skill_id: ResearchSkillId;
  ticker: string;
  accession_number: string | null;
  version_number: number;
  run_id: string;
  title: string;
  summary: string;
  toc_json: string;
  body_r2_key: string;
  materials_r2_prefix: string | null;
  content_sha256: string;
  data_as_of: string;
  published_at: string;
  current_publication_id?: string | null;
};

function parseToc(raw: string): TocEntry[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TocEntry[]) : [];
  } catch {
    return [];
  }
}

function rowToSummary(row: PublicationRow): ResearchPublicationSummary {
  return {
    publicationId: row.publication_id,
    subjectKey: row.subject_key,
    skillId: row.skill_id,
    ticker: row.ticker,
    accessionNumber: row.accession_number,
    versionNumber: row.version_number,
    runId: row.run_id,
    title: row.title,
    summary: row.summary,
    toc: parseToc(row.toc_json),
    dataAsOf: row.data_as_of,
    publishedAt: row.published_at,
    isCurrent: row.current_publication_id === row.publication_id,
  };
}

function checkedDrivers(raw: unknown, ticker: string, dataAsOf: string, reportSha256: string): ValuationDrivers | undefined {
  const parsed = valuationDriversSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const value = parsed.data;
  return value.ticker === ticker && value.dataAsOf === dataAsOf && value.reportSha256 === reportSha256 ? value : undefined;
}

const driversKey = (prefix: string) => `${prefix}/valuation-drivers.json`;

async function readDrivers(bucket: AnalysisEnv["SEC_FILINGS"], row: PublicationRow, body: string): Promise<ValuationDrivers | undefined> {
  const prefix = row.materials_r2_prefix;
  if (row.skill_id !== "business" || !prefix || !row.body_r2_key.endsWith(`/${row.publication_id}.md`)) return;
  const base = row.body_r2_key.slice(0, -3) + "/";
  if (!prefix.startsWith(base) || !/^[a-f0-9]{64}$/.test(prefix.slice(base.length))) return;
  try {
    const json = await (await bucket.get(driversKey(prefix)))?.text();
    if (!json || await sha256(json) !== prefix.slice(base.length) || await sha256(body) !== row.content_sha256) return;
    return checkedDrivers(JSON.parse(json), row.ticker, row.data_as_of, row.content_sha256);
  } catch {
    // Preserve access to the published prose even if the optional valuation document is unavailable.
    return undefined;
  }
}

/**
 * Validates Markdown, writes immutable body to R2 FIRST, verifies existence,
 * then atomically inserts the version row, CAS-switches `research_current_publications`,
 * and appends `research.published` to `pipeline_outbox`. Failures never overwrite prior live reports.
 */
export async function publishMarkdownReport(
  env: Pick<AnalysisEnv, "DB" | "SEC_FILINGS">,
  input: {
    subjectKey: string;
    skillId: ResearchSkillId;
    ticker: string;
    accessionNumber: string | null;
    runId: string;
    rawMarkdown: string;
    reportIssue?: (markdown: string) => string | null;
    beforeCommit?: () => boolean;
    dataAsOf: string;
    valuationDrivers?: ValuationDrivers;
    valuation?: ReviewedModel;
    materialsR2Prefix?: string | null;
    publishedAt?: string;
    expectedCurrentPublicationId?: string | null;
    runSettlement?: {
      executionMs: number;
      progressSummary?: string;
    };
  },
): Promise<{ ok: true; publication: ResearchPublicationDetail } | { ok: false; reason: string }> {
  if (!isResearchReportSkillId(input.skillId)) return { ok: false, reason: "新闻调研结果仅保存在研究任务中。" };
  if (!env.DB) return { ok: false, reason: "D1 database unavailable" };
  const validation = validateMarkdownReport(input.rawMarkdown, input.skillId);
  if (!validation.ok) return validation;
  const issue = input.reportIssue?.(validation.markdown);
  if (issue) return { ok: false, reason: `报告未通过技能检查，保留已发布版本。${issue}` };

  const db = env.DB;
  const publishedAt = input.publishedAt ?? new Date().toISOString();
  const contentSha256 = await sha256(validation.markdown);
  let valuationDrivers: ValuationDrivers | undefined;
  if (input.valuationDrivers !== undefined) {
    valuationDrivers = checkedDrivers(input.valuationDrivers, input.ticker, input.dataAsOf, contentSha256);
    if (input.skillId !== "business" || !valuationDrivers) {
      return { ok: false, reason: "估值假设格式错误或与业务报告版本不符，保留已发布版本。" };
    }
  }

  const model = input.valuation;
  if (input.skillId === "valuation" || model !== undefined) {
    if (
      input.skillId !== "valuation" ||
      input.accessionNumber !== null ||
      !model ||
      !(await isReviewedModel(model, {
        ticker: input.ticker,
        subjectKey: input.subjectKey,
        dataAsOf: input.dataAsOf,
        body: validation.markdown,
      }))
    ) {
      return { ok: false, reason: "估值草稿、计算结果或独立审查不匹配，保留上版。" };
    }
  }

  const verRow = await db
    .prepare("SELECT COALESCE(MAX(version_number), 0) AS max_ver FROM research_publications WHERE subject_key = ?")
    .bind(input.subjectKey)
    .first<{ max_ver: number }>();

  const existingCurrent = await db
    .prepare(
      `SELECT c.publication_id, p.data_as_of
       FROM research_current_publications c
       LEFT JOIN research_publications p ON p.publication_id = c.publication_id
       WHERE c.subject_key = ? LIMIT 1`,
    )
    .bind(input.subjectKey)
    .first<{ publication_id: string; data_as_of: string | null }>()
    .catch(() => null);
  if (
    input.expectedCurrentPublicationId !== undefined
    && (existingCurrent?.publication_id ?? null) !== (input.expectedCurrentPublicationId ?? null)
  ) {
    return { ok: false, reason: "研究期间已有更新版本发布，保留新版，请按新基线重跑。" };
  }
  if (existingCurrent?.data_as_of && input.dataAsOf && existingCurrent.data_as_of > input.dataAsOf) {
    return { ok: false, reason: "当前已发布版本的资料时点更新，拒绝使用旧时点报告覆盖新版。" };
  }
  const versionNumber = Number(verRow?.max_ver ?? 0) + 1;
  const publicationId = `pub_${input.skillId}_${input.ticker}_${versionNumber}_${crypto.randomUUID().slice(0, 8)}`;
  const bodyR2Key = `research-v2/publications/${input.subjectKey.replace(/[^a-zA-Z0-9._:-]/g, "_")}/${publicationId}.md`;

  // Step 1: Verify both immutable objects before the D1 visibility switch. Bind the JSON digest to this version.
  let materialsPrefix = input.materialsR2Prefix ?? null;
  try {
    if (valuationDrivers) {
      const json = JSON.stringify(valuationDrivers);
      materialsPrefix = `${bodyR2Key.slice(0, -3)}/${await sha256(json)}`;
      const key = driversKey(materialsPrefix);
      await env.SEC_FILINGS.put(key, json, { httpMetadata: { contentType: "application/json; charset=utf-8" } });
      if (await (await env.SEC_FILINGS.get(key))?.text() !== json) {
        return { ok: false, reason: "R2 估值假设写入校验失败，未切换线上发布版本。" };
      }
    }
    if (model) {
      const json = await encodeModel(model, publicationId, contentSha256);
      materialsPrefix = bodyR2Key.slice(0, -3) + "/" + await sha256(json);
      const key = materialsPrefix + "/valuation.json";
      await env.SEC_FILINGS.put(key, json, {httpMetadata:{contentType:"application/json; charset=utf-8"}});
      if (await (await env.SEC_FILINGS.get(key))?.text() !== json)
        return {ok:false,reason:"估值模型写入校验失败，保留上版。"};
    }
    await env.SEC_FILINGS.put(bodyR2Key, validation.markdown, {
      httpMetadata: { contentType: "text/markdown; charset=utf-8" },
    });
    if (await (await env.SEC_FILINGS.get(bodyR2Key))?.text() !== validation.markdown) {
      return { ok: false, reason: "R2 正文写入校验失败，未切换线上发布版本。" };
    }
  } catch {
    return { ok: false, reason: "R2 报告资料读写失败，未切换线上发布版本。" };
  }

  // Step 2: Atomic D1 commit + CAS current-pointer switch + outbox notification (+ optional run settlement).
  if (input.beforeCommit && !input.beforeCommit()) {
    return { ok: false, reason: "发布前任务已取消，保留上版。" };
  }

  const settleRun = input.runSettlement;
  const hasBaselineCas = input.expectedCurrentPublicationId !== undefined;
  const outboxGuard = settleRun
    ? { sql: "EXISTS (SELECT 1 FROM research_publications WHERE publication_id = ?)", binds: [publicationId] }
    : undefined;
  const summaryText = settleRun?.progressSummary ?? `研究完成并已发布：《${validation.title}》（v${versionNumber}）`;

  const statements: D1PreparedStatement[] = [
    settleRun
      ? db
          .prepare(
            `INSERT INTO research_publications (
              publication_id, subject_key, skill_id, ticker, accession_number, version_number,
              run_id, title, summary, toc_json, body_r2_key, materials_r2_prefix,
              content_sha256, data_as_of, published_at
            )
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            FROM research_runs
            WHERE run_id = ? AND skill_id = ? AND subject_key = ? AND ticker = ?
              AND status IN ('planning', 'running', 'writing')
              AND NOT EXISTS (SELECT 1 FROM research_publications WHERE run_id = ?)
              AND COALESCE(
                (SELECT p.data_as_of FROM research_current_publications c
                 JOIN research_publications p ON p.publication_id = c.publication_id
                 WHERE c.subject_key = ?),
                ''
              ) <= ?`
              + (hasBaselineCas
                ? ` AND COALESCE((SELECT publication_id FROM research_current_publications WHERE subject_key = ?), '') = COALESCE(?, '')`
                : ""),
          )
          .bind(
            publicationId,
            input.subjectKey,
            input.skillId,
            input.ticker,
            input.accessionNumber,
            versionNumber,
            input.runId,
            validation.title,
            validation.summary,
            JSON.stringify(validation.toc),
            bodyR2Key,
            materialsPrefix,
            contentSha256,
            input.dataAsOf,
            publishedAt,
            input.runId,
            input.skillId,
            input.subjectKey,
            input.ticker,
            input.runId,
            input.subjectKey,
            input.dataAsOf,
            ...(hasBaselineCas ? [input.subjectKey, input.expectedCurrentPublicationId ?? null] : []),
          )
      : db
          .prepare(
            `INSERT INTO research_publications (
              publication_id, subject_key, skill_id, ticker, accession_number, version_number,
              run_id, title, summary, toc_json, body_r2_key, materials_r2_prefix,
              content_sha256, data_as_of, published_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            publicationId,
            input.subjectKey,
            input.skillId,
            input.ticker,
            input.accessionNumber,
            versionNumber,
            input.runId,
            validation.title,
            validation.summary,
            JSON.stringify(validation.toc),
            bodyR2Key,
            materialsPrefix,
            contentSha256,
            input.dataAsOf,
            publishedAt,
          ),
    ...(model ? [lineageInsert(db, model, publicationId, input.runId, Boolean(settleRun))] : []),
    settleRun
      ? db
          .prepare(
            `INSERT INTO research_current_publications (
              subject_key, skill_id, ticker, accession_number, publication_id,
              version_number, published_at, updated_at
            )
            SELECT ?, ?, ?, ?, ?, ?, ?, ?
            WHERE EXISTS (SELECT 1 FROM research_publications WHERE publication_id = ?)
            ON CONFLICT(subject_key) DO UPDATE SET
              publication_id = excluded.publication_id,
              version_number = excluded.version_number,
              published_at = excluded.published_at,
              updated_at = excluded.updated_at
            WHERE excluded.version_number > research_current_publications.version_number`,
          )
          .bind(
            input.subjectKey,
            input.skillId,
            input.ticker,
            input.accessionNumber,
            publicationId,
            versionNumber,
            publishedAt,
            publishedAt,
            publicationId,
          )
      : db
          .prepare(
            `INSERT INTO research_current_publications (
              subject_key, skill_id, ticker, accession_number, publication_id,
              version_number, published_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(subject_key) DO UPDATE SET
              publication_id = excluded.publication_id,
              version_number = excluded.version_number,
              published_at = excluded.published_at,
              updated_at = excluded.updated_at
            WHERE excluded.version_number > research_current_publications.version_number`,
          )
          .bind(
            input.subjectKey,
            input.skillId,
            input.ticker,
            input.accessionNumber,
            publicationId,
            versionNumber,
            publishedAt,
            publishedAt,
          ),
    // Request scoring for this exact Markdown edition. It can be retried without replaying research.published.
    ...(input.skillId === "earnings" && input.accessionNumber
      ? [
          outboxStatement(
            db,
            {
              type: "earnings.card.requested",
              ticker: input.ticker,
              detail: { publicationId, contentSha256 },
            },
            publishedAt,
            outboxGuard,
          ),
        ]
      : []),
    outboxStatement(
      db,
      {
        type: "research.published",
        ticker: input.ticker,
        detail: {
          publicationId,
          skillId: input.skillId,
          accession: input.accessionNumber ?? undefined,
          subjectKey: input.subjectKey,
          versionNumber,
        },
      },
      publishedAt,
      outboxGuard,
    ),
    ...(settleRun
      ? [
          db
            .prepare(
              `UPDATE research_runs
               SET status = 'completed',
                   publication_id = ?,
                   progress_summary = ?,
                   execution_ms = ?,
                   completed_at = ?,
                   updated_at = ?,
                   error_message = NULL
               WHERE run_id = ?
                 AND status IN ('planning', 'running', 'writing')
                 AND EXISTS (SELECT 1 FROM research_publications WHERE publication_id = ?)`,
            )
            .bind(
              publicationId,
              summaryText.slice(0, 1000),
              Math.max(0, Math.round(settleRun.executionMs)),
              publishedAt,
              publishedAt,
              input.runId,
              publicationId,
            ),
        ]
      : []),
  ];

  await db.batch(statements).catch(error => {
    if (model && String(error).includes("valuation inputs changed"))
      throw new Error("估值期间已有更新的财务、业务或估值版本，保留上版，请按新资料复核。");
    throw error;
  });

  if (settleRun) {
    const committed = await db
      .prepare("SELECT publication_id FROM research_publications WHERE publication_id = ? AND run_id = ? LIMIT 1")
      .bind(publicationId, input.runId)
      .first<{ publication_id: string }>();
    if (!committed) {
      return { ok: false, reason: "发布前任务已取消或已终结，保留上版。" };
    }
  }

  return {
    ok: true,
    publication: {
      publicationId,
      subjectKey: input.subjectKey,
      skillId: input.skillId,
      ticker: input.ticker,
      accessionNumber: input.accessionNumber,
      versionNumber,
      runId: input.runId,
      title: validation.title,
      summary: validation.summary,
      toc: validation.toc,
      dataAsOf: input.dataAsOf,
      publishedAt,
      isCurrent: true,
      bodyMarkdown: validation.markdown,
      ...(valuationDrivers ? { valuationDrivers } : {}),
      ...(model ? { valuation: model } : {}),
      contentSha256,
      availableVersions: [
        {
          publicationId,
          versionNumber,
          title: validation.title,
          publishedAt,
          dataAsOf: input.dataAsOf,
          runId: input.runId,
          isCurrent: true,
        },
      ],
      aiDisclaimer: AI_RESEARCH_DISCLAIMER,
    },
  };
}

export async function earningsPublicationAt(db: D1Database, ticker: string, cutoff: number) {
  const row = await db.prepare(`
    SELECT p.*, e.current_publication_id
    FROM research_earnings_editions e JOIN research_publications p ON p.publication_id=e.publication_id
    WHERE e.ticker=? AND julianday(e.published_at)<=julianday(?)
    ORDER BY e.filing_rank LIMIT 1
  `).bind(ticker.trim().toUpperCase(), new Date(cutoff).toISOString()).first<PublicationRow>();
  return row ? rowToSummary(row) : undefined;
}

export async function listPublishedResearch(
  db: D1Database,
  filter: {
    skillId?: ResearchSkillId;
    ticker?: string;
    accessionNumber?: string;
    includeVersions?: boolean;
    limit?: number;
  } = {},
): Promise<ResearchPublicationSummary[]> {
  const clauses: string[] = ["p.skill_id <> 'news'"];
  const binds: unknown[] = [];
  if (!filter.includeVersions) {
    clauses.push("c.publication_id = p.publication_id");
  }
  if (filter.skillId) { clauses.push("p.skill_id = ?"); binds.push(filter.skillId); }
  if (filter.ticker) { clauses.push("p.ticker = ?"); binds.push(filter.ticker.trim().toUpperCase()); }
  if (filter.accessionNumber) { clauses.push("p.accession_number = ?"); binds.push(filter.accessionNumber); }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const limit = Math.min(100, Math.max(1, Math.trunc(filter.limit ?? 50)));
  binds.push(limit);

  const res = await db
    .prepare(
      `SELECT p.*, c.publication_id AS current_publication_id
       FROM research_publications p
       LEFT JOIN research_current_publications c ON c.subject_key = p.subject_key
       ${where}
       ORDER BY p.published_at DESC, p.version_number DESC, p.publication_id DESC
       LIMIT ?`,
    )
    .bind(...binds)
    .all<PublicationRow>();
  const cards = await earningsCards(db, res.results.filter(row => row.skill_id === "earnings").map(row => row.publication_id));
  return res.results.map(row => {
    const summary = rowToSummary(row);
    const card = cards.get(row.publication_id);
    return card ? { ...summary, reportCard: card } : summary;
  });
}

export async function readPublishedResearch(
  env: Pick<AnalysisEnv, "DB" | "SEC_FILINGS">,
  idOrSubjectKey: string,
  versionNumber?: number,
): Promise<ResearchPublicationDetail | null> {
  return loadPublication(env, idOrSubjectKey, versionNumber, "detail");
}

function valuationSection(entry: Pick<TocEntry, "title" | "level">): boolean {
  return entry.level === 2 && entry.title.includes("估值假设与验证信号");
}

async function loadPublication(
  env: Pick<AnalysisEnv, "DB" | "SEC_FILINGS">,
  idOrSubjectKey: string,
  versionNumber: number | undefined,
  requested: "detail" | number | undefined,
): Promise<ResearchPublicationDetail | null> {
  if (!env.DB) return null;
  const db = env.DB;
  let row: PublicationRow | null = null;
  if (versionNumber !== undefined && Number.isInteger(versionNumber) && versionNumber > 0) {
    row = await db
      .prepare(
        `SELECT p.*, c.publication_id AS current_publication_id
         FROM research_publications p
         LEFT JOIN research_current_publications c ON c.subject_key = p.subject_key
         WHERE (p.publication_id = ? OR p.subject_key = ?) AND p.version_number = ?
         LIMIT 1`,
      )
      .bind(idOrSubjectKey, idOrSubjectKey, versionNumber)
      .first<PublicationRow>();
    if (!row) {
      const base = await db
        .prepare("SELECT subject_key FROM research_publications WHERE publication_id = ? LIMIT 1")
        .bind(idOrSubjectKey)
        .first<{ subject_key: string }>();
      if (base) {
        row = await db
          .prepare(
            `SELECT p.*, c.publication_id AS current_publication_id
             FROM research_publications p
             LEFT JOIN research_current_publications c ON c.subject_key = p.subject_key
             WHERE p.subject_key = ? AND p.version_number = ?
             LIMIT 1`,
          )
          .bind(base.subject_key, versionNumber)
          .first<PublicationRow>();
      }
    }
  } else {
    row = await db
      .prepare(
        `SELECT p.*, c.publication_id AS current_publication_id
         FROM research_publications p
         LEFT JOIN research_current_publications c ON c.subject_key = p.subject_key
         WHERE p.publication_id = ?
         LIMIT 1`,
      )
      .bind(idOrSubjectKey)
      .first<PublicationRow>();
    if (!row) {
      row = await db
        .prepare(
          `SELECT p.*, c.publication_id AS current_publication_id
           FROM research_current_publications c
           JOIN research_publications p ON p.publication_id = c.publication_id
           WHERE c.subject_key = ?
           LIMIT 1`,
        )
        .bind(idOrSubjectKey)
        .first<PublicationRow>();
    }
  }
  if (!row || !isResearchReportSkillId(row.skill_id)) return null;

  const [bodyObj, versionsRes] = await Promise.all([
    env.SEC_FILINGS.get(row.body_r2_key),
    db
      .prepare(
        `SELECT p.publication_id, p.version_number, p.title, p.published_at, p.data_as_of, p.run_id,
                CASE WHEN c.publication_id = p.publication_id THEN 1 ELSE 0 END AS is_current
         FROM research_publications p
         LEFT JOIN research_current_publications c ON c.subject_key = p.subject_key
         WHERE p.subject_key = ? AND p.skill_id <> 'news'
         ORDER BY p.version_number DESC
         LIMIT 30`,
      )
      .bind(row.subject_key)
      .all<{
        publication_id: string;
        version_number: number;
        title: string;
        published_at: string;
        data_as_of: string;
        run_id: string;
        is_current: number;
      }>(),
  ]);
  const bodyMarkdown = bodyObj ? await bodyObj.text() : "";
  if (!bodyMarkdown) return null;

  const availableVersions: ResearchPublicationVersionInfo[] = versionsRes.results.map((v) => ({
    publicationId: v.publication_id,
    versionNumber: v.version_number,
    title: v.title,
    publishedAt: v.published_at,
    dataAsOf: v.data_as_of,
    runId: v.run_id,
    isCurrent: v.is_current === 1,
  }));

  const summary = rowToSummary(row);
  if (requested === "detail" && row.skill_id === "earnings") {
    const card = (await earningsCards(db, [row.publication_id])).get(row.publication_id);
    if (card) summary.reportCard = card;
  }
  let valuation: ReviewedModel | null = null;
  if (row.skill_id === "valuation") {
    const base = row.body_r2_key.slice(0, -3) + "/";
    const prefix = row.materials_r2_prefix;
    if (!prefix?.startsWith(base) || !row.body_r2_key.endsWith("/" + row.publication_id + ".md")) return null;
    const digest = prefix.slice(base.length);
    if (!/^[a-f0-9]{64}$/.test(digest)) return null;
    const json = await (await env.SEC_FILINGS.get(prefix + "/valuation.json"))?.text();
    if (!json || (await sha256(json)) !== digest) return null;
    valuation = await decodeModel(json, row.publication_id, row.content_sha256, {
      ticker: row.ticker,
      subjectKey: row.subject_key,
      dataAsOf: row.data_as_of,
      body: bodyMarkdown,
    });
    if (!valuation) return null;
  }
  const sections = summary.toc.filter(valuationSection);
  const includeDrivers = sections.length === 1 && (requested === "detail" || sections[0]?.index === requested);
  const valuationDrivers = includeDrivers ? await readDrivers(env.SEC_FILINGS, row, bodyMarkdown) : undefined;
  return {
    ...summary,
    ...(valuation ? { valuation } : {}),
    ...(valuationDrivers ? { valuationDrivers } : {}),
    bodyMarkdown,
    contentSha256: row.content_sha256,
    availableVersions,
    aiDisclaimer: AI_RESEARCH_DISCLAIMER,
  };
}

export async function readPublishedResearchSection(
  env: Pick<AnalysisEnv, "DB" | "SEC_FILINGS">,
  idOrSubjectKey: string,
  sectionIndex?: number,
): Promise<
  | {
      mode: "full" | "outline";
      publication: ResearchPublicationSummary;
      bodyMarkdown?: string;
      aiDisclaimer: string;
    }
  | {
      mode: "section";
      publication: ResearchPublicationSummary;
      sectionIndex: number;
      sectionTitle: string;
      sectionMarkdown: string;
      valuationDrivers?: ValuationDrivers;
      aiDisclaimer: string;
    }
  | null
> {
  const detail = await loadPublication(env, idOrSubjectKey, undefined, sectionIndex);
  if (!detail) return null;
  const summary: ResearchPublicationSummary = {
    publicationId: detail.publicationId,
    subjectKey: detail.subjectKey,
    skillId: detail.skillId,
    ticker: detail.ticker,
    accessionNumber: detail.accessionNumber,
    versionNumber: detail.versionNumber,
    runId: detail.runId,
    title: detail.title,
    summary: detail.summary,
    toc: detail.toc,
    dataAsOf: detail.dataAsOf,
    publishedAt: detail.publishedAt,
    isCurrent: detail.isCurrent,
  };
  if (sectionIndex !== undefined && Number.isInteger(sectionIndex) && sectionIndex > 0) {
    const sec = extractMarkdownSection(detail.bodyMarkdown, sectionIndex);
    if (!sec) {
      return { mode: "outline", publication: summary, aiDisclaimer: AI_RESEARCH_DISCLAIMER };
    }
    return {
      mode: "section",
      publication: summary,
      sectionIndex,
      sectionTitle: sec.title,
      sectionMarkdown: sec.content.slice(0, 12_000),
      ...(detail.valuationDrivers && valuationSection(sec) ? { valuationDrivers: detail.valuationDrivers } : {}),
      aiDisclaimer: AI_RESEARCH_DISCLAIMER,
    };
  }
  if (detail.bodyMarkdown.length <= 8_000) {
    return {
      mode: "full",
      publication: summary,
      bodyMarkdown: detail.bodyMarkdown,
      aiDisclaimer: AI_RESEARCH_DISCLAIMER,
    };
  }
  return { mode: "outline", publication: summary, aiDisclaimer: AI_RESEARCH_DISCLAIMER };
}
