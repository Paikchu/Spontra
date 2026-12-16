import type { MaterialRef, MaterialSnapshot, MaterialState } from "../../../foundation/filing-material/contract.ts";
import type { ResearchMemoryItem } from "../../../foundation/publishing/artifact-contract.ts";
import { type HtmlNode, nodeText, parseHtml } from "../../../foundation/publishing/artifact-runtime/html.ts";
import { readArtifactVersion, type ArtifactStoreEnv } from "../../../foundation/publishing/artifact/store.ts";
import { arithmeticUnit } from "../../../lib/computed-units.ts";
import { sha256 } from "../../../lib/sha256.ts";
import { displayUnit, formatAmount } from "./bound-figures.ts";
import type { SecFiling } from "./sec/sec.ts";

export type HistoryJudgment = Omit<ResearchMemoryItem, "falsifier"> & {
  falsifier: string | null;
  source: "watch" | "memory" | "report";
  periodEnd: string | null;
  ref: string;
};
export type HistoryPeriod = { periodEnd: string; form: string; ref: MaterialRef; disclosedAt: string };
export type FilingHistory = {
  asOf: string;
  periodEnd: string | null;
  materials: MaterialRef[];
  periods: HistoryPeriod[];
  judgments: HistoryJudgment[];
  warnings: string[];
};
export type HistoryMemoryRow = {
  memoryId?: string;
  memoryType: string;
  topicKey: string;
  statement: string;
  confidence: string;
  firstSeenPeriod: string;
  lastConfirmedPeriod: string;
  horizon: string | null;
  nextTest: string | null;
  falsifier: string | null;
  duePeriod: string | null;
  status: string;
};
type Ready = Extract<MaterialState, { status: "ready" }>;
const annualOrQuarterly = /^(?:10-Q|10-K|20-F|40-F)(?:\/A)?$/i;
const currentReport = /^(?:8-K|6-K)(?:\/A)?$/i;
export const dateOnly = (s: string | undefined | null): s is string =>
  !!s && /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
function instant(value?: string) {
  if (
    !value ||
    !dateOnly(value.slice(0, 10)) ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
  )
    return null;
  return Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}
const sameIssuer = (a: string, b: string) => !a || !b || a.replace(/^0+/, "") === b.replace(/^0+/, "");
export function disclosureCutoff(filing: SecFiling) {
  const date = filing.filingDate.slice(0, 10);
  if (!dateOnly(date)) throw Error("Cannot freeze history without a valid filing date.");
  return instant(filing.acceptedAt) ?? date + "T00:00:00.000Z";
}

/** With no precise acceptance timestamp, do not backdate another same-day release. */
export function earlierHistoryMaterial(state: MaterialState, filing: SecFiling): state is Ready {
  if (
    state.status !== "ready" ||
    state.filing.ticker !== filing.ticker ||
    state.ref.ticker !== filing.ticker ||
    !sameIssuer(state.filing.cik, filing.cik) ||
    !state.ref.version ||
    state.ref.accession !== state.filing.accession ||
    !state.ref.accession ||
    state.ref.accession === filing.accessionNumber
  )
    return false;
  const day = state.filing.filedAt.slice(0, 10);
  const accepted = instant(state.filing.acceptedAt);
  if (!dateOnly(day) || day > filing.filingDate.slice(0, 10)) return false;
  if (state.filing.acceptedAt && !accepted && !dateOnly(state.filing.acceptedAt)) return false;
  const latestDay = accepted ? day : (state.filing.acceptedAt ?? day);
  if (day === filing.filingDate.slice(0, 10) && !(accepted && instant(filing.acceptedAt))) return false;
  return (accepted ?? latestDay + "T23:59:59.999Z") < disclosureCutoff(filing);
}

/** Releases must be dated from their contents. A current report's cover date is an event date. */
export function priorPeriods(
  prior: readonly Ready[],
  periodEnd: string | null,
  releases: ReadonlyMap<string, string>,
): HistoryPeriod[] {
  if (!dateOnly(periodEnd)) return [];
  const candidates: HistoryPeriod[] = [];
  for (const { filing, ref } of prior) {
    const end = annualOrQuarterly.test(filing.form)
      ? filing.reportDate
      : currentReport.test(filing.form)
        ? releases.get(ref.accession)
        : null;
    if (!dateOnly(end) || end >= periodEnd || end > filing.filedAt.slice(0, 10)) continue;
    candidates.push({
      periodEnd: end,
      form: filing.form,
      ref,
      disclosedAt: instant(filing.acceptedAt) ?? filing.filedAt.slice(0, 10),
    });
  }
  // A partial amendment cannot silently replace a complete financial statement.
  const rank = (p: HistoryPeriod) => Number(currentReport.test(p.form)) * 2 + Number(p.form.endsWith("/A"));
  candidates.sort(
    (a, b) =>
      b.periodEnd.localeCompare(a.periodEnd) ||
      rank(a) - rank(b) ||
      b.disclosedAt.localeCompare(a.disclosedAt) ||
      a.ref.accession.localeCompare(b.ref.accession),
  );
  const selected: HistoryPeriod[] = [];
  for (const candidate of candidates) {
    if (selected.some((p) => p.periodEnd === candidate.periodEnd || p.ref.accession === candidate.ref.accession)) continue;
    selected.push(candidate);
    if (selected.length === 4) break;
  }
  return selected;
}

type PublishedReport = {
  artifactId: string;
  version: number;
  hash: string;
  subject: string;
  periodEnd: string;
  accession: string;
};
type PriorWatch = { ref: string; accession: string; version: number; hash: string; items: { id: string; text: string }[] };

function watchRows(html: string) {
  const out: string[] = [];
  const collect = (nodes: HtmlNode[]) => {
    let term = "";
    for (const n of nodes) {
      if (n.type !== "element") continue;
      if (n.tag === "dt") {
        term = nodeText(n.children).trim();
        continue;
      }
      if (["dd", "li", "p", "tr"].includes(n.tag)) {
        const text = nodeText(n.children).replace(/\s+/g, " ").trim();
        if (text) out.push(n.tag === "dd" && term ? term + " — " + text : text);
      } else collect(n.children);
    }
  };
  const nodes = parseHtml(html).nodes;
  collect(nodes);
  if (!out.length && nodeText(nodes).trim()) out.push(nodeText(nodes).trim());
  return out.slice(0, 10).map((text, i) => ({ id: "watch-" + (i + 1), text: text.slice(0, 900) }));
}

/** Pick the edition actually published at cutoff. Ordering by today's head would leak later revisions. */
export async function readPriorJudgments(env: ArtifactStoreEnv, filing: SecFiling, periodEnd: string | null, cutoff: string) {
  const judgments: HistoryJudgment[] = [];
  const warnings: string[] = [];
  let watch: PriorWatch | null = null;
  if (!env.DB || !dateOnly(periodEnd)) return { watch, judgments, warnings };
  const rows = await env.DB.prepare(
    `WITH editions AS (
    SELECT a.artifact_id AS artifactId,a.subject,v.version,v.hash,
      CASE WHEN a.subject LIKE 'earnings:%' THEN substr(a.subject,10,10)
        WHEN f.form IN ('8-K','6-K') THEN json_extract(t.payload,'$.periodEnd')
        ELSE substr(f.report_date,1,10) END AS periodEnd,
      COALESCE(f.accession_number,a.subject) AS accession,
      COALESCE((SELECT MIN(julianday(c.created_at)) FROM analysis_artifact_checks c WHERE c.artifact_id=v.artifact_id
        AND c.version=v.version AND c.stage='publication' AND json_extract(c.result,'$.hash')=v.hash),
        CASE WHEN a.published_version=v.version AND a.published_hash=v.hash THEN julianday(a.published_at) END) AS published
    FROM analysis_artifacts a JOIN analysis_artifact_versions v ON v.artifact_id=a.artifact_id
    LEFT JOIN sec_filings f ON f.ticker=a.ticker AND a.subject=f.accession_number
      AND f.form IN ('10-Q','10-K','20-F','40-F','8-K','6-K') AND f.filing_date<?
    LEFT JOIN sec_cache t ON t.cache_key='report-topic:v1:'||a.ticker||':earnings:'||a.subject
      AND json_extract(t.payload,'$.canonicalAccession')=a.subject AND json_extract(t.payload,'$.topicKind')='earnings'
    WHERE a.kind='filing-report' AND a.ticker=? AND a.subject<>? AND v.status IN ('published','superseded')
      AND julianday(v.created_at)<julianday(?)
      AND ((a.subject LIKE 'earnings:%' AND length(a.subject)=19) OR f.accession_number IS NOT NULL)
    ), ranked AS (
      SELECT *,ROW_NUMBER() OVER(PARTITION BY periodEnd ORDER BY published DESC,version DESC,artifactId) AS pos
      FROM editions WHERE periodEnd<? AND published<julianday(?)
    ) SELECT * FROM ranked WHERE pos=1 ORDER BY periodEnd DESC LIMIT 4`,
  )
    .bind(filing.filingDate, filing.ticker, filing.accessionNumber, cutoff, periodEnd, cutoff)
    .all<PublishedReport>();
  for (const row of rows.results) {
    if (!dateOnly(row.periodEnd) || row.periodEnd >= periodEnd) continue;
    const stored = await readArtifactVersion(env, row.artifactId, row.version).catch(() => null);
    const doc = stored?.document;
    if (
      !stored ||
      !doc ||
      doc.kind !== "filing-report" ||
      doc.ticker !== filing.ticker ||
      doc.version !== row.version ||
      doc.subject !== row.subject ||
      stored.hash !== row.hash ||
      (await sha256(stored.html + "\n" + stored.css)) !== row.hash
    ) {
      warnings.push("Missing or mismatched published report for " + row.periodEnd);
      continue;
    }
    const watchBlock = doc.blocks.find((b) => b.id === "what-to-watch");
    const items = watchBlock ? watchRows(watchBlock.html) : [];
    if (!watch && items.length)
      watch = { ref: "prior-watch-" + row.hash, accession: row.accession, version: row.version, hash: row.hash, items };
    const structured = (Array.isArray(doc.researchMemory) ? doc.researchMemory : []).filter(
      (item) =>
        [item?.id, item?.statement, item?.test, item?.falsifier].every((s) => typeof s === "string" && s.trim()) &&
        Array.isArray(item.refs) &&
        item.refs.length &&
        item.refs.every((ref) => typeof ref === "string" && ref.trim()),
    );
    const ref = (structured.length ? "prior-report-" : "prior-watch-") + row.hash;
    if (structured.length) {
      for (const item of structured.slice(0, 4))
        judgments.push({
          ...item,
          id: row.periodEnd + "-" + row.hash.slice(0, 12) + "-" + item.id,
          source: "report",
          periodEnd: row.periodEnd,
          ref,
        });
    } else {
      const summary = doc.blocks.find((b) => b.id === "summary");
      const thesis = summary
        ? nodeText(parseHtml(summary.html).nodes)
            .split("\n")
            .filter((s) => s.trim())
            .slice(0, 2)
            .join(" ")
            .slice(0, 600)
        : doc.title;
      for (const item of items.slice(0, 3))
        judgments.push({
          id: row.periodEnd + "-" + row.hash.slice(0, 12) + "-" + item.id,
          source: "watch",
          periodEnd: row.periodEnd,
          ref,
          refs: [ref],
          statement: thesis || item.text,
          test: item.text,
          falsifier: null,
          duePeriod: null,
        });
    }
  }
  return { watch, judgments, warnings };
}

export function memoryPeriod(raw: string) {
  const end = raw.split(":").find(dateOnly);
  return end ?? null;
}
export function priorMemory(items: readonly HistoryMemoryRow[], periodEnd: string | null): HistoryJudgment[] {
  if (!periodEnd) return [];
  return items.flatMap((item): HistoryJudgment[] => {
    const end = memoryPeriod(item.lastConfirmedPeriod);
    if (!end || end >= periodEnd || !item.nextTest?.trim() || !item.statement?.trim() || !item.memoryId) return [];
    return [
      {
        id: "memory-" + item.memoryId,
        source: "memory",
        periodEnd: end,
        ref: item.memoryId,
        refs: [item.memoryId],
        statement: item.statement,
        test: item.nextTest,
        falsifier: item.falsifier,
        duePeriod: item.duePeriod,
      },
    ];
  });
}

export type HistoryPoint = { ref: string; accession: string; end: string; valueBase: number; display: string };
export type HistorySeries = {
  concept: string;
  label: string;
  dimensions: string;
  months: number;
  unit: string;
  points: HistoryPoint[];
  conflicts?: string[];
  priorOnly?: true;
};

/** A timeline of comparable tagged observations. Cumulative/annual numbers
 * stay in their own series. Conflicting restatements require reading the sources. */
export function buildHistorySeries(snapshots: readonly MaterialSnapshot[], currentPeriodEnd?: string | null): HistorySeries[] {
  const current = snapshots[0];
  if (!current) return [];
  const end = currentPeriodEnd === undefined ? current.filing.reportDate : currentPeriodEnd;
  if (!dateOnly(end)) return [];
  const groups = new Map<string, { series: HistorySeries; periods: Map<string, HistoryPoint | null> }>();
  const seenRefs = new Set<string>();
  for (const m of snapshots) {
    if (
      m.filing.ticker !== current.filing.ticker ||
      m.ref.ticker !== current.ref.ticker ||
      !sameIssuer(m.filing.cik, current.filing.cik)
    )
      continue;
    for (const f of m.facts) {
      // The workspace assigns a shared ref to its first occurrence.
      if (seenRefs.has(f.factId)) continue;
      seenRefs.add(f.factId);
      if (
        !f.tagged ||
        !f.concept ||
        !f.factId ||
        !dateOnly(f.periodEnd) ||
        f.periodEnd > end ||
        f.periodMonths === null ||
        ![0, 3, 6, 9, 12].includes(f.periodMonths)
      )
        continue;
      let unit;
      try {
        unit = arithmeticUnit(f.unit);
      } catch {
        continue;
      }
      const valueBase = f.value * unit.scale;
      if (!Number.isFinite(valueBase)) continue;
      const dimensions = f.dimensions.split(";").filter(Boolean).sort().join(";");
      const key = JSON.stringify([f.concept, dimensions, unit.baseUnit, unit.ratioEvidence, f.periodMonths]);
      let group = groups.get(key);
      if (!group) {
        const series: HistorySeries = {
          concept: f.concept,
          label: f.label,
          dimensions,
          months: f.periodMonths,
          unit: unit.baseUnit,
          points: [],
        };
        group = { series, periods: new Map() };
        groups.set(key, group);
      }
      const before = group.periods.get(f.periodEnd);
      if (before !== undefined) {
        if (before && before.valueBase !== valueBase) group.periods.set(f.periodEnd, null);
        continue;
      }
      const shownUnit = displayUnit({
        origin: "source",
        ref: f.factId,
        label: f.label,
        url: m.filing.documentUrl,
        shown: f.shown,
        valueBase,
        unit: f.unit,
      });
      const display = formatAmount(valueBase / arithmeticUnit(shownUnit).scale, shownUnit);
      group.periods.set(f.periodEnd, { ref: f.factId, accession: m.ref.accession, end: f.periodEnd, valueBase, display });
    }
  }
  const result: HistorySeries[] = [];
  for (const { periods, series } of groups.values()) {
    for (const date of [...periods.keys()].sort().reverse().slice(0, 5)) {
      const point = periods.get(date);
      if (point) series.points.unshift(point);
      else (series.conflicts ??= []).push(date);
    }
    if (series.points.length < 2) continue;
    if (series.points.at(-1)?.end !== end) {
      // Release tables can be untagged. Keep comparable prior observations as
      // context while making the absent endpoint explicit.
      if (!currentReport.test(current.filing.form)) continue;
      series.priorOnly = true;
    }
    result.push(series);
  }
  return result;
}
