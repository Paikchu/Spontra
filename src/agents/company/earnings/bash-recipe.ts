import { z } from "zod";
import { createBashTool, FREEHAND_RUNTIME_PROMPT } from "../../../ai/sandbox/bash-tool.ts";
import type { SandboxComputationRecord, SandboxExecutor, SandboxWorkspaceFile, SandboxWorkspaceSpec } from "../../../ai/sandbox/contract.ts";
import { verifySandboxComputations } from "../../../ai/sandbox/reexec.ts";
import { WORKSPACE_OUT, WORKSPACE_REVIEW } from "../../../ai/sandbox/workspace.ts";
import type { PiLoaded, PiSessionTrace } from "../../../ai/pi/host.ts";
import type { TracePromptContext } from "../../../ai/runs/article-trace-contract.ts";
import type { AiUsageTraceRow } from "../../../ai/runs/article-trace.ts";
import { exportMaterialWorkspaceFiles } from "../../../foundation/filing-material/export.ts";
import type { MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";
import type {
  ArtifactDocument,
  ArtifactIssue,
  DataProvenanceComputedEntry,
  DataProvenanceEntry,
  DataProvenanceSourceEntry,
} from "../../../foundation/publishing/artifact-contract.ts";
import { checkBlock, nodeText, parseHtml, type HtmlNode } from "../../../foundation/publishing/artifact-runtime/html.ts";
import { blockText, openComposer, toDocument, type ComposerState, type TrackedIssue } from "../../../foundation/publishing/artifact/document.ts";
import type { QaResult } from "../../../foundation/publishing/artifact/qa.ts";
import {
  isArtifactPublicationConflict,
  previewToken,
  publishStatements,
  readPublishedDocument,
  recordCheck,
  saveVersion,
  saveWorkState,
  type ArtifactHead,
} from "../../../foundation/publishing/artifact/store.ts";
import { compilePoints, type PointSeries } from "../../../foundation/publishing/lens/compile.ts";
import { renderChartSvg } from "../../../foundation/publishing/lens/render.ts";
import { computedDisplayIssue } from "../../../lib/computed-units.ts";
import type { Recipe, RecipeSubmitImage, RecipeSubmitResult } from "../../../lib/recipe.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { EarningsQuestion } from "./earnings-handoff.ts";
import type { Computed } from "./facts.ts";
import type { PeriodicState } from "./periodic.ts";
import type { TopicSourceInput } from "./quarter-bundle.ts";
import type { FilingProfile } from "./profiles.ts";
import type { FilingCardHighlight, FilingOverallSignal, SecEventCategory } from "./report-contract.ts";
import type { FilingSpec, FilingWork } from "./recipe.ts";
import type { filingSemanticAudit } from "./semantic-audit.ts";

const BASH_PERIODIC_BLOCKS = ["summary", "highlights", "risks", "overlooked", "versus-prior", "what-to-watch"] as const;
const emptyPeriodic = (): PeriodicState => ({
  leads: [],
  evidence: [],
  computed: {},
  facts: {},
  texts: {},
  materials: [],
  markdownRead: false,
  incomingRead: false,
  tablesFound: false,
  tablesRead: [],
});

const OUT_BLOCKS_DIR = `${WORKSPACE_OUT}/blocks`;
const OUT_CHARTS_DIR = `${WORKSPACE_OUT}/charts`;
const OUT_META_PATH = `${WORKSPACE_OUT}/meta.json`;
const REVIEW_ISSUES_PATH = `${WORKSPACE_REVIEW}/issues.json`;
const REVIEW_SCREENSHOTS_DIR = `${WORKSPACE_REVIEW}/screenshots`;

export type FilingBashState = {
  operationId: string;
  sandboxId: string;
  turn?: number;
  workspaceReady?: boolean;
  changedOutFiles?: string[];
  lastLogs?: string[];
  composer: ComposerState;
  periodic?: PeriodicState;
  web: Record<string, string>;
  read?: string[];
  copy?: { questions: EarningsQuestion[] };
  category?: string;
  noRevision?: { reason: string; checkedSources: string[]; at: string };
  sourceProvenance: Record<string, DataProvenanceSourceEntry>;
  validSourceRefs: string[];
};

const overallSignalSchema = z.object({
  direction: z.enum(["up", "down"]),
  strength: z.union([z.literal(1), z.literal(2), z.literal(3)]),
});

const highlightSchema = z.object({
  signal: z.enum(["positive", "negative", "risk", "neutral"]),
  text: z.string().min(1),
  sourceIds: z.array(z.string()).optional(),
});

const investmentChainSchema = z.object({
  id: z.string().min(1),
  priorAssumption: z.string().min(1),
  newEvidence: z.string().min(1),
  revisedAssumption: z.string().min(1),
  financialEffect: z.string().min(1),
  valuationEffect: z.string().min(1),
  quantificationStatus: z.enum(["quantifiable", "sensitivity_only", "not_quantifiable"]),
  sourceIds: z.array(z.string()),
  computationRefs: z.array(z.string()),
  missingInputs: z.array(z.string()),
  counterEvidence: z.string(),
  verification: z.string(),
  window: z.string(),
  modelAnchor: z.object({ version: z.string(), driver: z.string() }).optional(),
});

const metaJsonSchema = z.object({
  title: z.string().min(1).optional(),
  category: z.enum(["earnings_update", "guidance", "m&a", "executive", "legal", "other"]).optional(),
  reportCard: z
    .object({
      overallSignal: overallSignalSchema.nullable().default(null),
      highlights: z.array(highlightSchema).default([]),
    })
    .optional(),
  investmentChains: z.array(investmentChainSchema).optional(),
  earningsQuestions: z
    .array(z.object({ question: z.string().min(1), disclosure: z.string().min(1), source: z.string().min(1) }))
    .optional(),
  noRevision: z
    .object({
      reason: z.string().min(15),
      checkedSources: z.array(z.string().min(1)).min(1),
    })
    .optional(),
});

const pointSeriesSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  unit: z.enum(["USD", "percent", "per_share", "shares", "ratio", "points"]),
  currency: z.string().nullable().default(null),
  points: z.array(z.object({ end: z.string().min(1), label: z.string().optional(), value: z.number().finite() })).min(1),
});

const chartSpecSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  aspect: z.enum(["wide", "square", "tall"]).optional().default("wide"),
  span: z.enum(["quarter", "fiscal_year"]),
  mark: z.enum(["bar", "line", "stacked_bar", "waterfall", "diverging_bar"]),
  series: z.array(pointSeriesSchema).min(1),
  sourceIds: z.array(z.string()).optional(),
});

function artifactSubjectOf(spec: Pick<FilingSpec, "artifactSubject" | "filing">) {
  return spec.artifactSubject ?? spec.filing.accessionNumber;
}

export function buildFilingContractMarkdown(options: {
  ticker: string;
  form: string;
  accession: string;
  reportDate: string;
  mode: string;
  requiredBlocks: readonly string[];
  hasPriorSnapshots: boolean;
  priorAccessions?: ReadonlyArray<{ accession: string; form: string; filedAt: string }>;
  topicId?: string;
  hasExternalSources: boolean;
  hasExpectations: boolean;
  hasPublicResearch: boolean;
  hasPriorReport: boolean;
  releasePeriod?: string | null;
}): string {
  const blockList = options.requiredBlocks.join(", ");
  const companionSummary = options.priorAccessions?.length
    ? `- \`/workspace/in/prior/<accession>/\`: companion filings (${options.priorAccessions.map(p => `${p.form} ${p.accession} (${p.filedAt})`).join(", ")}). Synthesize ALL companion disclosures (e.g. same-quarter 8-K earnings release, CFO commentary, guidance alongside the 10-Q) into ONE unified quarterly report; cite their \`factId\` / \`block.id\` refs normally.\n`
    : options.hasPriorSnapshots
      ? "- `/workspace/in/prior/<accession>/`: prior companion filings for QoQ/YoY comparison.\n"
      : "";
  return `# Filing Analysis Deliverable Contract

Target: \`${options.ticker}\` · \`${options.form}\` · Accession \`${options.accession}\` · Period End \`${options.reportDate || "N/A"}\` · Mode \`${options.mode}\`${options.topicId ? ` · Topic \`${options.topicId}\`` : ""}

## 1. Read-Only Inputs (\`/workspace/in/\`)
- \`/workspace/in/filing/manifest.json\`: filing metadata, table of contents, table/section/attachment indexes.
- \`/workspace/in/filing/facts.jsonl\`: normalized SEC facts with stable \`ref\` (\`factId\`), \`value\`, \`unit\`, \`valueBase\`, \`baseUnit\`, \`shown\`, and SEC \`url\`.
- \`/workspace/in/filing/sources.json\`: complete \`DataProvenanceSourceEntry\` lookup keyed by \`ref\` (covers every \`factId\`, \`tableId\`, and narrative \`blockId\`).
- \`/workspace/in/filing/tables/*.csv\` & \`*.meta.json\`: parsed financial tables.
- \`/workspace/in/filing/sections/*.md\`: extracted filing narrative & footnotes; each block starts with \`[source: <blockId>]\` so you can cite qualitative passages and non-XBRL figures cleanly.
${companionSummary}${options.hasExternalSources ? "- `/workspace/in/sources/<sourceId>.md`: attached transcripts or external topic sources.\n" : ""}${options.hasExpectations ? "- `/workspace/in/expectations.json`: frozen consensus/guidance expectations (treat as read-only input; never mention internal words like 'frozen expectations' or 'workspace' in reader-facing prose).\n" : ""}${options.hasPublicResearch ? "- `/workspace/in/public-research.json`: frozen macro/industry/capital-flow context.\n" : ""}${options.hasPriorReport ? "- `/workspace/in/prior-report/document.json`: prior published report for evolution/revision.\n" : ""}
### Controlled Web Proxy (Supplemental Non-SEC Context Only)
- Search: \`curl -sS "http://spontra.internal/web/search?q=..."\`
- Read hit: \`curl -sS "http://spontra.internal/web/read?hit=h1"\`
- SEC EDGAR domains are blocked on the proxy; read all SEC filings from \`/workspace/in/\`.

## 2. Required Outputs (\`/workspace/out/\`)
- Put scratch scripts, raw dumps, and intermediate grep outputs in \`/tmp/\`, NEVER in \`/workspace/out/\` (keep \`/workspace/out/\` clean for final deliverables only).

1. **Report HTML Blocks** (\`/workspace/out/blocks/<blockId>.html\`):
   - Required blocks: \`${blockList}\`.
   - Every block HTML MUST open with a declarative \`<h2>...</h2>\` heading (\`<= 80\` chars). For \`summary.html\`, \`<h2>\` is the one-line report headline (aim for \`<= 12\` English words, no company name, filing type, or date), matching \`title\` in \`/workspace/out/meta.json\`. Keep \`<h3>\`/\`<h4>\` \`<= 80\` chars, tables \`<= 6\` columns, and \`<td>\` cells \`<= 220\` chars.
   - Every numerical figure MUST use \`<data>\` with finite numeric \`value="..."\`, valid \`data-ref="..."\`, and \`data-origin\`:
     - Direct SEC fact, table cell, or filing text passage: \`<data value="1200" data-ref="f..." data-origin="source">$1,200m</data>\` (\`data-ref\` MUST exist in \`sources.json\` / \`facts.jsonl\`).
     - Computed ratio / QoQ / YoY delta / bridge / sensitivity: \`<data value="25" data-ref="calc_op_margin" data-origin="computed">25.0%</data>\` (ONLY reference IDs computed in \`/workspace/out/calc.py\` -> \`computations.json\`, and keep \`value\` matching \`computations.json\` \`value\`!).
     - Display the exact signed single computed figure inside \`<data data-origin="computed">\` (never wrap a range like \`71.0%–72.0%\` or drop a minus sign on negative deltas like \`-80.7%\` / \`-$417M\`).
   - Qualitative source links: \`<a data-source="b...">Note 10 Commitments</a>\` (MUST use a readable label, never an opaque hash or raw ref id).
   - Never claim growth "accelerated" or "decelerated" without citing the prior period's growth rate, and clearly label any forecast/guidance point in charts as a guidance midpoint rather than a reported actual.
   - Forbidden tags: \`script\`, \`style\`, \`iframe\`, \`svg\`, \`img\`. Never write inline \`style="..."\` or \`aria-*\`.
   - Institutional visual hierarchy (required for Visual QA pass):
     - \`summary\`: open with declarative \`<h2>\`, 1 concise verdict \`<p>\`, a 4-item KPI strip \`<dl data-pattern="metrics">\`, and a 2-column \`<div data-pattern="focus-grid">\` contrasting what worked vs. risks/gaps.
     - \`highlights\`: open with \`<h2>\`, include a clean period comparison \`<table>\` WITH an explicit YoY/QoQ change column (\`% \` or \`bps\`), plus 1–2 structured charts (\`<figure data-chart="<chartId>"></figure>\`, kept empty).
     - \`overlooked\`: open with \`<h2>\`, group detailed footnotes/commitments/contingencies into an interactive accordion (\`<div data-slot="accordion" data-type="multiple" data-pattern="disclosure-list">\` with \`data-slot="accordion-item"\`, \`data-slot="accordion-trigger"\`, \`data-slot="accordion-content"\`).
     - \`risks\`, \`versus-prior\`, \`what-to-watch\`: open with \`<h2>\`, concise buy-side prose; state undisclosed gaps honestly without meta/workspace jargon.

2. **Deterministic Python Calculation Script & Ledger** (mandatory whenever any \`data-origin="computed"\` exists):
   - Write \`/workspace/out/calc.py\` using heredoc (\`cat <<'EOF' > /workspace/out/calc.py\`).
   - \`calc.py\` must read inputs strictly from \`os.environ["SPONTRA_IN_DIR"]\` (or \`/workspace/in\`), compute results deterministically (no network, no clock, no randomness), and write \`pathlib.Path(os.environ["SPONTRA_OUT_DIR"]) / "computations.json"\` (falling back to \`/workspace/out/computations.json\` when run directly).
   - Accepted canonical \`unit\` strings: \`"percent"\`, \`"bps"\`, \`"ratio"\`, \`"x"\`, \`"multiple"\`, \`"days"\`, \`"years"\`, \`"USD"\`, \`"USD_millions"\`, \`"USD_billions"\`, \`"USD/share"\`, \`"shares"\`, \`"shares_millions"\` (or ISO 3-letter currency equivalents).
   - Schema of \`computations.json\` (JSON array):
     \`\`\`json
     [
       {
         "id": "calc_op_margin",
         "label": "Q1 Operating Margin",
         "codeSnippet": "round((op_income / revenue) * 100, 2)",
         "value": 25.0,
         "unit": "percent",
         "inputs": [{ "ref": "f2" }, { "ref": "f1" }]
       }
     ]
     \`\`\`
   - For percentage/margin/ratio computations with \`"unit": "percent"\`, \`"value"\` is percentage points (e.g. \`25.0\` for \`25.0%\`, \`value="25"\` in \`<data>\`).
   - Run \`SPONTRA_IN_DIR=/workspace/in SPONTRA_OUT_DIR=/workspace/out python3 /workspace/out/calc.py\` and verify exit code 0 before submitting.

3. **Structured Charts (Optional)** (\`/workspace/out/charts/<chartId>.json\`):
   - Write structured chart specs (\`"span": "quarter" | "fiscal_year"\`, \`"aspect": "wide" | "square" | "tall"\`, \`"mark": "bar" | "line" | "stacked_bar" | "waterfall" | "diverging_bar"\`, optional \`"sourceIds": ["f1", ...]\`). Avoid repeating identical chart title inside text.
   - All series in one chart must share the same \`unit\` (\`"USD" | "percent" | "per_share" | "shares" | "ratio" | "points"\`) and span \`2–16\` unique \`end\` periods across all series (a forecast/outlook series may have 1 point if historical series supply the remaining periods).
   - Example: \`{ "id": "rev-trend", "title": "Quarterly Revenue", "aspect": "wide", "span": "quarter", "mark": "bar", "series": [{ "id": "rev", "label": "Revenue", "unit": "USD", "currency": "USD", "points": [{ "end": "2025-12-31", "value": 1000 }, { "end": "2026-03-31", "value": 1200 }] }] }\`

4. **Report Metadata** (\`/workspace/out/meta.json\`):
   - JSON object with exact schema enums:
     - \`title\`: concise headline string matching \`summary.html\` \`<h2>\`
     - \`category\`: exact enum \`"earnings_update" | "guidance" | "m&a" | "executive" | "legal" | "other"\` (use \`"earnings_update"\` for quarterly earnings, NEVER \`"earnings"\`)
     - \`reportCard\`: \`{ "overallSignal": { "direction": "up" | "down", "strength": 1 | 2 | 3 } | null, "highlights": [{ "signal": "positive" | "negative" | "risk" | "neutral", "text": "<= 120 chars", "sourceIds": ["f1"] }] }\` (2–4 highlights; every highlight MUST include \`signal\`)
     - \`investmentChains\`: non-empty array of \`{ id, priorAssumption, newEvidence, revisedAssumption, financialEffect, valuationEffect, quantificationStatus, sourceIds, computationRefs, missingInputs, counterEvidence, verification, window }\`, where \`quantificationStatus\` MUST be the exact enum \`"quantifiable" | "sensitivity_only" | "not_quantifiable"\` (put caveats in \`missingInputs\`, NOT inside \`quantificationStatus\`).
${options.releasePeriod ? `   - Include \`earningsQuestions\`: non-empty array of \`{ question, disclosure, source }\` referencing valid primary source ids.\n` : ""}${options.mode === "evolve" ? `   - If the new source requires no update to \`/workspace/in/prior-report/document.json\`, omit blocks and write \`{ "noRevision": { "reason": "...", "checkedSources": [...] } }\` in \`out/meta.json\`.\n` : ""}
## 3. Execution Discipline & Preflight
- **Batch reads & writes**: combine related inspection (\`manifest.json\`, \`facts.jsonl\` queries, CSV tables, narrative sections) into one Python script per \`bash\` turn rather than dozens of small \`head\`/\`sed\`/\`grep\` turns, and write \`calc.py\`, charts, \`meta.json\`, and HTML blocks in 1–3 batched turns.
- Target finishing exploration + initial deliverables + \`python3 /workspace/check.py\` within **15–30 turns** so plenty of headroom remains for semantic-audit and visual-QA repairs (leave at least 15 turns unused).
- Run \`python3 /workspace/check.py\` before finishing and fix any reported error until it prints \`check.py OK\`.
- End your turn without calling \`bash\` to submit. All blocks, \`calc.py\` re-execution, semantic audit, and visual rendering QA run automatically; any failures are written to \`/workspace/review/issues.json\` for repair.
`;
}

export function buildFilingCheckScript(options: {
  requiredBlocks: readonly string[];
  isEvolution: boolean;
  requireEarningsQuestions: boolean;
}): string {
  return `#!/usr/bin/env python3
import html.parser
import json
import math
import os
import pathlib
import re
import sys

OUT = pathlib.Path(os.environ.get("SPONTRA_OUT_DIR", "/workspace/out"))
IN = pathlib.Path(os.environ.get("SPONTRA_IN_DIR", "/workspace/in"))
REQUIRED_BLOCKS = ${JSON.stringify([...options.requiredBlocks])}
IS_EVOLUTION = ${options.isEvolution ? "True" : "False"}
REQUIRE_EARNINGS_QUESTIONS = ${options.requireEarningsQuestions ? "True" : "False"}

CATEGORIES = {"earnings_update", "guidance", "m&a", "executive", "legal", "other"}
HIGHLIGHT_SIGNALS = {"positive", "negative", "risk", "neutral"}
QUANT_STATUSES = {"quantifiable", "sensitivity_only", "not_quantifiable"}
CHART_SPANS = {"quarter", "fiscal_year"}
CHART_ASPECTS = {"wide", "square", "tall"}
CHART_MARKS = {"bar", "line", "stacked_bar", "waterfall", "diverging_bar"}
CHART_UNITS = {"USD", "percent", "per_share", "shares", "ratio", "points"}
CURRENCIES = {
    "USD", "EUR", "GBP", "JPY", "CNY", "HKD", "TWD", "KRW", "INR", "CAD", "AUD", "CHF", "SEK", "NOK", "DKK",
    "BRL", "MXN", "SGD", "ILS", "ZAR", "RUB", "NZD", "PLN", "TRY", "IDR", "THB", "MYR", "PHP", "SAR", "AED",
}
SCALAR_UNITS = {
    "ratio", "pure", "number", "decimal", "fraction", "ratedecimal", "x", "multiple", "multiples", "turns", "turn",
    "percent", "%", "ratepercent", "percentagepoints",
    "bp", "bps", "basispoint", "basispoints",
    "days", "day", "years", "year",
}


def valid_unit(unit):
    if not isinstance(unit, str) or not unit.strip():
        return False
    name = re.sub(r"[\\s_()]+", "", unit.lower())
    if name in SCALAR_UNITS:
        return True
    if re.match(r"^shares?(k|thousands?|m|mm|mn|millions?|b|bn|billions?)?$", name):
        return True
    m = re.match(r"^([a-z]{3})(k|thousands?|m|mm|mn|millions?|b|bn|billions?)?(/shares?)?$", name)
    return bool(m and m.group(1).upper() in CURRENCIES)


def unit_dim_scale(unit):
    name = re.sub(r"[\\s_()]+", "", unit.lower())
    def mult(suf):
        if not suf:
            return 1.0
        if re.match(r"^(k|thousands?)$", suf):
            return 1e3
        if re.match(r"^(m|mm|mn|millions?)$", suf):
            return 1e6
        if re.match(r"^(b|bn|billions?)$", suf):
            return 1e9
        return 1.0
    if name in ("ratio", "pure", "number", "decimal", "fraction", "ratedecimal", "x", "multiple", "multiples", "turns", "turn"):
        return ("ratio", 1.0)
    if name in ("percent", "%", "ratepercent", "percentagepoints"):
        return ("ratio", 0.01)
    if name in ("bp", "bps", "basispoint", "basispoints"):
        return ("ratio", 0.0001)
    if name in ("day", "days", "year", "years"):
        return ("days" if name.startswith("day") else "years", 1.0)
    ms = re.match(r"^shares?(k|thousands?|m|mm|mn|millions?|b|bn|billions?)?$", name)
    if ms:
        return ("shares", mult(ms.group(1)))
    mm = re.match(r"^([a-z]{3})(k|thousands?|m|mm|mn|millions?|b|bn|billions?)?(/shares?)?$", name)
    if mm and mm.group(1).upper() in CURRENCIES:
        dim = f"{mm.group(1).upper()}/shares" if mm.group(3) else mm.group(1).upper()
        return (dim, mult(mm.group(2)))
    return None


def check_computed_display(comp, shown_text):
    text = re.sub(r"\\s+", " ", shown_text or "").strip()
    if not text:
        return None
    if re.search(r"\\d\\s*(?:[-\\u2013\\u2014]|to)\\s*(?:[$€£¥]?\\d)", text, re.I):
        return f"displayed range {text!r} must be a single computed figure, not a range"
    src_ds = unit_dim_scale(comp["unit"])
    if not src_ds:
        return None
    src_dim, src_scale = src_ds
    expected = float(comp["value"]) * src_scale
    disp = re.sub(r"^(\\s*[$€£¥]?)\\(\\s*(\\d[\\d,]*(?:\\.\\d+)?)\\s*\\)(?=\\s*(?:[a-z%]|$))", r"\\1-\\2", text, flags=re.I).replace("\\u2212", "-")
    m = re.search(r"(-?\\d[\\d,]*(?:\\.\\d+)?)\\s*(trillions?|billions?|millions?|thousands?|bn|mn|mm|[mbk])?(?:\\b|(?=%))", disp, re.I)
    if not m:
        return None
    suf = (m.group(2) or "").lower()
    upper_tokens = re.findall(r"\\b[A-Z]{3}\\b", disp.upper())
    explicit_curr = next((t for t in upper_tokens if t in CURRENCIES), None)
    has_money = bool(explicit_curr or re.search(r"[$€£¥]|\\b(?:dollars?|euros?)\\b", disp, re.I))
    has_pct = bool(re.search(r"%|\\bpercent\\b", disp, re.I))
    has_shares = bool(re.search(r"\\bshares?\\b", disp, re.I))
    has_per_share = bool(re.search(r"\\bper\\s+shares?\\b|/\\s*shares?\\b", disp, re.I))
    if not (has_money or has_pct or has_shares or suf):
        return None
    mult = 1e12 if suf.startswith("t") else 1e9 if re.match(r"^(b|bn|billions?)$", suf) else 1e6 if re.match(r"^(m|mn|mm|millions?)$", suf) else 1e3 if re.match(r"^(k|thousands?)$", suf) else 1.0
    curr_m = re.match(r"^([A-Z]{3})(?:/|$)", src_dim)
    src_curr = curr_m.group(1) if curr_m else None
    if has_money and not src_curr:
        return "monetary display cannot cite a non-monetary computation"
    if has_pct:
        disp_unit = "percent"
    elif has_money and (explicit_curr or src_curr):
        disp_unit = f"{explicit_curr or src_curr}{'/shares' if has_per_share else ''}"
    elif has_shares:
        disp_unit = "shares"
    else:
        disp_unit = comp["unit"]
    disp_ds = unit_dim_scale(disp_unit)
    if not disp_ds:
        return None
    disp_dim, disp_scale = disp_ds
    if disp_dim != src_dim:
        return f"incompatible displayed unit in {shown_text!r} vs {comp['unit']}"
    prefix = disp[:m.start()]
    num_str = m.group(1)
    neg = (not num_str.startswith("-")) and (bool(re.search(r"[-\\u2212]\\s*[$€£¥]\\s*$", prefix)) or (bool(re.match(r"^\\s*\\([^)]*$", prefix)) and disp.strip().endswith(")")))
    shown_num = float(num_str.replace(",", "")) * mult * (-1.0 if neg else 1.0)
    normalized = shown_num * disp_scale
    decimals = len(num_str.split(".")[1]) if "." in num_str else 0
    tol = max(abs(0.5 * (10.0 ** -decimals) * mult * disp_scale), abs(expected) * 1e-12)
    if abs(normalized - expected) > tol:
        return f"shown {shown_text!r} differs from computed {comp['value']} {comp['unit']}"
    return None


def load_valid_sources():
    refs = set()
    candidates = [IN / "filing" / "sources.json", *sorted((IN / "prior").glob("*/sources.json"))]
    for p in candidates:
        if not p.exists():
            continue
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            continue
        if isinstance(data, dict):
            refs.update(str(k) for k in data.keys())
        elif isinstance(data, list):
            for entry in data:
                if isinstance(entry, dict) and entry.get("ref"):
                    refs.add(str(entry["ref"]))
    sources_dir = IN / "sources"
    if sources_dir.exists():
        for p in sources_dir.glob("*.md"):
            refs.add(p.stem)
    return refs


class BlockParser(html.parser.HTMLParser):
    def __init__(self, path):
        super().__init__(convert_charrefs=True)
        self.path = path
        self.errors = []
        self.stack = []
        self.void = {"br", "hr"}
        self.forbidden = {"script", "style", "iframe", "object", "embed", "svg", "img"}
        self.data_nodes = []
        self.source_links = []
        self.figures = []
        self.h2_texts = []
        self.subheadings = []
        self.td_texts = []
        self._capture = None
        self._open_data = None
        self._tr_cols = None

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        if tag in self.forbidden:
            self.errors.append(f"{self.path}: forbidden tag <{tag}>")
        if "style" in attr_map:
            self.errors.append(f"{self.path}: inline style attribute is not allowed on <{tag}>")
        for k in attr_map:
            if k.startswith("on") or k.startswith("aria-"):
                self.errors.append(f"{self.path}: attribute {k} is not allowed on <{tag}>")
        if tag == "data":
            self._open_data = {"attrs": attr_map, "buf": []}
        if tag == "a":
            self._capture = {"kind": "a", "attrs": attr_map, "buf": []}
        elif tag in ("h2", "h3", "h4"):
            self._capture = {"kind": tag, "buf": []}
        elif tag == "td":
            self._capture = {"kind": "td", "buf": []}
        elif tag == "figure" and "data-chart" in attr_map:
            self._capture = {"kind": "figure", "attrs": attr_map, "buf": [], "has_child": False}
        elif self._capture and self._capture["kind"] == "figure":
            self._capture["has_child"] = True

        if tag == "tr":
            self._tr_cols = 0
        elif tag in ("td", "th") and self._tr_cols is not None:
            try:
                span = int(attr_map.get("colspan") or "1")
            except Exception:
                span = 1
            self._tr_cols += max(1, span)

        if tag not in self.void:
            self.stack.append(tag)

    def handle_data(self, data):
        if self._capture is not None:
            self._capture["buf"].append(data)
        if self._open_data is not None:
            self._open_data["buf"].append(data)

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in self.void:
            return
        if tag == "data" and self._open_data is not None:
            dtext = re.sub(r"\\s+", " ", "".join(self._open_data["buf"])).strip()
            self.data_nodes.append((self._open_data["attrs"], dtext))
            self._open_data = None
        if self._capture and self._capture["kind"] == tag:
            text = re.sub(r"\\s+", " ", "".join(self._capture["buf"])).strip()
            if tag == "a":
                self.source_links.append((self._capture["attrs"], text))
            elif tag == "h2":
                self.h2_texts.append(text)
            elif tag in ("h3", "h4"):
                self.subheadings.append((tag, text))
            elif tag == "td":
                self.td_texts.append(text)
            elif tag == "figure":
                self.figures.append((self._capture["attrs"], bool(self._capture["has_child"] or text)))
            self._capture = None
        if tag == "tr" and self._tr_cols is not None:
            if self._tr_cols > 6:
                self.errors.append(f"{self.path}: table row has {self._tr_cols} columns (max 6)")
            self._tr_cols = None
        if not self.stack or self.stack[-1] != tag:
            top = self.stack[-1] if self.stack else "EOF"
            self.errors.append(f"{self.path}: mismatched closing </{tag}> (expected </{top}>)")
            return
        self.stack.pop()

    def finish(self):
        if self.stack:
            self.errors.append(f"{self.path}: unclosed tag <{self.stack[-1]}>")
        if not self.h2_texts:
            self.errors.append(f"{self.path}: block must contain at least one <h2> heading (<= 80 chars)")
        for h in self.h2_texts:
            if len(h) > 80:
                self.errors.append(f"{self.path}: <h2> is {len(h)} chars (max 80)")
        for tag, h in self.subheadings:
            if len(h) > 80:
                self.errors.append(f"{self.path}: <{tag}> is {len(h)} chars (max 80)")
        for td in self.td_texts:
            if len(td) > 220:
                self.errors.append(f"{self.path}: <td> cell has {len(td)} chars (max 220)")


def main():
    errors = []
    warnings = []
    if not OUT.exists():
        print("check.py FAILED: /workspace/out does not exist yet")
        return 1

    valid_sources = load_valid_sources()

    # Warn (non-blocking) if large non-standard scratch files sit directly in /workspace/out/
    expected_top = {"meta.json", "calc.py", "computations.json", "blocks", "charts"}
    for child in sorted(OUT.iterdir()):
        if child.name not in expected_top and child.is_file() and child.stat().st_size > 100_000:
            warnings.append(f"{child}: large scratch file ({child.stat().st_size} bytes) should be placed in /tmp/ rather than /workspace/out/")

    # 1. Validate meta.json early for noRevision shortcut
    meta_path = OUT / "meta.json"
    meta = None
    if not meta_path.exists():
        errors.append(f"{meta_path}: missing required file")
    else:
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except Exception as exc:
            errors.append(f"{meta_path}: invalid JSON ({exc})")
    if isinstance(meta, dict) and meta.get("noRevision") is not None:
        nr = meta["noRevision"]
        if not IS_EVOLUTION:
            errors.append(f"{meta_path}: noRevision is only allowed in evolve mode")
        elif not isinstance(nr, dict) or not isinstance(nr.get("reason"), str) or len(nr["reason"].strip()) < 15 or not isinstance(nr.get("checkedSources"), list) or not nr["checkedSources"]:
            errors.append(f"{meta_path}: noRevision requires reason (>= 15 chars) and non-empty checkedSources")
        if errors:
            print("check.py FAILED:")
            for e in errors[:40]:
                print(f" - {e}")
            return 1
        print("check.py OK (noRevision verified)")
        return 0

    # 2. Validate computations.json
    computations = {}
    declared_so_far = set()
    comp_path = OUT / "computations.json"
    if comp_path.exists():
        try:
            data = json.loads(comp_path.read_text(encoding="utf-8"))
            items = data if isinstance(data, list) else data.get("computations", []) if isinstance(data, dict) else None
            if not isinstance(items, list):
                errors.append(f"{comp_path}: must be a JSON array or {{'computations': [...]}}")
            else:
                for idx, item in enumerate(items):
                    if not isinstance(item, dict):
                        errors.append(f"{comp_path}[{idx}]: entry must be an object")
                        continue
                    cid = str(item.get("id", "")).strip()
                    if not cid:
                        errors.append(f"{comp_path}[{idx}]: missing id")
                    elif cid in computations:
                        errors.append(f"{comp_path}[{idx}] ({cid}): duplicate computation id")
                    if not str(item.get("label", "")).strip():
                        errors.append(f"{comp_path}[{idx}] ({cid}): missing label")
                    if not str(item.get("codeSnippet", "")).strip():
                        errors.append(f"{comp_path}[{idx}] ({cid}): missing codeSnippet")
                    val = item.get("value")
                    if not isinstance(val, (int, float)) or isinstance(val, bool) or not math.isfinite(val):
                        errors.append(f"{comp_path}[{idx}] ({cid}): value must be a finite number")
                    unit = item.get("unit")
                    if not valid_unit(unit):
                        errors.append(f"{comp_path}[{idx}] ({cid}): unsupported unit {unit!r}")
                    inputs = item.get("inputs")
                    if not isinstance(inputs, list) or not inputs:
                        errors.append(f"{comp_path}[{idx}] ({cid}): inputs must be a non-empty list")
                    else:
                        for inp in inputs:
                            ref = str(inp.get("ref", "")).strip() if isinstance(inp, dict) else ""
                            if not ref:
                                errors.append(f"{comp_path}[{idx}] ({cid}): input missing ref")
                            elif valid_sources and ref not in valid_sources and ref not in declared_so_far:
                                errors.append(f"{comp_path}[{idx}] ({cid}): unknown/non-preceding input ref {ref!r}")
                    if cid:
                        computations[cid] = item
                        declared_so_far.add(cid)
        except Exception as exc:
            errors.append(f"{comp_path}: invalid JSON ({exc})")

    # 3. Validate charts/*.json
    chart_ids = set()
    charts_dir = OUT / "charts"
    if charts_dir.exists():
        for cp in sorted(charts_dir.glob("*.json")):
            try:
                c = json.loads(cp.read_text(encoding="utf-8"))
            except Exception as exc:
                errors.append(f"{cp}: invalid JSON ({exc})")
                continue
            if not isinstance(c, dict):
                errors.append(f"{cp}: must be a JSON object")
                continue
            cid = c.get("id")
            if not isinstance(cid, str) or not cid.strip():
                errors.append(f"{cp}: missing string id")
            else:
                chart_ids.add(cid)
            if not isinstance(c.get("title"), str) or not c["title"].strip():
                errors.append(f"{cp}: missing string title")
            if c.get("span") not in CHART_SPANS:
                errors.append(f"{cp}: span must be one of {sorted(CHART_SPANS)}, got {c.get('span')!r}")
            if c.get("aspect") is not None and c.get("aspect") not in CHART_ASPECTS:
                errors.append(f"{cp}: aspect must be one of {sorted(CHART_ASPECTS)}, got {c.get('aspect')!r}")
            mark = c.get("mark")
            if mark not in CHART_MARKS:
                errors.append(f"{cp}: mark must be one of {sorted(CHART_MARKS)}, got {mark!r}")
            series = c.get("series")
            if not isinstance(series, list) or not series:
                errors.append(f"{cp}: series must be a non-empty list")
            else:
                if mark in ("waterfall", "diverging_bar") and len(series) != 1:
                    errors.append(f"{cp}: {mark} requires exactly 1 series")
                if mark == "stacked_bar" and len(series) < 2:
                    errors.append(f"{cp}: stacked_bar requires at least 2 series")
                units_seen = set()
                ends_seen = set()
                for si, s in enumerate(series):
                    if not isinstance(s, dict):
                        errors.append(f"{cp}.series[{si}]: must be an object")
                        continue
                    for k in ("id", "label"):
                        if not isinstance(s.get(k), str) or not s[k].strip():
                            errors.append(f"{cp}.series[{si}]: missing {k}")
                    su = s.get("unit")
                    if su not in CHART_UNITS:
                        errors.append(f"{cp}.series[{si}]: unit must be in {sorted(CHART_UNITS)}, got {su!r}")
                    else:
                        units_seen.add(su)
                    if s.get("currency") is not None and not isinstance(s.get("currency"), str):
                        errors.append(f"{cp}.series[{si}]: currency must be string or null")
                    pts = s.get("points")
                    if not isinstance(pts, list) or not pts:
                        errors.append(f"{cp}.series[{si}]: points must be non-empty list")
                    else:
                        for pi, pt in enumerate(pts):
                            if not isinstance(pt, dict) or not isinstance(pt.get("end"), str) or not pt["end"].strip():
                                errors.append(f"{cp}.series[{si}].points[{pi}]: missing end")
                            else:
                                ends_seen.add(pt["end"])
                            pv = pt.get("value") if isinstance(pt, dict) else None
                            if not isinstance(pv, (int, float)) or isinstance(pv, bool) or not math.isfinite(pv):
                                errors.append(f"{cp}.series[{si}].points[{pi}]: value must be finite number")
                if len(units_seen) > 1:
                    errors.append(f"{cp}: all series must share one unit, got {sorted(units_seen)}")
                if len(ends_seen) < 2 or len(ends_seen) > 16:
                    errors.append(f"{cp}: chart must span 2..16 unique end periods, got {len(ends_seen)}")
            sids = c.get("sourceIds")
            if sids is not None:
                if not isinstance(sids, list) or not all(isinstance(x, str) for x in sids):
                    errors.append(f"{cp}: sourceIds must be string list")
                elif valid_sources:
                    for x in sids:
                        if x not in valid_sources and x not in computations:
                            errors.append(f"{cp}: unknown sourceId {x!r}")

    # 4. Validate meta.json full filing schema
    if isinstance(meta, dict):
        if meta.get("title") is not None and (not isinstance(meta["title"], str) or not meta["title"].strip()):
            errors.append(f"{meta_path}: title must be non-empty string")
        if meta.get("category") is not None and meta["category"] not in CATEGORIES:
            errors.append(f"{meta_path}: invalid category {meta['category']!r}; allowed: {sorted(CATEGORIES)}")
        rc = meta.get("reportCard")
        if rc is not None:
            if not isinstance(rc, dict):
                errors.append(f"{meta_path}: reportCard must be an object")
            else:
                sig = rc.get("overallSignal")
                if sig is not None:
                    if not isinstance(sig, dict) or sig.get("direction") not in ("up", "down") or sig.get("strength") not in (1, 2, 3) or isinstance(sig.get("strength"), bool):
                        errors.append(f"{meta_path}: reportCard.overallSignal must be {{direction: 'up'|'down', strength: 1|2|3}} or null")
                hls = rc.get("highlights", [])
                if not isinstance(hls, list):
                    errors.append(f"{meta_path}: reportCard.highlights must be a list")
                else:
                    for hi, h in enumerate(hls):
                        if not isinstance(h, dict):
                            errors.append(f"{meta_path}: reportCard.highlights[{hi}] must be an object")
                            continue
                        if h.get("signal") not in HIGHLIGHT_SIGNALS:
                            errors.append(f"{meta_path}: reportCard.highlights[{hi}].signal must be one of {sorted(HIGHLIGHT_SIGNALS)}, got {h.get('signal')!r}")
                        if not isinstance(h.get("text"), str) or not h["text"].strip():
                            errors.append(f"{meta_path}: reportCard.highlights[{hi}].text must be non-empty string")
                        if h.get("sourceIds") is not None:
                            if not isinstance(h["sourceIds"], list) or not all(isinstance(x, str) for x in h["sourceIds"]):
                                errors.append(f"{meta_path}: reportCard.highlights[{hi}].sourceIds must be string list")
                            elif valid_sources:
                                for x in h["sourceIds"]:
                                    if x not in valid_sources and x not in computations:
                                        errors.append(f"{meta_path}: reportCard.highlights[{hi}] unknown sourceId {x!r}")
        chains = meta.get("investmentChains")
        if not isinstance(chains, list) or not chains:
            errors.append(f"{meta_path}: investmentChains must be a non-empty list")
        else:
            req_non_empty = ("id", "priorAssumption", "newEvidence", "revisedAssumption", "financialEffect", "valuationEffect")
            req_str = ("counterEvidence", "verification", "window")
            for ci, ch in enumerate(chains):
                if not isinstance(ch, dict):
                    errors.append(f"{meta_path}: investmentChains[{ci}] must be an object")
                    continue
                for k in req_non_empty:
                    if not isinstance(ch.get(k), str) or not ch[k].strip():
                        errors.append(f"{meta_path}: investmentChains[{ci}].{k} must be non-empty string")
                for k in req_str:
                    if not isinstance(ch.get(k), str):
                        errors.append(f"{meta_path}: investmentChains[{ci}].{k} must be string")
                if ch.get("quantificationStatus") not in QUANT_STATUSES:
                    errors.append(f"{meta_path}: investmentChains[{ci}].quantificationStatus must be one of {sorted(QUANT_STATUSES)}, got {ch.get('quantificationStatus')!r}")
                for lk in ("sourceIds", "computationRefs", "missingInputs"):
                    if not isinstance(ch.get(lk), list) or not all(isinstance(x, str) for x in ch[lk]):
                        errors.append(f"{meta_path}: investmentChains[{ci}].{lk} must be a list of strings")
                if isinstance(ch.get("sourceIds"), list) and valid_sources:
                    for x in ch["sourceIds"]:
                        if x not in valid_sources and x not in computations:
                            errors.append(f"{meta_path}: investmentChains[{ci}] unknown sourceId {x!r}")
                if isinstance(ch.get("computationRefs"), list):
                    for x in ch["computationRefs"]:
                        if x not in computations:
                            errors.append(f"{meta_path}: investmentChains[{ci}] computationRef {x!r} missing in computations.json")
        eqs = meta.get("earningsQuestions")
        if REQUIRE_EARNINGS_QUESTIONS and (not isinstance(eqs, list) or not eqs):
            errors.append(f"{meta_path}: earningsQuestions must be non-empty list for this release period")
        if isinstance(eqs, list):
            for qi, q in enumerate(eqs):
                if not isinstance(q, dict) or not all(isinstance(q.get(k), str) and q[k].strip() for k in ("question", "disclosure", "source")):
                    errors.append(f"{meta_path}: earningsQuestions[{qi}] needs question, disclosure, source")
                elif valid_sources and q["source"] not in valid_sources:
                    errors.append(f"{meta_path}: earningsQuestions[{qi}] unknown source {q['source']!r}")

    # 5. Validate required HTML blocks
    blocks_dir = OUT / "blocks"
    used_computed = False
    for bid in REQUIRED_BLOCKS:
        html_file = blocks_dir / f"{bid}.html"
        if not html_file.exists():
            errors.append(f"{html_file}: missing required block HTML")
            continue
        raw = html_file.read_text(encoding="utf-8").strip()
        if not raw:
            errors.append(f"{html_file}: required block HTML is empty")
            continue
        parser = BlockParser(str(html_file))
        parser.feed(raw)
        parser.close()
        parser.finish()
        errors.extend(parser.errors)
        for attrs, dtext in parser.data_nodes:
            raw_val = attrs.get("value", "")
            ref = attrs.get("data-ref", "").strip()
            origin = attrs.get("data-origin", "").strip()
            try:
                val = float(raw_val)
                if not math.isfinite(val):
                    raise ValueError("non-finite")
            except Exception:
                errors.append(f"{html_file}: <data> requires finite numeric value=..., got {raw_val!r}")
                val = None
            if not ref:
                errors.append(f"{html_file}: <data> requires non-empty data-ref")
            if origin not in ("source", "computed"):
                errors.append(f"{html_file}: <data data-ref={ref!r}> requires data-origin='source' or 'computed'")
            elif origin == "computed":
                used_computed = True
                if ref not in computations:
                    errors.append(f"{html_file}: computed <data data-ref={ref!r}> missing in out/computations.json")
                elif val is not None:
                    cv = float(computations[ref]["value"])
                    if abs(val - cv) > max(1e-6, abs(cv) * 1e-6):
                        errors.append(f"{html_file}: computed <data data-ref={ref!r} value={val}> differs from computations.json ({cv})")
                    else:
                        disp_err = check_computed_display(computations[ref], dtext)
                        if disp_err:
                            errors.append(f"{html_file}: computed <data data-ref={ref!r}>: {disp_err}")
            elif origin == "source" and valid_sources and ref and ref not in valid_sources:
                errors.append(f"{html_file}: source <data data-ref={ref!r}> not found in /workspace/in/**/sources.json")
        for attrs, text in parser.source_links:
            sref = attrs.get("data-source", "").strip()
            if not sref:
                errors.append(f"{html_file}: <a> requires data-source=...")
            else:
                if valid_sources and sref not in valid_sources:
                    errors.append(f"{html_file}: <a data-source={sref!r}> not found in /workspace/in/**/sources.json")
                if not text or text == sref or (len(sref) >= 8 and sref in text):
                    errors.append(f"{html_file}: <a data-source={sref!r}> must have a readable filing label, not raw ref id")
        for attrs, has_inner in parser.figures:
            cid = attrs.get("data-chart", "").strip()
            if cid not in chart_ids:
                errors.append(f"{html_file}: <figure data-chart={cid!r}> missing compiled /workspace/out/charts/{cid}.json")
            if has_inner:
                errors.append(f"{html_file}: <figure data-chart={cid!r}> must stay empty")

    if used_computed and not (OUT / "calc.py").exists():
        errors.append(f"{OUT / 'calc.py'}: required whenever computed <data> figures are cited")

    for w in warnings:
        print(f"WARNING: {w}")

    if errors:
        print("check.py FAILED:")
        for e in errors[:40]:
            print(f" - {e}")
        return 1
    print(f"check.py OK ({len(REQUIRED_BLOCKS)} blocks, {len(computations)} computation(s), {len(chart_ids)} chart(s) validated)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
`;
}

export function buildFilingWorkspaceSpec(deps: {
  spec: FilingSpec;
  profile: FilingProfile;
  snapshot: MaterialSnapshot;
  snapshotMarkdown?: string;
  priorSnapshots?: readonly MaterialSnapshot[];
  priorMarkdowns?: Readonly<Record<string, string>>;
  externalSources?: ReadonlyArray<TopicSourceInput>;
  baseDocument?: ArtifactDocument | null;
}): {
  workspaceSpec: SandboxWorkspaceSpec;
  sourceProvenance: Record<string, DataProvenanceSourceEntry>;
  validSourceRefs: string[];
} {
  const { spec, profile, snapshot } = deps;
  const isEvolution = spec.mode === "evolve" && Boolean(deps.baseDocument);
  const primaryExport = exportMaterialWorkspaceFiles(
    deps.snapshotMarkdown ? { snapshot, markdownText: deps.snapshotMarkdown } : snapshot,
    { prefix: "/workspace/in/filing" },
  );
  const sourceProvenance: Record<string, DataProvenanceSourceEntry> = { ...primaryExport.sourceProvenance };
  const validSourceSet = new Set<string>(primaryExport.validSourceRefs);
  const files: SandboxWorkspaceFile[] = [...primaryExport.files];

  const priors = deps.priorSnapshots ?? [];
  for (const prior of priors) {
    const safeAcc = prior.ref.accession.replace(/[^A-Za-z0-9._-]/g, "_");
    const priorMd = deps.priorMarkdowns?.[prior.ref.accession];
    const priorExport = exportMaterialWorkspaceFiles(
      priorMd ? { snapshot: prior, markdownText: priorMd } : prior,
      { prefix: `/workspace/in/prior/${safeAcc}` },
    );
    files.push(...priorExport.files);
    for (const [ref, entry] of Object.entries(priorExport.sourceProvenance)) {
      if (!sourceProvenance[ref]) sourceProvenance[ref] = entry;
      validSourceSet.add(ref);
    }
  }

  const externals = deps.externalSources ?? [];
  for (const ext of externals) {
    if (typeof ext.text !== "string") continue;
    const safeId = ext.sourceId.replace(/[^A-Za-z0-9._-]/g, "_");
    files.push({ path: `/workspace/in/sources/${safeId}.md`, content: ext.text.slice(0, 120_000), readOnly: true });
    if (!sourceProvenance[ext.sourceId]) {
      sourceProvenance[ext.sourceId] = {
        origin: "source",
        ref: ext.sourceId,
        label: ext.title ?? ext.form,
        filingLabel: ext.form,
        url: ext.url && /^https:\/\//.test(ext.url) ? ext.url : snapshot.filing.documentUrl,
        locator: null,
      };
      validSourceSet.add(ext.sourceId);
    }
  }

  if (spec.expectations) {
    files.push({
      path: "/workspace/in/expectations.json",
      content: JSON.stringify(spec.expectations, null, 2),
      readOnly: true,
    });
  }
  if (spec.publicResearch) {
    files.push({
      path: "/workspace/in/public-research.json",
      content: JSON.stringify(spec.publicResearch, null, 2),
      readOnly: true,
    });
  }
  if (deps.baseDocument) {
    files.push({
      path: "/workspace/in/prior-report/document.json",
      content: JSON.stringify(deps.baseDocument, null, 2),
      readOnly: true,
    });
  }

  const requiredBlocks = profile.id === "periodic" ? BASH_PERIODIC_BLOCKS : ["summary"];
  const contractMarkdown = buildFilingContractMarkdown({
    ticker: spec.ticker,
    form: spec.filing.form,
    accession: spec.filing.accessionNumber,
    reportDate: spec.filing.reportDate || spec.filing.filingDate,
    mode: isEvolution ? "evolve" : spec.mode ?? "rewrite",
    requiredBlocks,
    hasPriorSnapshots: priors.length > 0,
    priorAccessions: priors.map(p => ({ accession: p.filing.accession, form: p.filing.form, filedAt: p.filing.filedAt })),
    topicId: spec.quarterBundle?.meta.topicId,
    hasExternalSources: externals.length > 0,
    hasExpectations: Boolean(spec.expectations),
    hasPublicResearch: Boolean(spec.publicResearch),
    hasPriorReport: Boolean(deps.baseDocument),
    releasePeriod: spec.copyFlow?.releasePeriod,
  });
  const checkScript = buildFilingCheckScript({
    requiredBlocks,
    isEvolution,
    requireEarningsQuestions: Boolean(spec.copyFlow?.releasePeriod),
  });

  return {
    workspaceSpec: {
      operationId: spec.sessionId,
      kind: `filing.${profile.id}.bash.v1`,
      contractMarkdown,
      checkScript,
      files,
    },
    sourceProvenance,
    validSourceRefs: [...validSourceSet],
  };
}

function collectComputedRefsFromHtml(html: string): string[] {
  const parsed = parseHtml(html);
  const refs = new Set<string>();
  const walk = (nodes: HtmlNode[]) => {
    for (const node of nodes) {
      if (node.type === "text") continue;
      if (node.tag === "data") {
        const origin = node.attrs.find(([k]) => k === "data-origin")?.[1]?.trim();
        const ref = node.attrs.find(([k]) => k === "data-ref")?.[1]?.trim();
        if (origin === "computed" && ref) refs.add(ref);
      }
      walk(node.children);
    }
  };
  walk(parsed.nodes);
  return [...refs];
}

function findDataNodes(nodes: HtmlNode[], out: Array<{ ref: string; origin?: string; value: string | null; unit: string | null; text: string }> = []) {
  for (const node of nodes) {
    if (node.type === "text") continue;
    if (node.tag === "data") {
      out.push({
        ref: node.attrs.find(([k]) => k === "data-ref")?.[1]?.trim() ?? "",
        origin: node.attrs.find(([k]) => k === "data-origin")?.[1]?.trim(),
        value: node.attrs.find(([k]) => k === "value")?.[1] ?? null,
        unit: node.attrs.find(([k]) => k === "data-unit")?.[1] ?? null,
        text: nodeText(node.children).trim(),
      });
    }
    findDataNodes(node.children, out);
  }
  return out;
}

function buildComputedProvenanceEntry(
  rec: SandboxComputationRecord,
  sourceProvenance: Record<string, DataProvenanceSourceEntry>,
): DataProvenanceComputedEntry {
  return {
    origin: "computed",
    ref: rec.id,
    label: rec.label,
    value: rec.value,
    unit: rec.unit,
    codeSnippet: rec.codeSnippet,
    ...(rec.scriptPath ? { scriptPath: rec.scriptPath } : {}),
    verified: true,
    inputs: rec.inputs.map((inp) => {
      const src = sourceProvenance[inp.ref];
      return {
        ref: inp.ref,
        label: inp.label ?? src?.label,
        shown: inp.shown ?? src?.shown,
        statement: inp.statement ?? src?.statement ?? null,
        period: inp.period ?? src?.period ?? null,
        url: inp.url ?? src?.url ?? null,
        valueBase: inp.valueBase ?? src?.valueBase ?? null,
        unit: inp.unit ?? src?.unit ?? null,
      };
    }),
  };
}

function toLegacyComputed(
  rec: SandboxComputationRecord,
  sourceProvenance: Record<string, DataProvenanceSourceEntry>,
  verifiedComputations: Record<string, SandboxComputationRecord> = {},
): Computed {
  const inputs: Record<string, number> = {};
  for (const inp of rec.inputs) {
    const num = inp.valueBase ?? sourceProvenance[inp.ref]?.valueBase ?? verifiedComputations[inp.ref]?.value;
    if (typeof num === "number" && Number.isFinite(num)) inputs[inp.ref] = num;
  }
  return {
    id: rec.id,
    label: rec.label,
    formula: rec.codeSnippet,
    inputs,
    inputRefs: [...new Set(rec.inputs.map((inp) => inp.ref))],
    value: rec.value,
    unit: rec.unit,
    codeSnippet: rec.codeSnippet,
    ...(rec.scriptPath ? { scriptPath: rec.scriptPath } : {}),
  };
}

async function rejectWithReviewIssues(
  exec: SandboxExecutor,
  stage: string,
  errors: string[],
  images?: RecipeSubmitImage[],
): Promise<RecipeSubmitResult> {
  const payload = { stage, ok: false, errors: errors.slice(0, 30), at: new Date().toISOString() };
  await exec.mkdir(WORKSPACE_REVIEW, { recursive: true }).catch(() => undefined);
  await exec.writeFile(REVIEW_ISSUES_PATH, JSON.stringify(payload, null, 2)).catch(() => undefined);
  const bulletList = errors.slice(0, 12).map((e) => `- ${e}`).join("\n");
  return {
    ok: false,
    feedback: `Submit gate failed at [${stage}] (details saved to ${REVIEW_ISSUES_PATH}):\n${bulletList}\nOnly modify the specific files/blocks cited above; leave already-passing blocks untouched so cached audits are reused. Re-run calc.py and /workspace/check.py, then end your turn to resubmit.`,
    ...(images?.length ? { images } : {}),
  };
}

export type FilingBashGateDeps = {
  env: AnalysisEnv;
  spec: FilingSpec;
  profile: FilingProfile;
  snapshot: MaterialSnapshot;
  publicationBases: readonly ArtifactHead[];
  compileCss?: (classes: readonly string[]) => Promise<string>;
  semanticAudit?: (state: FilingBashState) => Promise<TrackedIssue[]>;
  saveDraft?: (doc: ArtifactDocument, css: string) => Promise<{ version: number; hash: string; html: string }>;
  renderReview?: (draft: { version: number; hash: string }, captureScreenshots: boolean) => Promise<QaResult | null>;
  publish?: (
    state: FilingBashState,
    draft: { version: number; hash: string; html: string },
    css: string,
    text: string,
    degraded: string[],
  ) => Promise<void>;
  recordNoRevision?: (state: FilingBashState, reason: string, checkedSources: string[]) => Promise<void>;
};

export async function runFilingBashSubmitGate(
  state: FilingBashState,
  exec: SandboxExecutor,
  context: { supportsVision: boolean },
  deps: FilingBashGateDeps,
): Promise<RecipeSubmitResult> {
  const { spec, profile, env } = deps;
  const requiredBlocks = profile.id === "periodic" ? [...BASH_PERIODIC_BLOCKS] : ["summary"];
  const isEvolution = spec.mode === "evolve";

  // 1. Validate /workspace/out/meta.json
  let metaRaw: string;
  try {
    metaRaw = await exec.readFile(OUT_META_PATH);
  } catch {
    return rejectWithReviewIssues(exec, "meta", [`Missing required metadata file: ${OUT_META_PATH}`]);
  }
  let metaParsed: z.infer<typeof metaJsonSchema>;
  try {
    metaParsed = metaJsonSchema.parse(JSON.parse(metaRaw));
  } catch (err) {
    return rejectWithReviewIssues(exec, "meta", [`Invalid ${OUT_META_PATH}: ${err instanceof Error ? err.message : String(err)}`]);
  }

  if (metaParsed.noRevision) {
    if (!isEvolution) {
      return rejectWithReviewIssues(exec, "meta", ["`noRevision` is only allowed in evolve mode."]);
    }
    const { reason, checkedSources } = metaParsed.noRevision;
    await deps.recordNoRevision?.(state, reason, checkedSources);
    state.noRevision = { reason, checkedSources, at: new Date().toISOString() };
    return { ok: true };
  }

  if (!metaParsed.investmentChains?.length) {
    return rejectWithReviewIssues(exec, "meta", ["`out/meta.json` requires a non-empty `investmentChains` array."]);
  }
  if (spec.copyFlow?.releasePeriod && !metaParsed.earningsQuestions?.length) {
    return rejectWithReviewIssues(exec, "meta", ["`out/meta.json` requires `earningsQuestions` for this release period."]);
  }

  // 2. Read required HTML blocks and extract computed refs
  const rawBlocks: Array<{ id: string; html: string }> = [];
  const blockErrors: string[] = [];
  const allComputedRefs = new Set<string>();
  for (const blockId of requiredBlocks) {
    const filePath = `${OUT_BLOCKS_DIR}/${blockId}.html`;
    try {
      const html = (await exec.readFile(filePath)).trim();
      if (!html) {
        blockErrors.push(`Required block ${filePath} is empty.`);
        continue;
      }
      for (const ref of collectComputedRefsFromHtml(html)) allComputedRefs.add(ref);
      rawBlocks.push({ id: blockId, html });
    } catch {
      blockErrors.push(`Missing required block HTML: ${filePath}`);
    }
  }
  if (blockErrors.length) return rejectWithReviewIssues(exec, "blocks", blockErrors);

  // 3. Re-execute calc.py deterministically if computations exist
  const validSourceSet = new Set(state.validSourceRefs);
  const reexec = await verifySandboxComputations(exec, {
    requiredComputedIds: [...allComputedRefs],
    validSourceRefs: validSourceSet,
  });
  if (!reexec.ok) {
    return rejectWithReviewIssues(exec, "reexec", reexec.errors);
  }

  // 4. Load & compile optional structured charts (/workspace/out/charts/*.json)
  const listRes = await exec.exec([
    "/bin/bash",
    "-lc",
    `if [ -d "${OUT_CHARTS_DIR}" ]; then find "${OUT_CHARTS_DIR}" -maxdepth 1 -name '*.json' | sort; fi`,
  ]);
  const chartFiles = listRes.exitCode === 0 ? listRes.stdout.split("\n").map((s) => s.trim()).filter(Boolean) : [];
  state.composer.charts = {};
  const periodic = (state.periodic ??= emptyPeriodic());
  periodic.chartRefs ??= {};
  const chartErrors: string[] = [];
  for (const chartPath of chartFiles) {
    try {
      const parsedChart = chartSpecSchema.parse(JSON.parse(await exec.readFile(chartPath)));
      const compiled = compilePoints(
        {
          id: parsedChart.id,
          title: parsedChart.title,
          aspect: parsedChart.aspect,
          span: parsedChart.span,
          mark: parsedChart.mark,
          series: parsedChart.series as PointSeries[],
        },
        state.composer.artifact.lang === "zh-CN" ? "zh-CN" : "en",
      );
      if (compiled.errors.length || !compiled.chart) {
        chartErrors.push(`${chartPath}: ${compiled.errors.join("; ") || "failed to compile chart"}`);
        continue;
      }
      const svg = renderChartSvg(compiled.chart, { width: 640, height: 320 });
      state.composer.charts[parsedChart.id] = {
        id: parsedChart.id,
        title: parsedChart.title,
        svg,
        points: compiled.chart.series.flatMap((s) =>
          compiled.chart!.periods.map((p, idx) => ({
            series: s.label,
            period: p.label,
            text: s.text[idx] ?? "",
          })),
        ),
        compiled: compiled.chart,
      };
      if (parsedChart.sourceIds?.length) {
        periodic.chartRefs[parsedChart.id] = parsedChart.sourceIds;
      }
    } catch (err) {
      chartErrors.push(`${chartPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (chartErrors.length) return rejectWithReviewIssues(exec, "charts", chartErrors);

  // Validate all metadata & chart source/computation references before running semantic audit
  const metaRefErrors: string[] = [];
  for (const chain of metaParsed.investmentChains) {
    for (const ref of chain.sourceIds) {
      if (!validSourceSet.has(ref) && !reexec.verified[ref]) {
        metaRefErrors.push(`investmentChain "${chain.id}": unknown sourceId "${ref}"`);
      }
    }
    for (const cid of chain.computationRefs) {
      if (!reexec.verified[cid]) {
        metaRefErrors.push(`investmentChain "${chain.id}": computationRef "${cid}" missing in verified computations`);
      }
    }
  }
  for (const [idx, hl] of (metaParsed.reportCard?.highlights ?? []).entries()) {
    for (const ref of hl.sourceIds ?? []) {
      if (!validSourceSet.has(ref) && !reexec.verified[ref]) {
        metaRefErrors.push(`reportCard.highlights[${idx}]: unknown sourceId "${ref}"`);
      }
    }
  }
  for (const [idx, eq] of (metaParsed.earningsQuestions ?? []).entries()) {
    if (!validSourceSet.has(eq.source)) {
      metaRefErrors.push(`earningsQuestions[${idx}]: unknown source "${eq.source}"`);
    }
  }
  for (const [chartId, refs] of Object.entries(periodic.chartRefs ?? {})) {
    for (const ref of refs) {
      if (!validSourceSet.has(ref) && !reexec.verified[ref]) {
        metaRefErrors.push(`chart "${chartId}": unknown sourceId "${ref}"`);
      }
    }
  }
  if (metaRefErrors.length) return rejectWithReviewIssues(exec, "meta", metaRefErrors);

  // 5. Strict HTML check + dual-track provenance binding
  const chartIds = new Set(Object.keys(state.composer.charts));
  const checkErrors: string[] = [];
  const allClasses = new Set<string>();
  const dataProvenance: Record<string, DataProvenanceEntry> = {};
  const blockList: ComposerState["blocks"] = [];

  for (const { id, html } of rawBlocks) {
    const checked = checkBlock(html, {
      sourceUrl: (ref) => state.sourceProvenance[ref]?.url ?? undefined,
      sourceLabel: (ref) => state.sourceProvenance[ref]?.filingLabel ?? state.sourceProvenance[ref]?.label,
      charts: chartIds,
      requireDataOrigin: true,
      isComputedRef: (ref) => Boolean(reexec.verified[ref]),
    });
    if (checked.errors.length) {
      checkErrors.push(...checked.errors.map((e) => `block "${id}": ${e}`));
    }
    const parsedNodes = parseHtml(checked.html).nodes;
    for (const dn of findDataNodes(parsedNodes)) {
      if (dn.origin === "computed") {
        const rec = reexec.verified[dn.ref];
        if (!rec) {
          checkErrors.push(`block "${id}": computed ref "${dn.ref}" missing in verified computations`);
          continue;
        }
        const unitIssue = computedDisplayIssue(
          { value: rec.value, unit: rec.unit },
          { value: dn.value, unit: dn.unit, text: dn.text },
        );
        if (unitIssue) {
          checkErrors.push(`block "${id}" (<data data-ref="${dn.ref}">): ${unitIssue}`);
        }
        dataProvenance[dn.ref] = buildComputedProvenanceEntry(rec, state.sourceProvenance);
        for (const inp of rec.inputs) {
          const src = state.sourceProvenance[inp.ref];
          if (src) dataProvenance[inp.ref] = src;
        }
      } else if (dn.origin === "source") {
        const src = state.sourceProvenance[dn.ref];
        if (src) dataProvenance[dn.ref] = src;
      }
    }
    for (const cls of checked.classes) allClasses.add(cls);
    blockList.push({
      id,
      title: checked.title || id,
      sources: checked.sources,
      html: checked.html,
      state: "passed",
    });
  }
  if (checkErrors.length) return rejectWithReviewIssues(exec, "html-provenance", checkErrors);

  // Hydrate ComposerState & PeriodicState for downstream semantic audit, archiving & UI
  if (metaParsed.title) state.composer.artifact.title = metaParsed.title;
  if (metaParsed.category) state.category = metaParsed.category;
  state.composer.blocks = blockList;
  const referencedSourceIds = new Set<string>([
    ...metaParsed.investmentChains.flatMap((c) => c.sourceIds),
    ...(metaParsed.reportCard?.highlights.flatMap((h) => h.sourceIds ?? []) ?? []),
    ...(metaParsed.earningsQuestions?.map((q) => q.source) ?? []),
    ...Object.values(periodic.chartRefs ?? {}).flat(),
  ]);
  for (const ref of referencedSourceIds) {
    const src = state.sourceProvenance[ref];
    if (src && !dataProvenance[ref]) dataProvenance[ref] = src;
  }
  state.composer.sources = Object.fromEntries(
    Object.values(dataProvenance)
      .filter((entry): entry is DataProvenanceSourceEntry => entry.origin === "source")
      .map((entry) => [entry.ref, { title: entry.label, url: entry.url, kind: "sec" as const }]),
  );
  state.composer.dataProvenance = dataProvenance;

  periodic.investmentChains = metaParsed.investmentChains as PeriodicState["investmentChains"];
  if (metaParsed.reportCard) {
    periodic.reportCard = {
      overallSignal: metaParsed.reportCard.overallSignal as FilingOverallSignal | null,
      highlights: metaParsed.reportCard.highlights as FilingCardHighlight[],
    };
  }
  periodic.computed = Object.fromEntries(
    Object.entries(reexec.verified).map(([id, rec]) => [id, toLegacyComputed(rec, state.sourceProvenance, reexec.verified)]),
  );
  if (metaParsed.earningsQuestions?.length) {
    state.copy = { questions: metaParsed.earningsQuestions };
  }

  // Hydrate sandbox web reads before semantic audit so web citations verify cleanly
  if (exec.getWebReads) {
    const webReads = await exec.getWebReads().catch(() => ({}));
    for (const [id, content] of Object.entries(webReads)) {
      if (state.web[id] === undefined) state.web[id] = content;
    }
  }

  // 6. Plan A independent Semantic Audit
  const semanticIssues = await (deps.semanticAudit
    ? deps.semanticAudit(state)
    : env.DB && (env.DEEPSEEK_API_KEY || env.OPENROUTER_API_KEY || env.OPENAI_API_KEY)
      ? (await import("./semantic-audit.ts")).filingSemanticAudit(
          {
            env,
            snapshot: deps.snapshot,
            runId: spec.sessionId,
            required: requiredBlocks,
            publicResearch: spec.publicResearch,
            expectations: spec.expectations,
          },
          state as unknown as Parameters<typeof filingSemanticAudit>[1],
        )
      : Promise.resolve([]));

  if (semanticIssues.length) {
    const formatted = semanticIssues.map(
      (issue) => `[${issue.block}] ${issue.problem}${issue.quote ? ` (quote: "${issue.quote}")` : ""}${issue.suggestion ? ` -> ${issue.suggestion}` : ""}`,
    );
    return rejectWithReviewIssues(exec, "semantic-audit", formatted);
  }

  // 7. Compile CSS, save draft, and run Browser QA (multimodal screenshots if vision supported)
  const doc = toDocument(state.composer, 0);
  const css = await (deps.compileCss
    ? deps.compileCss([...allClasses])
    : (await import("../../../foundation/publishing/artifact/theme.ts")).compileArtifactCss([...allClasses]));

  const draft = await (deps.saveDraft
    ? deps.saveDraft(doc, css)
    : saveVersion(env, doc, css, "draft", spec.sessionId));

  const qa: QaResult | null = await (deps.renderReview
    ? deps.renderReview(draft, context.supportsVision)
    : env.BROWSER && env.SPONTRA_PUBLIC_ORIGIN
      ? (async () => {
          const { reviewRendering } = await import("../../../foundation/publishing/artifact/qa.ts");
          const subject = artifactSubjectOf(spec);
          const token = await previewToken(env, "filing-report", spec.ticker, subject, draft.version);
          const url = `${env.SPONTRA_PUBLIC_ORIGIN!.replace(/\/$/, "")}/article-preview?token=${encodeURIComponent(token)}&report=${encodeURIComponent(subject)}`;
          return reviewRendering(env, url, requiredBlocks, { ticker: spec.ticker, runId: spec.sessionId }, {
            expectedHash: draft.hash,
            requireVisual: true,
            captureScreenshots: context.supportsVision,
          });
        })()
      : Promise.resolve(null));

  if (qa) {
    const { visualPasses } = await import("../../../foundation/publishing/artifact/qa.ts");
    const blockingIssues = qa.issues.filter((i: ArtifactIssue) => i.severity === "blocker" || i.severity === "major");
    const visualFailed = qa.visualReviewed && !visualPasses(qa.scores);
    const hardErrors = qa.errors ?? [];
    if (blockingIssues.length || visualFailed || hardErrors.length || qa.unavailable) {
      const qaMsgs = [
        ...hardErrors,
        ...(qa.unavailable ? [qa.unavailable] : []),
        ...(visualFailed ? [`Visual scores below bar: ${JSON.stringify(qa.scores)}`] : []),
        ...blockingIssues.map((i) => `[${i.block}${i.viewport ? ` @ ${i.viewport}` : ""}] ${i.problem}${i.suggestion ? ` -> ${i.suggestion}` : ""}`),
      ];
      let attachImages: RecipeSubmitImage[] | undefined;
      if (context.supportsVision && qa.screenshots?.length) {
        const failedBlocks = new Set(blockingIssues.map((i) => i.block));
        const selected = qa.screenshots
          .filter((s) => !failedBlocks.size || failedBlocks.has(s.block))
          .slice(0, 3);
        const picks = selected.length ? selected : qa.screenshots.slice(0, 3);
        await exec.mkdir(REVIEW_SCREENSHOTS_DIR, { recursive: true }).catch(() => undefined);
        attachImages = [];
        for (const [idx, shot] of picks.entries()) {
          const ext = shot.mimeType.includes("png") ? "png" : "jpg";
          const shotPath = `${REVIEW_SCREENSHOTS_DIR}/issue_${idx + 1}_${shot.block}.${ext}`;
          const binary = Uint8Array.from(atob(shot.base64), (c) => c.charCodeAt(0));
          await exec.writeFile(shotPath, binary).catch(() => undefined);
          attachImages.push({ mimeType: shot.mimeType, base64: shot.base64, label: shotPath });
        }
      }
      return rejectWithReviewIssues(exec, "visual-qa", qaMsgs, attachImages);
    }
  }

  // 8. Finalize publication
  const degraded = state.composer.blocks.filter((b) => b.state === "conservative" || b.state === "safe-layout").map((b) => b.id);
  const text = state.composer.blocks
    .map((b) => {
      const body = blockText(b.html).trim();
      return `## ${b.title}\n${body.startsWith(b.title) ? body.slice(b.title.length).trim() : body}`;
    })
    .join("\n\n");

  if (deps.publish) {
    await deps.publish(state, draft, css, text, degraded);
  } else {
    await defaultPublishFilingBash(env, spec, deps.snapshot, deps.publicationBases, state, doc, css, text, degraded);
  }

  state.composer.settledBy = "agent";
  state.composer.phase = "published";
  state.composer.published ??= { version: draft.version, hash: draft.hash };
  return { ok: true };
}

async function defaultPublishFilingBash(
  env: AnalysisEnv,
  spec: FilingSpec,
  snapshot: MaterialSnapshot,
  publicationBases: readonly ArtifactHead[],
  state: FilingBashState,
  doc: ArtifactDocument,
  css: string,
  text: string,
  degraded: string[],
) {
  const [{ D1SecRepository }, { saveFilingImpact }, { filingMemoryStatements }, { companyResearchDependencyStatements }, { topicRecordStatements }, { updateFiling }, { effectiveProviderFor, modelFor }, { resolveModelTarget }] =
    await Promise.all([
      import("./sec/d1.ts"),
      import("./impact-publication.ts"),
      import("./memory-source.ts"),
      import("../../market/shared/index.ts"),
      import("./quarter-bundle.ts"),
      import("./store.ts"),
      import("../../../ai/config.ts"),
      import("../../../ai/providers/index.ts"),
    ]);
  const db = env.DB!;
  const repository = new D1SecRepository(db);
  const subject = artifactSubjectOf(spec);
  const accession = spec.filing.accessionNumber;
  const saved = await saveVersion(env, doc, css, spec.shadow ? "draft" : "published", spec.sessionId);
  const prior = await readPublishedDocument(env, "filing-report", spec.ticker, subject).catch(() => null);
  const before = new Map((prior?.blocks ?? []).map((b) => [b.id, b.html]));
  state.composer.changes = {
    from: prior?.version ?? null,
    added: doc.blocks.filter((b) => !before.has(b.id)).map((b) => b.id),
    changed: doc.blocks.filter((b) => before.has(b.id) && before.get(b.id) !== b.html).map((b) => b.id),
    removed: [...before.keys()].filter((id) => !doc.blocks.some((b) => b.id === id)),
    unchanged: doc.blocks.filter((b) => before.get(b.id) === b.html).map((b) => b.id),
  };

  if (spec.shadow) {
    await recordCheck(env, "filing-report", spec.ticker, subject, saved.version, "shadow-validated", 0, {
      hash: saved.hash,
      runId: spec.sessionId,
      checkedAt: new Date().toISOString(),
    });
    await saveFilingImpact(env, {
      spec,
      version: saved.version,
      hash: saved.hash,
      work: { material: snapshot.ref, periodic: state.periodic, web: state.web, read: state.read ?? [] },
    });
    await env.SEC_FILINGS.put(
      `research-shadow/${spec.sessionId}/validated.json`,
      JSON.stringify({
        spec,
        version: saved.version,
        hash: saved.hash,
        text,
        degraded,
        validatedAt: new Date().toISOString(),
      }),
    );
    return;
  }

  await saveFilingImpact(env, {
    spec,
    version: saved.version,
    hash: saved.hash,
    work: { material: snapshot.ref, periodic: state.periodic, web: state.web, read: state.read ?? [] },
  });
  const now = new Date().toISOString();
  const headline = doc.blocks.find((b) => b.id === "summary")?.title || doc.title;
  const filingModel = modelFor(env, "filing");
  const summarySource =
    resolveModelTarget(env, filingModel, { providerId: effectiveProviderFor(env, "filing") }).thinkingProtocol === "openrouter"
      ? "openrouter"
      : "deepseek";
  const summary = {
    ticker: spec.ticker,
    form: spec.filing.form,
    filingDate: spec.filing.filingDate,
    accessionNumber: accession,
    headline,
    bullets: [],
    overallSignal: state.periodic?.reportCard?.overallSignal ?? null,
    highlights: state.periodic?.reportCard?.highlights ?? [],
    analystView: "",
    ...(state.category ? { eventCategory: state.category as SecEventCategory } : {}),
    version: 3 as const,
    source: summarySource as "openrouter" | "deepseek",
    generatedBy: "pi" as const,
    generatedAt: now,
  };
  const memory =
    spec.profile === "periodic"
      ? await filingMemoryStatements(env, { filing: spec.filing, summary: summary as never, sessionId: spec.sessionId, readSectionIds: state.read ?? [], material: snapshot })
      : [];
  const dependencies = await companyResearchDependencyStatements(env, {
    ticker: spec.ticker,
    resultId: `filing-report:${spec.ticker}:${subject}:v${saved.version}`,
    dependencies: [],
    mappingVersions: spec.publicResearch?.mappingVersions ?? [],
  });
  const bundleStmts = spec.quarterBundle
    ? topicRecordStatements(
        db,
        spec.ticker,
        {
          ...spec.quarterBundle.meta,
          version: saved.version,
          artifactSubject: subject,
          canonicalAccession: accession,
          updatedAt: now,
          headline,
          overallSignal: state.periodic?.reportCard?.overallSignal ?? null,
          highlights: state.periodic?.reportCard?.highlights ?? [],
          reportText: text,
          sources: spec.quarterBundle.meta.sources.map((s) => ({
            ...s,
            checkedAt: s.checkedAt ?? now,
            incorporatedInVersion: s.incorporatedInVersion ?? saved.version,
          })),
        },
        now,
      )
    : [];

  try {
    await db.batch([
      ...publishStatements(env, "filing-report", spec.ticker, subject, saved.version, saved.hash, degraded, now, publicationBases),
      ...bundleStmts,
      ...(repository.summaryStatements({ ticker: spec.ticker, accessionNumber: accession, form: spec.filing.form }, summary as never, memory) as unknown as D1PreparedStatement[]),
      ...dependencies,
    ]);
  } catch (error) {
    if (!isArtifactPublicationConflict(error)) throw error;
    state.composer.publicationConflict = true;
    throw new Error("The published report changed during this run. Start a new revision from the current report.");
  }

  state.composer.published = { version: saved.version, hash: saved.hash };

  const spent = await db
    .prepare("SELECT SUM(input_tokens - COALESCE(cached_tokens, 0) + output_tokens) n FROM ai_usage WHERE run_id = ?")
    .bind(spec.sessionId)
    .first<{ n: number | null }>();
  await updateFiling(db, spec.ticker, accession, { status: "published", reason: null, tokens: spent?.n ?? 0, publishedAt: now }, now);
  await repository.upsertAnalysisJob({
    jobId: spec.jobId,
    ticker: spec.ticker,
    accessionNumber: accession,
    analysisVersion: spec.jobVersion,
    attempt: 1,
    requestedBy: spec.requestedBy,
    workflowInstanceId: spec.sessionId,
    status: "complete",
    currentStage: "published",
    updatedAt: now,
    completedAt: now,
  });
  await saveWorkState(env, "filing-report", spec.ticker, subject, {
    material: snapshot.ref,
    ...(state.periodic ? { periodic: state.periodic } : {}),
    web: state.web,
    read: state.read ?? [],
  } satisfies FilingWork).catch(() => undefined);
}

export function filingBashRecipe(options: {
  env: AnalysisEnv;
  spec: FilingSpec;
  profile: FilingProfile;
  snapshot: MaterialSnapshot;
  snapshotMarkdown?: string;
  publicationBases: readonly ArtifactHead[];
  priorSnapshots?: readonly MaterialSnapshot[];
  priorMarkdowns?: Readonly<Record<string, string>>;
  baseDocument?: ArtifactDocument | null;
  getExecutor: (state: FilingBashState) => SandboxExecutor;
}): Recipe<FilingSpec, boolean, FilingBashState> {
  const { env, spec, profile, snapshot, snapshotMarkdown, publicationBases, priorSnapshots, priorMarkdowns, baseDocument, getExecutor } = options;
  const subject = artifactSubjectOf(spec);
  const externalSources = [...(spec.quarterBundle?.externalSources ?? []), ...(spec.incomingSources ?? [])].filter(
    (src, idx, all) => typeof src.text === "string" && all.findIndex((x) => x.sourceId === src.sourceId) === idx,
  );
  const allMaterialRefs = [snapshot.ref, ...(priorSnapshots ?? []).map((s) => s.ref)];
  const initialWeb = Object.fromEntries(externalSources.map((ext) => [ext.sourceId, ext.text!.slice(0, 120_000)]));

  const built = buildFilingWorkspaceSpec({
    spec,
    profile,
    snapshot,
    snapshotMarkdown,
    priorSnapshots,
    priorMarkdowns,
    externalSources,
    baseDocument,
  });

  const bashTool = createBashTool<FilingBashState>({
    env,
    getExecutor,
    workspaceSpec: () => built.workspaceSpec,
  });

  const maxTurns = profile.id === "periodic" ? Math.min(profile.turns, 120) : Math.min(profile.turns, 70);
  const db = env.DB;

  return {
    id: `filing.${spec.profile}.bash.v1`,
    budget: { turns: maxTurns, wallMs: profile.wallMs },
    resultChars: 24_000,
    callsPerTurn: 1,
    meter: true,
    budgetLine: (_s, left) =>
      left <= 25
        ? `Budget left: ${left} turn${left === 1 ? "" : "s"}. Stop exploring, finalize /workspace/out/, run calc.py and python3 /workspace/check.py, then end your turn without calling bash so submit gates (semantic audit & visual QA) have repair turns left.`
        : `Budget left: ${left} turns.`,
    system: () => FREEHAND_RUNTIME_PROMPT,
    open: () => ({
      operationId: spec.sessionId,
      sandboxId: `filing:${spec.sessionId}`,
      composer: openComposer({
        kind: "filing-report",
        ticker: spec.ticker,
        subject,
        title: `${spec.ticker} ${spec.filing.form} ${spec.filing.reportDate || spec.filing.filingDate}`,
        lang: "en",
      }),
      periodic: { ...emptyPeriodic(), materials: allMaterialRefs },
      web: initialWeb,
      sourceProvenance: built.sourceProvenance,
      validSourceRefs: built.validSourceRefs,
    }),
    tools: () => [bashTool],
    policy: { allow: ["bash"] },
    onTurn: (s, turn) => {
      s.turn = turn;
      s.composer.turns = turn;
    },
    settled: (s) => s.composer.phase === "published" || Boolean(s.composer.publicationConflict) || Boolean(s.noRevision),
    settle: (s) => s.composer.phase === "published" || Boolean(s.composer.publicationConflict) || Boolean(s.noRevision),
    nudge: "Read /workspace/CONTRACT.md and /workspace/in/filing/manifest.json, write deliverables in /workspace/out/, run python3 /workspace/check.py, then end your turn without tool calls to submit.",
    onSubmit: async (s, _answerText, ctx) => {
      const exec = getExecutor(s);
      return runFilingBashSubmitGate(s, exec, ctx, {
        env,
        spec,
        profile,
        snapshot,
        publicationBases,
      });
    },
    onClose: async (s) => {
      await getExecutor(s).destroy().catch(() => undefined);
    },
    afterRun: async (s) => {
      if (!db) return;
      if (spec.shadow) {
        if (s.composer.phase !== "published" && !s.noRevision) {
          await env.SEC_FILINGS.put(
            `research-shadow/${spec.sessionId}/failed.json`,
            JSON.stringify({ status: "failed", reason: "Session ended without a validated shadow", at: new Date().toISOString() }),
          );
        }
        return;
      }
      const { recordRunSummary, updateFiling } = await import("./store.ts");
      const { D1SecRepository } = await import("./sec/d1.ts");
      const status = s.composer.phase === "published" || s.noRevision ? "published" : "failed";
      await recordRunSummary(db, {
        runId: spec.sessionId,
        ticker: spec.ticker,
        accession: spec.filing.accessionNumber,
        profile: profile.id,
        status,
        settledBy: s.composer.settledBy ?? "agent",
        reviewRounds: 0,
        renderRounds: 0,
        sectionsRead: s.read ?? [],
        charsRead: 0,
        blocks: s.composer.blocks.length,
        degraded: [],
        detail: { runtimeMode: "bash", mode: spec.mode ?? "rewrite" },
      }).catch(() => undefined);

      if (status === "failed") {
        const now = new Date().toISOString();
        const reason = s.composer.publicationConflict
          ? "the published report changed during this run; start a new revision"
          : "the bash session ended without passing submission gates";
        await updateFiling(db, spec.ticker, spec.filing.accessionNumber, { status: "failed", reason }, now);
        await new D1SecRepository(db).upsertAnalysisJob({
          jobId: spec.jobId,
          ticker: spec.ticker,
          accessionNumber: spec.filing.accessionNumber,
          analysisVersion: spec.jobVersion,
          attempt: 1,
          requestedBy: spec.requestedBy,
          workflowInstanceId: spec.sessionId,
          status: "failed",
          currentStage: "analysis",
          updatedAt: now,
          completedAt: now,
          errorCode: "analysis_failed",
          errorDetail: reason,
        });
      }
    },
  };
}

export async function recordBashSessionTrace(
  env: AnalysisEnv,
  spec: FilingSpec,
  profile: FilingProfile,
  sessionTrace: PiSessionTrace,
  state: FilingBashState,
): Promise<void> {
  if (spec.shadow || !env.DB) return;
  const subject = artifactSubjectOf(spec);
  const publishedVersion = state.composer.published?.version ?? null;
  const isNoRevision = Boolean(state.noRevision);
  const status = state.composer.phase === "published" ? "published" : isNoRevision ? "no-revision" : "failed";
  const mode = isNoRevision ? "no-revision" : spec.mode === "evolve" ? "evolve" : spec.mode === "revise" ? "revise" : "rewrite";
  const [{ auxCallsFromUsageRows, buildArticleTrace, saveArticleTrace }, { enrichFilingAuxCalls, filingExtraRules }] =
    await Promise.all([
      import("../../../ai/runs/article-trace.ts"),
      import("./trace-prompts.ts"),
    ]);
  const usageRows = (
    await env.DB.prepare(
      `SELECT at, stage, provider, model, reasoning, input_tokens, cached_tokens, output_tokens, reasoning_tokens, duration_ms, outcome, search_calls
       FROM ai_usage WHERE run_id = ? ORDER BY at, id`,
    )
      .bind(spec.sessionId)
      .all<AiUsageTraceRow>()
      .catch(() => ({ results: [] as AiUsageTraceRow[] }))
  ).results;
  const rawAuxCalls = auxCallsFromUsageRows(usageRows, {
    excludeStages: [/^filing-t\d+$/],
    excludeModels: ["search-fetch-api"],
  });
  const { auxCalls, auxPromptContexts } = enrichFilingAuxCalls(rawAuxCalls, "captured");
  const sessionPromptContext: TracePromptContext | undefined = sessionTrace.promptContext
    ? {
        ...sessionTrace.promptContext,
        label: `财报分析主会话 (${spec.profile} · bash · ${mode})`,
        limits: {
          ...sessionTrace.promptContext.limits,
          settlement: "agent",
          extraRules: filingExtraRules(spec.profile, mode, Boolean(spec.copyFlow)),
        },
      }
    : undefined;
  const finalDoc = buildArticleTrace({
    traceId: spec.sessionId,
    runId: spec.sessionId,
    articleKind: "filing-report",
    ticker: spec.ticker,
    articleKey: subject,
    articleVersion: publishedVersion !== null ? String(publishedVersion) : null,
    subjectLabel: `${spec.filing.form} ${spec.filing.reportDate || spec.filing.filingDate}`,
    profile: spec.profile,
    mode,
    status,
    settledBy: state.composer.settledBy ?? "agent",
    model: sessionTrace.model,
    effort: sessionTrace.effort,
    startedAt: sessionTrace.startedAt,
    endedAt: sessionTrace.endedAt,
    reviewRounds: 0,
    renderRounds: 0,
    sectionsRead: (state.read ?? []).length,
    charsRead: 0,
    blocks: state.composer.blocks.length,
    degraded: [],
    promptFidelity: "captured",
    promptContexts: [...(sessionPromptContext ? [sessionPromptContext] : []), ...auxPromptContexts],
    steps: sessionTrace.steps,
    auxCalls,
  });
  await saveArticleTrace(env, finalDoc);
}

export async function createBashPiLoaded(options: {
  env: AnalysisEnv;
  spec: FilingSpec;
  profile: FilingProfile;
  snapshot: MaterialSnapshot;
  snapshotMarkdown?: string;
  publicationBases: readonly ArtifactHead[];
  priorSnapshots?: readonly MaterialSnapshot[];
  priorMarkdowns?: Readonly<Record<string, string>>;
  baseDocument?: ArtifactDocument | null;
  getExecutor: (state: FilingBashState) => SandboxExecutor;
  shadowReserve?: () => Promise<boolean>;
}): Promise<PiLoaded<FilingBashState>> {
  const [{ effectiveProviderFor, modelFor, reasoningFor }, { recordRunTurn }] = await Promise.all([
    import("../../../ai/config.ts"),
    import("./store.ts"),
  ]);
  const { env, spec, profile, snapshot, snapshotMarkdown, publicationBases, priorSnapshots, priorMarkdowns, baseDocument, getExecutor, shadowReserve } = options;
  const recipe = filingBashRecipe({
    env,
    spec,
    profile,
    snapshot,
    snapshotMarkdown,
    publicationBases,
    priorSnapshots,
    priorMarkdowns,
    baseDocument,
    getExecutor,
  });
  const allMaterialRefs = [snapshot.ref, ...(priorSnapshots ?? []).map((s) => s.ref)];
  const model = spec.shadow ? spec.shadowModel ?? modelFor(env, "filing") : modelFor(env, "filing");
  const effort = spec.shadow ? spec.shadowEffort ?? reasoningFor(env, "filing") : reasoningFor(env, "filing");
  return {
    recipe,
    input: spec,
    model,
    effort,
    ...(spec.shadow ? {} : { providerId: effectiveProviderFor(env, "filing") }),
    ledger: { kind: "filing", ticker: spec.ticker, runId: spec.sessionId },
    ...(shadowReserve ? { strictBudget: true as const, reserve: shadowReserve } : {}),
    hydrate: (s) => {
      s.web ??= {};
      s.periodic ??= emptyPeriodic();
      if (!s.periodic.materials?.length) s.periodic.materials = allMaterialRefs;
      s.composer.publicationBases ??= [...publicationBases];
    },
    record: (entry) => {
      if (env.DB) void recordRunTurn(env.DB, spec.sessionId, entry);
    },
    onSessionTrace: async (trace, s) => {
      await recordBashSessionTrace(env, spec, profile, trace, s);
    },
  };
}
