import { comparisonSections, filingChanges, financialMovers, type ComparisonSection } from "./comparisons.ts";
import type { FilingExpectations } from "./expectations.ts";
import { impactCalculationTool } from "../valuation/index.ts";
import type { ImpactCalculation } from "../valuation/price-impact-contract.ts";
import { impactResultValues, impactUnitIssue, isSensitivityCalculation } from "../valuation/index.ts";
import { arithmeticUnit, arithmeticValueInUnit, calculateTyped, computedDisplayIssue, type ArithmeticInput } from "../../../lib/computed-units.ts";
import { quoteInText, parseHtml, nodeText, type HtmlNode } from "../../../foundation/publishing/artifact-runtime/html.ts";
import { ARTIFACT_BLOCK_ID } from "../../../foundation/publishing/artifact-contract.ts";
import type { MaterialRef, MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";
import type { ValueUnit } from "../../../lib/findings-runtime.ts";
import { chartHeight, compilePoints, type PointSeries } from "../../../foundation/publishing/lens/compile.ts";
import { renderChartSvg } from "../../../foundation/publishing/lens/render.ts";
import { factText, periodText } from "../../../foundation/filing-material/filing-facts.ts";
import { readMaterialSnapshot, getFilingMaterial, listFilingMaterials, listFilingAttachments, readCachedAttachmentSource, readFilingAttachment, requestFilingMaterial } from "../../../foundation/filing-material";
import { readFilingMarkdown, findFilingTables, readFilingTable, searchFilingMarkdown, sourceText, filingMaterialMeta, withPreparedMaterialReadCache } from "../../../foundation/filing-material/read.ts";
import { readFilingReadable } from "../../../foundation/filing-material/readable.ts";
import { createAnalysisOperations, type AnalysisEnv } from "../../../operations.ts";
import { handTool, type HandResult } from "../../../ai/pi/hand-tools.ts";
import type { SecFiling } from "./sec/sec.ts";
import type { AnyTool } from "../../../ai/tools/registry.ts";
import { registerSource, type ComposerState } from "../../../foundation/publishing/artifact/document.ts";
import { computedText, countUnitConflict, factLine, factSourceText, namesIn, replayComputed, type Computed, type StoredFact, type FactQuery } from "./facts.ts";
import { excerpts, transcripts } from "./research.ts";
import { sha256 } from "../../../lib/sha256.ts";
import type { FilingCardHighlight, FilingHighlightSignal, FilingOverallSignal } from "./report-contract.ts";

export type Evidence = { id: string; section: string; ordinal: number; statement: string; quote: string; facts: string[]; origin: "session" };
const evidenceHash = (entry: Evidence) => sha256(JSON.stringify(entry, (_key, value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value));
export type Lead = { id: string; source: "session" | "earnings-release"; priority: "high" | "normal"; question: string; why: string; refs: string[];
  verdict?: "highlight" | "risk" | "nothing unusual" | "open"; finding?: string; evidence?: string[] };
export type InvestmentChain = { modelAnchor?: {version:string;driver:string}; id: string; priorAssumption: string; newEvidence: string; revisedAssumption: string; financialEffect: string; valuationEffect: string; quantificationStatus: "quantifiable" | "sensitivity_only" | "not_quantifiable"; sourceIds: string[]; computationRefs: string[]; missingInputs: string[]; counterEvidence: string; verification: string; window: string };
export type PeriodicState = {
  investmentChains?: InvestmentChain[];
  impactComputations?: Record<string, ImpactCalculation>;
  reportCard?: { overallSignal: FilingOverallSignal | null; highlights: FilingCardHighlight[] };
  reportCardReviewed?: boolean;
  leads: Lead[]; evidence: Evidence[]; computed: Record<string, Computed>;
  facts: Record<string, { text: string; value: number; unit?: string }>; texts: Record<string, string>;
  openedAttachments?: Record<string, { accession: string; attachmentId: string; filename: string; type: string; cacheKey: string; sourceUrl: string }>;
  materials: MaterialRef[]; markdownRead: boolean; incomingRead?: boolean; incomingReadIds?: string[]; tablesFound: boolean; tablesRead: string[]; charted?: string[];
  chartRefs?: Record<string, string[]>;
  semanticAuditReceipt?: { digest: string | null; key: string | null; verdict: "pass" | "fail" | "unavailable"; complete: boolean };
  omissionAuditPassed?: { coverageKey: string; key: string };
  passedBlockSentences?: Record<string, { fingerprint: string; keys: string[] }>;
};
export const openPeriodic = (): PeriodicState => ({ leads: [], evidence: [], computed: {}, facts: {}, texts: {}, materials: [], markdownRead: false, incomingRead: false, tablesFound: false, tablesRead: [] });
type State = { composer: ComposerState; read?: string[]; periodic?: PeriodicState };
export const PERIODIC_BLOCKS = ["summary", "highlights", "risks", "overlooked", "versus-prior", "what-to-watch"] as const;
const FACT_ID = /^f[0-9a-f]{14}$/;
const ok = (observation: string): HandResult => ({ observation });
const fail = (observation: string): HandResult => ({ observation, error: true });
const parsed = (value: unknown): unknown => { if (typeof value !== "string" || !/^\s*[[{]/.test(value)) return value; try { return JSON.parse(value); } catch { return value; } };
const list = (value: unknown): unknown[] => { const v = parsed(value); return Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [v]; };
const str = (v: unknown) => typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object" as const, properties, required });
const strings = { type: "array", items: { type: "string" } };

export function periodicTools<S extends State>(deps: { env: AnalysisEnv; ticker: string; filing: SecFiling; snapshot: MaterialSnapshot; expectations?: FilingExpectations; priorSnapshots?: MaterialSnapshot[]; companionAccessions?: ReadonlySet<string>; isEvolution?: boolean; incomingAccessions?: ReadonlySet<string>; runId: string; flags?: Array<{ rule: string; level: string; metric: string; value: unknown }> }): {
  tools: AnyTool<S>[]; restore(state: S): Promise<void>; resolve(id: string, state: S): Promise<boolean>;
  figure(id: string, state: S): Promise<number[] | null>;
  read(id: string, state: S): { title: string; text: string } | null;
  precheck(state: S): string | null; impactPrecheck(state: S): string | null; detail(state: S): Record<string, unknown>; standing(state: S): string;
} {
  const { ticker, filing, snapshot } = deps;
  const db = deps.env.DB!;
  const accession = filing.accessionNumber;
  const p = (state: S) => state.periodic ??= openPeriodic();
  const markIncomingRead = (state: S, acc: string) => {
    if (!deps.incomingAccessions || deps.incomingAccessions.has(acc) || acc === accession) {
      const period = p(state);
      period.incomingRead = true;
      if (!(period.incomingReadIds ??= []).includes(acc)) period.incomingReadIds.push(acc);
    }
  };
  const snapshots = new Map<string, MaterialSnapshot>();
  const indexedFacts = new Map<string, StoredFact & { form: string; filedAt: string; material: MaterialRef; original: MaterialSnapshot["facts"][number] }>();
  const addSnapshot = (material: MaterialSnapshot) => {
    snapshots.set(material.ref.accession, material);
    const documentOf = new Map(material.blocks.map(block => [block.id, block.documentId]));
    for (const fact of material.facts) {
      const previous = indexedFacts.get(fact.factId);
      if (previous) {
        if (JSON.stringify(previous.material) !== JSON.stringify(material.ref) || JSON.stringify(previous.original) !== JSON.stringify(fact)) throw new Error(`Conflicting pinned fact ${fact.factId}: source material or typed metadata differs; cannot choose a unit by overwrite`);
        continue;
      }
      indexedFacts.set(fact.factId, { ...fact, documentId: documentOf.get(fact.passageId) ?? "", form: material.filing.form, filedAt: material.filing.filedAt, material: material.ref, original: fact });
    }
  };
  for (const material of deps.priorSnapshots ?? []) addSnapshot(material);
  addSnapshot(snapshot);
  const typedFact = (id: string): ArithmeticInput | null => {
    const fact = indexedFacts.get(id);
    if (fact) {const conflict=countUnitConflict(fact);if(conflict)throw Error(conflict);}
    return fact ? { value: fact.value, unit: fact.unit, kind: "fact", material: fact.material } : null;
  };
  const checkedComputed = (id: string, state: S) => replayComputed(id, p(state).computed, typedFact);
  const restore = async (state: S) => {
    for (const ref of p(state).materials) if (!snapshots.has(ref.accession)) addSnapshot(await readMaterialSnapshot(deps.env, ref));
  };
  const allFacts = () => [...indexedFacts.values()];
  const remember = (state: S) => { p(state).materials = [...new Map([...p(state).materials, ...[...snapshots.values()].map(material => material.ref)].map(ref => [`${ref.accession}:${ref.version}`, ref])).values()]; };
  const queryFacts = (q: FactQuery) => snapshot.facts.filter(f =>
    (!q.label || q.label.toLowerCase().split(/\s+/).every(w => `${f.label} ${f.concept ?? ""}`.toLowerCase().includes(w))) &&
    (!q.periodEnd || f.periodEnd === q.periodEnd) && (q.months === undefined || f.periodMonths === q.months) &&
    (!q.anchor || f.passageId === q.anchor))
    .map(f => indexedFacts.get(f.factId)!);
  const history = async (state: S) => {
    await restore(state);
    for (const material of await listFilingMaterials(deps.env, ticker)) if (material.status === "ready" && (deps.expectations ? material.filing.filedAt < filing.filingDate : material.filing.filedAt <= filing.filingDate) && !snapshots.has(material.ref.accession)) {
      addSnapshot(await readMaterialSnapshot(deps.env, material.ref));
    }
    remember(state);
  };
  const factHistory = async (fact: StoredFact, periods: number, state: S) => {
    await history(state);
    const seen = new Set<string>();
    return allFacts().filter(f => f.concept === fact.concept && f.dimensions === fact.dimensions && f.periodMonths === fact.periodMonths && f.periodEnd && f.periodEnd <= (fact.periodEnd ?? "9999"))
      .sort((a, b) => (b.periodEnd ?? "").localeCompare(a.periodEnd ?? "") || b.filedAt.localeCompare(a.filedAt))
      .filter(f => !seen.has(f.periodEnd!) && !!seen.add(f.periodEnd!)).slice(0, periods);
  };
  const pick = async (wanted: string, state: S): Promise<MaterialSnapshot> => {
    await restore(state);
    const key = wanted || accession;
    if (!snapshots.has(key)) {
      const material = await getFilingMaterial(deps.env, ticker, key);
      if (material?.status !== "ready") {
        const other = await createAnalysisOperations(deps.env, fetch, deps.runId).loadFiling?.(ticker, key);
        if (other) await requestFilingMaterial(deps.env, filingMaterialMeta(other));
        throw new Error(`FILING_MATERIAL_PENDING: ${key}. Its complete material must be prepared before it can be read.`);
      }
      if(deps.expectations && !deps.companionAccessions?.has(key) && material.filing.filedAt.slice(0,10) >= filing.filingDate.slice(0,10)) throw new Error("That comparison was not verifiably public before this filing.");
      addSnapshot(await readMaterialSnapshot(deps.env, material.ref));
    }
    const found = snapshots.get(key)!;
    if (!p(state).materials.some(r => r.accession === found.ref.accession && r.version === found.ref.version)) p(state).materials.push(found.ref);
    return found;
  };
  const resolve = async (id: string, state: S, readEnv = deps.env): Promise<boolean> => {
    const s = p(state);
    const bound=indexedFacts.get(id);
    if(bound){const conflict=countUnitConflict(bound);if(conflict)throw Error(conflict);}
    if (s.computed[id] !== undefined) { checkedComputed(id, state); return true; }
    if (s.facts[id] !== undefined || s.texts[id] !== undefined) return true;
    const expected = deps.expectations;
    const pinned = [expected?.watch, expected?.model].find(value => value?.ref === id);
    if (pinned) {
      s.texts[id] = JSON.stringify(pinned);
      registerSource(state.composer,id,{title:"source" in pinned ? pinned.source : "Previous published watch list",url:null,kind:"data"});
      return true;
    }
    const guide = expected?.guidance.find(item => item.anchor === id);
    if (guide && !snapshots.has(guide.material.accession)) {
      addSnapshot(await readMaterialSnapshot(deps.env, guide.material));
      remember(state);
    }
    for (const ref of s.materials) if (!snapshots.has(ref.accession)) addSnapshot(await readMaterialSnapshot(deps.env, ref));
    for (const material of snapshots.values()) {
      const found = await sourceText(readEnv, material, id);
      if (!found) continue;
      s.texts[id] = found.text;
      if (found.exact !== undefined) s.facts[id] = { text: found.text, value: found.exact, unit: indexedFacts.get(id)?.unit };
      registerSource(state.composer, id, { title: found.title, url: found.url, kind: found.exact === undefined ? "sec" : "data" });
      if (material.ref.accession === accession) state.read = [...new Set([...(state.read ?? []), id])];
      return true;
    }
    if (id.startsWith("att_")) {
      const opened = Object.values(s.openedAttachments ?? {}).find(item => id === item.attachmentId || id.startsWith(`${item.attachmentId}#`));
      if (opened) {
        const cached = await readCachedAttachmentSource(readEnv, opened.cacheKey, id);
        if (cached) {
          s.texts[id] = cached.text;
          registerSource(state.composer, id, { title: cached.title, url: cached.url, kind: "sec" });
          if (opened.accession === accession) state.read = [...new Set([...(state.read ?? []), id])];
          return true;
        }
      }
    }
    return false;
  };
  const valueOf = async (name: string, state: S): Promise<number | undefined> => {
    const s = p(state);
    if (s.computed[name]) return checkedComputed(name, state).value;
    if (s.facts[name]) return s.facts[name]!.value;
    if (!await resolve(name, state)) return undefined;
    return p(state).facts[name]?.value;
  };
  const sectionText = async (id: string, state?: S) => {
    for (const material of snapshots.values()) {
      const source = await sourceText(deps.env, material, id);
      if (source) return source.text;
    }
    if (id.startsWith("att_") && state) {
      const s = p(state);
      if (s.texts[id] !== undefined) return s.texts[id]!;
      const opened = Object.values(s.openedAttachments ?? {}).find(item => id === item.attachmentId || id.startsWith(`${item.attachmentId}#`));
      if (opened) {
        const cached = await readCachedAttachmentSource(deps.env, opened.cacheKey, id);
        if (cached) {
          s.texts[id] = cached.text;
          return cached.text;
        }
      }
    }
    return null;
  };
  const leadLine = (l: Lead) => `${l.id} [${l.priority}, ${l.source}${l.verdict ? `, ${l.verdict}` : ", not closed"}] ${l.question}${l.finding ? ` → ${l.finding}` : ""}`;
  const computationIssue = (state: S, refs: Iterable<string>) => {
    const s = p(state), seen = new Set<string>();
    const check = (id: string) => {
      if (seen.has(id)) return; seen.add(id);
      if (s.computed[id]) checkedComputed(id, state);
      for (const input of s.impactComputations?.[id]?.provenance?.inputs ?? []) check(input.sourceId);
    };
    try { for (const id of refs) check(id); return null; }
    catch (error) { return error instanceof Error ? error.message : String(error); }
  };
  const activeRefs = (state: S) => {
    const refs = new Set([
      ...(p(state).investmentChains ?? []).flatMap(chain => [...chain.computationRefs ?? [], ...chain.sourceIds ?? []]),
      ...(p(state).reportCard?.highlights.flatMap(h => h.sourceIds ?? []) ?? []),
    ]);
    const charts = new Set<string>();
    for (const block of state.composer.blocks) {
      for (const id of block.sources) refs.add(id);
      for (const match of block.html.matchAll(/data-(ref|source|chart)=["']([^"']+)["']/g)) (match[1] === "chart" ? charts : refs).add(match[2]!);
    }
    for (const chart of charts) for (const id of p(state).chartRefs?.[chart] ?? []) refs.add(id);
    return refs;
  };
  const impactPrecheck = (state: S) => {
    const s = p(state);
    const refs = activeRefs(state);
    const unitIssue = computationIssue(state, refs) ?? impactUnitIssue(s.impactComputations, refs);
    if (unitIssue) return unitIssue;
    const displayIssue = (nodes: HtmlNode[]): string | null => {
      for (const node of nodes) if (node.type === "element") {
        const attr = (name: string) => node.attrs.find(([key]) => key === name)?.[1] ?? null, ref = attr("data-ref");
        if (node.tag === "data" && ref && s.computed[ref]) {
          const issue = computedDisplayIssue(s.computed[ref]!, { value: attr("value"), unit: attr("data-unit"), text: nodeText(node.children) });
          if (issue) return `${ref}: ${issue}`;
        }
        const childIssue = displayIssue(node.children); if (childIssue) return childIssue;
      }
      return null;
    };
    for (const block of state.composer.blocks) { const issue = displayIssue(parseHtml(block.html).nodes); if (issue) return issue; }
    return null;
  };
  const impact = impactCalculationTool<S>({
    sourceExists: (state, id) => { if (p(state).computed[id]) checkedComputed(id, state); return !!state.composer.sources[id]; },
    sourceValues: (state, id) => {
      const s = p(state), fact = s.facts[id], computed = s.computed[id] ? checkedComputed(id, state) : null, result = s.impactComputations?.[id];
      const pinned = indexedFacts.get(id);
      return fact ? pinned ? [{ value: pinned.value, unit: pinned.unit }] : null : computed ? [{ value: computed.value, unit: computed.unit }] : result ? impactResultValues(result) : null;
    },
    sourceCalculation: (state, id) => p(state).impactComputations?.[id] ?? null,
    record: (state, result, inputs) => {
      const results = p(state).impactComputations ??= {};
      const id = `impact${Object.keys(results).length + 1}`;
      results[id] = result;
      p(state).texts[id] = JSON.stringify({ result, inputs });
      registerSource(state.composer, id, { title: "Investment sensitivity calculation", url: null, kind: "data" });
      return id;
    },
  });
  const tools: AnyTool<S>[] = [impact,
    handTool<S>({ name: "financial_movers", description: "Rank comparable columns of the three primary statements within their unit, accounting duration and end dates. Each value has its original fact id. Null relative change means the denominator or sign makes a growth percentage misleading.", input_schema: object({}) },
      () => ok(JSON.stringify(financialMovers(snapshot)))),
    handTool<S>({ name: "diff_prior_filing", description: "Find non-identical paragraphs in a named section of this and the frozen earlier filing. Open the anchors to decide what changed. Candidate comparisons do not establish deletions.", input_schema: object({section:{type:"string",enum:comparisonSections},cursor:{type:"integer",minimum:0}},["section"]) },
      async (args,state) => {
        const name=str(args.section);
        if(!comparisonSections.includes(name))return fail("Choose a listed comparison section.");
        const ref=deps.expectations?.comparison;
        if(ref && !snapshots.has(ref.accession))addSnapshot(await readMaterialSnapshot(deps.env,ref));
        remember(state);
        return ok(JSON.stringify(await filingChanges(deps.env,snapshot,ref?snapshots.get(ref.accession):undefined,name as ComparisonSection,Math.max(0,Number(args.cursor)||0))));
      }),
    handTool<S>({ name: "record_investment_impact", description: "Record one evidence-to-investment chain before writing. Keep facts, revised assumptions, financial transmission and valuation limits explicit. Quantifiable/sensitivity results reference existing compute results; unavailable valuation names missing inputs. Reuse id to revise a chain, not duplicate it.",
      input_schema: object({ id: { type: "string" }, modelDriver: {type:"string",description:"Optional dot path in the frozen Spontra base-case drivers, e.g. path.operatingMargin, when this assumption is addressed."}, priorAssumption: { type: "string" }, newEvidence: { type: "string" }, revisedAssumption: { type: "string" }, financialEffect: { type: "string" }, valuationEffect: { type: "string" }, quantificationStatus: { type: "string", enum: ["quantifiable", "sensitivity_only", "not_quantifiable"] }, sourceIds: strings, computationRefs: strings, missingInputs: strings, counterEvidence: { type: "string" }, verification: { type: "string" }, window: { type: "string" } }, ["id", "priorAssumption", "newEvidence", "revisedAssumption", "financialEffect", "valuationEffect", "quantificationStatus", "sourceIds", "computationRefs", "missingInputs", "counterEvidence", "verification", "window"]) },
      async (args, state) => {
        const textFields = ["id", "priorAssumption", "newEvidence", "revisedAssumption", "financialEffect", "valuationEffect", "counterEvidence", "verification", "window"] as const;
        if (textFields.some(key => !str(args[key]))) return fail("Every chain needs the assumption change, financial and valuation implications, counter-evidence, verification and applicable window.");
        const sourceIds = list(args.sourceIds).map(str).filter(Boolean), computationRefs = list(args.computationRefs).map(str).filter(Boolean), missingInputs = list(args.missingInputs).map(str).filter(Boolean);
        if (!sourceIds.length) return fail("A chain needs original evidence sources.");
        for (const id of sourceIds) if (!state.composer.sources[id] && !await resolve(id, state)) return fail(`Unknown evidence source ${id}. Read and register it first.`);
        const status = str(args.quantificationStatus);
        if (!["quantifiable", "sensitivity_only", "not_quantifiable"].includes(status)) return fail("Unknown quantification status.");
        if (computationRefs.some(id => !p(state).computed[id] && !p(state).impactComputations?.[id])) return fail("Calculations must reference this session's deterministic compute results.");
        const unitIssue = computationIssue(state, [...sourceIds, ...computationRefs]) ?? impactUnitIssue(p(state).impactComputations, computationRefs);
        if (unitIssue) return fail(unitIssue);
        if (status !== "not_quantifiable" && computationRefs.some(id => p(state).impactComputations?.[id] && p(state).impactComputations?.[id]?.status !== "calculated")) return fail("Unavailable calculations cannot support quantified or sensitivity results; name the missing inputs.");
        if (status === "quantifiable" && computationRefs.some(id => isSensitivityCalculation(p(state).impactComputations?.[id]))) return fail("An assumed calculation is sensitivity only, not a quantified event result.");
        if (status !== "not_quantifiable" && !computationRefs.length) return fail("A quantitative or sensitivity chain needs computed results.");
        if (status !== "quantifiable" && !missingInputs.length) return fail("List specific missing inputs that prevent a full valuation result.");
        const chain: InvestmentChain = { ...Object.fromEntries(textFields.map(key => [key, str(args[key])])) as Pick<InvestmentChain, typeof textFields[number]>, quantificationStatus: status as InvestmentChain["quantificationStatus"], sourceIds, computationRefs, missingInputs };
        const driver = str(args.modelDriver);
        if (driver) {
          const model = deps.expectations?.model;
          let value: unknown = model?.drivers;
          for (const key of driver.split(".")) value = value && typeof value === "object" && Object.hasOwn(value,key) ? Reflect.get(value,key) : undefined;
          if (!model || value === undefined) return fail("Select a driver in the frozen valuation model.");
          chain.modelAnchor = {version:model.version,driver};
        }
        p(state).investmentChains = [...(p(state).investmentChains ?? []).filter(c => c.id !== chain.id), chain];
        return ok(JSON.stringify(chain));
      }),
    handTool<S>({
      name: "set_report_card",
      description: "Record the feed card's 7-tier overall directional leaning and 2-4 filing-specific single-line highlights (3 recommended) before calling finish. overallDirection is 'up' (1-3 green arrows), 'down' (1-3 red arrows), or 'neutral' (no arrow); overallStrength (1=modest, 2=clear, 3=strong decisive shift) is required when up/down. Derive highlights from this filing's real marginal tensions and investmentChains (never a fixed template), phrased tightly as 'Conclusion · Verified quantitative anchor' (<=120 chars, no company name) with verified sourceIds.",
      input_schema: object({
        overallDirection: { type: "string", enum: ["up", "down", "neutral"] },
        overallStrength: { type: "integer", enum: [1, 2, 3] },
        highlights: {
          type: "array",
          minItems: 2,
          maxItems: 4,
          items: object({
            signal: { type: "string", enum: ["positive", "negative", "risk", "neutral"] },
            text: { type: "string" },
            sourceIds: strings,
          }, ["signal", "text", "sourceIds"]),
        },
      }, ["overallDirection", "highlights"]),
    }, async (args, state) => {
      const direction = str(args.overallDirection);
      if (!["up", "down", "neutral"].includes(direction)) return fail("overallDirection must be 'up', 'down', or 'neutral'.");
      let overallSignal: FilingOverallSignal | null = null;
      if (direction === "up" || direction === "down") {
        const rawStrength = Number(args.overallStrength);
        if (![1, 2, 3].includes(rawStrength)) return fail("overallStrength must be 1, 2, or 3 when overallDirection is 'up' or 'down'.");
        overallSignal = { direction, strength: rawStrength as 1 | 2 | 3 };
      }
      const rawHighlights = list(args.highlights) as Array<Record<string, unknown>>;
      if (rawHighlights.length < 2 || rawHighlights.length > 4) return fail("Provide between 2 and 4 highlights (3 recommended).");
      const validSignals = new Set<FilingHighlightSignal>(["positive", "negative", "risk", "neutral"]);
      const highlights: FilingCardHighlight[] = [];
      const allSourceIds: string[] = [];
      for (const [idx, item] of rawHighlights.entries()) {
        const signal = str(item?.signal) as FilingHighlightSignal;
        const text = str(item?.text).replace(/\s+/g, " ");
        const sourceIds = list(item?.sourceIds).map(str).filter(Boolean);
        if (!validSignals.has(signal)) return fail(`Highlight ${idx + 1}: signal must be positive, negative, risk, or neutral.`);
        if (!text || text.length > 120) return fail(`Highlight ${idx + 1}: text must be non-empty and at most 120 characters.`);
        if (!sourceIds.length) return fail(`Highlight ${idx + 1}: provide at least one verified sourceId.`);
        for (const id of sourceIds) {
          if (!state.composer.sources[id] && !await resolve(id, state)) return fail(`Highlight ${idx + 1}: unknown evidence source ${id}. Read and register it first.`);
        }
        allSourceIds.push(...sourceIds);
        highlights.push({ signal, text, sourceIds });
      }
      const unitIssue = computationIssue(state, allSourceIds);
      if (unitIssue) return fail(unitIssue);
      p(state).reportCard = { overallSignal, highlights };
      p(state).reportCardReviewed = true;
      return ok(JSON.stringify(p(state).reportCard));
    }),
    handTool<S>({ name: "read_filing_markdown", description: "Read fixed prepared filing materials. view readable returns verbatim paragraph/image text with exact duplicate aliases, the original document directory and CSV table references; follow nextCursor and read needed CSV/facts with their existing tools. It omits technical code bodies explicitly, never summarizes, and does not claim the entire raw filing was read. view raw (the default) preserves the complete original Markdown and raw anchors/cursors. accession selects a prepared earlier filing.",
      input_schema: object({ accession: { type: "string" }, view: { type: "string", enum: ["raw", "readable"], description: "raw is the default. Keep the same view when continuing its cursor." }, anchor: { type: "string", description: "Readable source id, or an original material-section anchor with view raw." }, cursor: { type: "string", description: "Copy nextCursor from the same view. Numeric byte cursors belong to raw; readable cursors include the material version." }, maxChars: { type: "number" } }) },
      async (args, state) => {
        const view = str(args.view) || "raw";
        if (view !== "raw" && view !== "readable") return fail("view must be raw or readable.");
        const material = await pick(str(args.accession), state);
        if (view === "readable") {
          const readEnv = withPreparedMaterialReadCache(deps.env, [material]);
          const page = await readFilingReadable(readEnv, material, { ...(str(args.anchor) ? { anchor: str(args.anchor) } : {}), ...(str(args.cursor) ? { cursor: str(args.cursor) } : {}), ...(args.maxChars !== undefined ? { maxChars: Number(args.maxChars) } : {}) });
          for (const entry of page.entries) if (entry.kind === "paragraph" || entry.kind === "image") {
            await resolve(entry.sourceId, state, readEnv);
          }
          if (material.ref.accession === accession && page.coverage.pageTextSources > 0) p(state).markdownRead = true;
          if (page.coverage.pageTextSources > 0) markIncomingRead(state, material.ref.accession);
          return ok(JSON.stringify(page));
        }
        const page = await readFilingMarkdown(deps.env, material, { ...(str(args.anchor) ? { anchor: str(args.anchor) } : {}), ...(str(args.cursor) ? { cursor: str(args.cursor) } : {}), ...(Number(args.maxChars) > 0 ? { maxChars: Math.min(48_000, Number(args.maxChars)) } : {}) });
        for (const id of page.blockIds) await resolve(id, state);
        if (material.ref.accession === accession) p(state).markdownRead = true;
        if (page.blockIds.length && page.text.trim()) markIncomingRead(state, material.ref.accession);
        return ok(`${JSON.stringify({ material: page.ref, view: "raw", nextCursor: page.nextCursor, sources: page.blockIds })}\n\n${page.text}`);
      }),
    handTool<S>({ name: "read_filing_attachment", description: "List or lazily read secondary SEC attachments (EX-10/31/32 exhibits, PDFs, standalone images, ZIP exhibits) not pre-loaded in L1. Call without attachmentId/filename to list available attachments, or pass one (plus optional PDF `pages` like \"1-5\") to extract and register citable source ids on demand.",
      input_schema: object({ accession: { type: "string" }, attachmentId: { type: "string" }, filename: { type: "string" }, pages: { type: "string", description: "Optional 1-based page range for PDFs (e.g. \"1-5\" or \"2,4\") or inner filename for ZIP archives." }, cursor: { type: "string" }, maxChars: { type: "number" }, useVision: { type: "boolean", description: "Force single-pass Vision OCR on PDF pages containing dense charts/scans." } }) },
      async (args, state) => {
        const material = await pick(str(args.accession), state);
        const attachmentId = str(args.attachmentId) || undefined;
        const filename = str(args.filename) || undefined;
        if (!attachmentId && !filename) {
          return ok(JSON.stringify({
            ref: material.ref,
            attachments: listFilingAttachments(material),
            hint: "Pass attachmentId or filename to read an attachment on demand.",
          }));
        }
        const res = await readFilingAttachment(deps.env, material, {
          attachmentId,
          filename,
          pages: str(args.pages) || undefined,
          cursor: str(args.cursor) || undefined,
          ...(args.maxChars !== undefined ? { maxChars: Number(args.maxChars) } : {}),
          useVision: args.useVision === true,
        });
        const s = p(state);
        (s.openedAttachments ??= {})[res.attachment.id] = {
          accession: material.ref.accession,
          attachmentId: res.attachment.id,
          filename: res.attachment.filename,
          type: res.attachment.type,
          cacheKey: res.cacheKey,
          sourceUrl: res.attachment.url,
        };
        for (const item of res.sources) {
          s.texts[item.sourceId] = item.text;
          registerSource(state.composer, item.sourceId, { title: item.title, url: item.url, kind: "sec" });
          if (material.ref.accession === accession) state.read = [...new Set([...(state.read ?? []), item.sourceId])];
        }
        for (const table of res.tables) {
          const text = `${table.title}\n${table.csv}`;
          s.texts[table.tableId] = text;
          registerSource(state.composer, table.tableId, { title: table.title, url: res.attachment.url, kind: "sec" });
          if (material.ref.accession === accession) state.read = [...new Set([...(state.read ?? []), table.tableId])];
        }
        if (material.ref.accession === accession && res.sources.length > 0) p(state).markdownRead = true;
        if (res.sources.length > 0) markIncomingRead(state, material.ref.accession);
        const header = JSON.stringify({
          ref: res.ref,
          attachment: res.attachment,
          mode: res.mode,
          totalPages: res.totalPages,
          pageRange: res.pageRange,
          nextCursor: res.nextCursor,
          sources: res.sources.map(x => x.sourceId),
          tables: res.tables.map(t => t.tableId),
          ...(res.note ? { note: res.note } : {}),
        });
        const tablesText = res.tables.length
          ? `\n\n### Extracted Tables (${res.tables.length})\n${res.tables.map(t => `[source ${t.tableId}] ${t.title}\n${t.csv}`).join("\n")}`
          : "";
        return ok(`${header}\n\n${res.text}${tablesText}`);
      }),
    handTool<S>({ name: "find_filing_tables", description: "Find the filing's standalone CSV tables by title or description. Each result names a tableId, contents, periods and source. Read the needed tables with read_filing_table.",
      input_schema: object({ accession: { type: "string" }, name: { type: "string" }, description: { type: "string" }, cursor: { type: "string" } }) },
      async (args, state) => {
        const material = await pick(str(args.accession), state);
        const found = findFilingTables(material, { name: str(args.name), description: str(args.description), cursor: str(args.cursor) || undefined });
        if (material.ref.accession === accession) p(state).tablesFound = true;
        return ok(JSON.stringify({ ref: material.ref, tables: found.tables.map(t => ({ tableId: t.tableId, name: t.title, description: t.description, filename: t.filename, unit: t.table.unit, reportDate: t.reportDate, source: t.sourceUrl })), nextCursor: found.nextCursor }));
      }),
    handTool<S>({ name: "read_filing_table", description: "Read an archived CSV table with units, periods, notes, source and the fact ids used by compute. Continue with nextCursor for every row. The CSV and its source metadata belong to the same fixed material version.",
      input_schema: object({ accession: { type: "string" }, tableId: { type: "string" }, cursor: { type: "string" }, rows: { type: "number" } }, ["tableId"]) },
      async (args, state) => {
        const material = await pick(str(args.accession), state);
        const start = Number(str(args.cursor) || 0), rows = Number(args.rows) > 0 ? Math.min(80, Number(args.rows)) : 60;
        const result = readFilingTable(material, str(args.tableId), { cursor: str(args.cursor) || undefined, rows });
        const block = material.blocks.find(b => b.tableId === result.table.tableId);
        await resolve(result.sourceId, state);
        const end = result.nextCursor === null ? result.table.table.rows.length : Number(result.nextCursor);
        const facts = material.facts.filter(f => (f.passageId === block?.id || f.passageId === result.table.tableId) && (f.row === null || (f.row >= start && f.row < end)));
        for (const fact of facts) await resolve(fact.factId, state);
        if (material.ref.accession === accession) p(state).tablesRead = [...new Set([...p(state).tablesRead, result.table.tableId])];
        if (result.rowEnd > result.rowStart) markIncomingRead(state, material.ref.accession);
        return ok(`${JSON.stringify({ ref: result.ref, tableId: result.table.tableId, sourceId: result.sourceId, rowStart: result.rowStart, rowEnd: result.rowEnd, columns: result.columns, cellReference: result.cellReference, filename: result.table.filename, description: result.table.description, unit: result.table.table.unit, notes: result.table.table.notes, source: result.table.sourceUrl, nextCursor: result.nextCursor })}\n\n${result.csv}\n\n${facts.map(f => countUnitConflict(f) ?? `${f.factId} row ${f.row} col ${f.col} = ${f.value} ${f.unit}`).join("\n")}`);
      }),
    handTool<S>({ name: "grep", description: "Search the fixed filing Markdown by words or phrases. Returns block anchors to read with read_filing_markdown. scope earlier or all searches prepared earlier materials too.",
      input_schema: object({ terms: strings, scope: { type: "string", enum: ["filing", "earlier", "all"] }, cursor: { type: "string" } }, ["terms"]) },
      async (args, state) => {
        const terms = list(args.terms).map(v => String(v).toLowerCase()), scope = str(args.scope) || "filing";
        if (scope !== "filing") await history(state);
        const materials = [...snapshots.values()].filter(m => scope === "filing" ? m.ref.accession === accession : scope === "earlier" ? m.ref.accession !== accession : true);
        const cursor = str(args.cursor) || "0:0";
        const parts = /^(\d+):(\d+)$/.exec(cursor);
        if (!parts) return fail("Use the previous grep result's nextCursor.");
        let index = Number(parts[1]), blockCursor = parts[2]!;
        const matches: Array<{ accession: string; version: string; anchor: string; title: string; chars: number }> = [];
        for (; index < materials.length; index++) {
          const material = materials[index]!;
          const found = await searchFilingMarkdown(deps.env, material, { query: terms.join(" "), cursor: blockCursor, limit: 20 - matches.length });
          matches.push(...found.matches.map(match => ({ accession: material.ref.accession, version: material.ref.version, ...match })));
          if (found.nextCursor) return ok(JSON.stringify({ matches, nextCursor: `${index}:${found.nextCursor}` }));
          if (matches.length === 20) return ok(JSON.stringify({ matches, nextCursor: index + 1 < materials.length ? `${index + 1}:0` : null }));
          blockCursor = "0";
        }
        return ok(JSON.stringify({ matches, nextCursor: null }));
      }),
    handTool<S>({ name: "filing_history", description: "List prepared earlier filing identities, dates and immutable versions for comparisons. No original text or full table of contents is included. Read the relevant earlier filing with read_filing_markdown, view readable and its accession; view raw retains its original directory.", input_schema: object({}) },
      async (_args, state) => { await history(state); return ok(JSON.stringify([...snapshots.values()].filter(m => m.ref.accession !== accession).map(m => ({ material: m.ref, form: m.filing.form, filedAt: m.filing.filedAt, reportDate: m.filing.reportDate, readWith: { tool: "read_filing_markdown", view: "readable", accession: m.ref.accession } })))); }),
    handTool<S>({ name: "query_facts", description: "Find figures of this filing by what they are: words of the row label or XBRL concept, a period end (YYYY-MM-DD), the months a flow covers (3, 9, 12; 0 for a balance), or a Markdown block anchor. Each line gives the fact id, label, value, period and how the filing prints it.",
      input_schema: object({ label: { type: "string" }, periodEnd: { type: "string" }, months: { type: "number" }, anchor: { type: "string" }, cursor: { type: "string" } }) },
      async (args) => {
        const months = args.months === undefined || args.months === null || args.months === "" ? undefined : Number(args.months);
        const found = queryFacts({ ...(str(args.label) ? { label: str(args.label) } : {}), ...(str(args.periodEnd) ? { periodEnd: str(args.periodEnd) } : {}),
          ...(months !== undefined && Number.isFinite(months) ? { months } : {}), ...(str(args.anchor) ? { anchor: str(args.anchor) } : {}) });
        const start = Number(str(args.cursor) || 0), end = start + 60;
        return ok(found.length ? `${found.slice(start, end).map(factLine).join("\n")}\nnextCursor: ${end < found.length ? String(end) : "none"}` : "No fact matches; try fewer words, or read the CSV with read_filing_table.");
      }),
    handTool<S>({ name: "fact_history", description: "The same figure in earlier periods, from the company's earlier filings: same line, same breakdown, same period length, newest first. For a quarter's flow this gives the earlier quarters the company reported as quarters; a fourth quarter is usually reported only inside the year.",
      input_schema: object({ factId: { type: "string" }, periods: { type: "number" } }, ["factId"]) },
      async (args, state) => {
        const fact = indexedFacts.get(str(args.factId));
        if (!fact) return fail("No such fact; ids come from read_filing_markdown and query_facts.");
        if (!fact.tagged) return ok(`${factLine(fact)}\nThis figure is not tagged, so it cannot be followed by code; use filing_history on its section, or grep its label in earlier filings.`);
        const history = await factHistory(fact, Math.min(16, Math.max(2, Number(args.periods) || 9)), state);
        remember(state);
        for (const h of history) { p(state).facts[h.factId] = { text: factSourceText(h), value: h.value, unit: h.unit }; registerSource(state.composer, h.factId, { title: `${h.label}, ${periodText(h)} (${h.form} filed ${h.filedAt})`, url: null, kind: "data" }); }
        return ok(history.length ? history.map(h => `${h.factId} | ${factText(h)} | ${periodText(h)} | ${h.form} filed ${h.filedAt}`).join("\n") : "No earlier filing reports this line.");
      }),
    handTool<S>({ name: "compute", description: "Typed four-function arithmetic over pinned fact ids (f…), verified result ids (c…) and dimensionless numbers. Supports single calculation (label, formula, unit) or sequential batch (`items`: [{ label, formula, unit }, ...]) where later items can reference earlier c… ids in the same call. Source USDmillions automatically becomes base USD; million shares become individual shares; percent/bps inputs become decimal ratios. Do not manually multiply a scaled source by one million again. unit chooses a compatible output representation: USD yields base dollars; USDmillions yields millions; shares yields individual shares. Unknown/mixed-incompatible dimensions or currencies are rejected. For percent output, a typed ratio or same-unit division with one outer *100 is recognized as explicit percent formatting and never multiplied by 100 twice; arbitrary scalar/amount *100 does not qualify.",
      input_schema: object({ label: { type: "string" }, formula: { type: "string" }, unit: { type: "string" }, items: { type: "array", items: object({ label: { type: "string" }, formula: { type: "string" }, unit: { type: "string" } }, ["label", "formula", "unit"]) } }, []) },
      async (args, state) => {
        const executeOne = async (rawLabel: unknown, rawFormula: unknown, rawUnit: unknown) => {
          const formula = str(rawFormula), label = str(rawLabel).slice(0, 160), unit = str(rawUnit);
          if (!formula || !label || !unit) throw new Error("compute needs label, formula and unit.");
          const names = namesIn(formula);
          const inputs: Record<string, ArithmeticInput> = {};
          await restore(state);
          for (const name of names) {
            if (p(state).computed[name]) {
              const prior = checkedComputed(name, state);
              inputs[name] = { value: prior.value, unit: prior.unit, kind: "computed" };
            } else {
              if (!await resolve(name, state)) throw new Error(`"${name}" is not a fact or a result of this session.`);
              const fact = typedFact(name);
              if (!fact) throw new Error(`"${name}" has no typed original fact unit; labels and assumptions do not establish units.`);
              inputs[name] = fact;
            }
          }
          const result = calculateTyped(formula, inputs, unit);
          const s = p(state);
          const id = `c${Math.max(0, ...Object.keys(s.computed).map(key => /^c\d+$/.test(key) ? Number(key.slice(1)) : 0)) + 1}`;
          s.computed[id] = { id, label, formula, inputs: result.inputs, value: result.value, unit, provenance: result.provenance };
          registerSource(state.composer, id, { title: `Computed: ${label}`, url: null, kind: "data" });
          return { id, label, formula, value: result.value, unit, inputs: result.inputs };
        };

        const batchRaw = Array.isArray(args.items) ? args.items as Array<Record<string, unknown>> : null;
        if (batchRaw && batchRaw.length > 0) {
          const results: Array<{ id: string; label: string; formula: string; value: number; unit: string; inputs: Record<string, number> }> = [];
          try {
            for (const item of batchRaw) {
              results.push(await executeOne(item?.label, item?.formula, item?.unit));
            }
            return ok(JSON.stringify({ results }));
          } catch (error) {
            return fail(`${error instanceof Error ? error.message : String(error)}${results.length ? ` (completed before failure: ${results.map(r => r.id).join(", ")})` : ""}`);
          }
        }
        try {
          return ok(JSON.stringify(await executeOne(args.label, args.formula, args.unit)));
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      }),
    handTool<S>({ name: "chart_facts", description: "Draw a chart from verified facts or computed results. Each series is either factId (a tagged fact followed across earlier filings) or points ([{period: \"YYYY-MM-DD\" | undefined, label: \"Segment\" | undefined, ref}] where ref is a fact id or compute id). All series share one unit. type is bar (grouped period bars), line (rates/trends), stacked_bar (2+ series composition), waterfall (1 series step bridge), or diverging_bar (1 series horizontal variance/comparison bars across periods or categories). Place in a block with <figure data-chart=\"id\"></figure>.",
      input_schema: object({ id: { type: "string" }, title: { type: "string" }, type: { type: "string", enum: ["bar", "line", "stacked_bar", "waterfall", "diverging_bar"] }, aspect: { type: "string", enum: ["wide", "square"] },
        series: { type: "array", items: object({ label: { type: "string" }, factId: { type: "string" }, periods: { type: "number" }, points: { type: "array", items: object({ period: { type: "string" }, label: { type: "string" }, ref: { type: "string" } }, ["ref"]) } }, ["label"]) } }, ["id", "title", "series"]) },
      async (args, state) => {
        const id = str(args.id), title = str(args.title).slice(0, 120);
        const markType = (["bar", "line", "stacked_bar", "waterfall", "diverging_bar"].includes(str(args.type)) ? str(args.type) : "bar") as "bar" | "line" | "stacked_bar" | "waterfall" | "diverging_bar";
        if (!ARTIFACT_BLOCK_ID.test(id) || !title) return fail("A chart needs an id (lowercase slug) and a title.");
        const unitOf = (unit: string): ValueUnit | null => { try { const typed = arithmeticUnit(unit); return unit === "percent" ? "percent" : typed.baseUnit === "USD" ? "USD" : typed.baseUnit === "shares" ? "shares" : typed.baseUnit === "USD/shares" ? "per_share" : typed.baseUnit === "ratio" ? "ratio" : null; } catch { return null; } };
        const chartValue = (value: number, from: string, to: ValueUnit) => arithmeticValueInUnit({ value, unit: from }, to === "per_share" ? "USD/shares" : to);
        const s = p(state);
        const series: PointSeries[] = [], lines: string[] = [], refs: string[] = [];
        let months: number | null = null;
        for (const [i, raw] of (list(args.series) as Array<Record<string, unknown>>).slice(0, 5).entries()) {
          const label = str(raw?.label).slice(0, 60) || `Series ${i + 1}`;
          const points: PointSeries["points"] = [];
          let unit: ValueUnit | null = null;
          if (str(raw?.factId)) {
            const fact = indexedFacts.get(str(raw.factId));
            if (!fact) return fail(`${label}: no such fact; ids come from read_filing_markdown and query_facts.`);
            if (!fact.tagged || !fact.periodEnd) return fail(`${label}: ${fact.factId} is not tagged, so it cannot be followed through earlier filings; give points instead.`);
            unit = fact.unit === "percent" || fact.unit === "ratio" ? null : unitOf(fact.unit);
            if (!unit) return fail(`${label}: a ${fact.unit} fact cannot be charted from its history; compute the rate per period and give points.`);
            months ??= fact.periodMonths;
            const history = await factHistory(fact, Math.min(16, Math.max(2, Number(raw.periods) || 8)), state);
            remember(state);
            for (const h of history) {
              s.facts[h.factId] = { text: factSourceText(h), value: h.value, unit: h.unit };
              registerSource(state.composer, h.factId, { title: `${h.label}, ${periodText(h)} (${h.form} filed ${h.filedAt})`, url: null, kind: "data" });
              points.push({ end: h.periodEnd!, value: chartValue(h.value, h.unit, unit) });
              refs.push(h.factId);
              lines.push(`${label} | ${h.periodEnd} | ${factText(h)} | ${h.factId}`);
            }
          } else {
            const rawPoints = list(raw?.points) as Array<Record<string, unknown>>;
            for (const [pi, point] of rawPoints.slice(0, 16).entries()) {
              const ref = str(point?.ref);
              const value = await valueOf(ref, state);
              if (value === undefined) return fail(`${label}: "${ref}" is not a fact or a result of this session.`);
              const computed = s.computed[ref];
              const fact = computed ? null : indexedFacts.get(ref) ?? null;
              const explicitPeriod = /^\d{4}-\d{2}-\d{2}$/.test(str(point?.period)) ? str(point.period) : "";
              const catLabel = str(point?.label).trim().slice(0, 36);
              const end = catLabel ? `cat:${pi}:${catLabel}` : explicitPeriod || fact?.periodEnd || "";
              if (!end) return fail(`${label}: point ${ref} needs period (YYYY-MM-DD) or label.`);
              const pointUnit = unitOf(computed ? computed.unit : fact?.unit ?? "");
              if (!pointUnit) return fail(`${label}: ${ref} is in ${computed ? computed.unit : fact?.unit}, which a chart cannot draw; use USD, shares, percent, ratio or x.`);
              if (unit && unit !== pointUnit) return fail(`${label}: its points are in different units (${unit}, ${pointUnit}).`);
              unit = pointUnit;
              points.push({ end, ...(catLabel ? { label: catLabel } : {}), value: chartValue(value, computed ? computed.unit : fact!.unit, pointUnit) });
              refs.push(ref);
              lines.push(`${label} | ${catLabel || end} | ${Number(value.toPrecision(6))} ${computed ? computed.unit : fact?.unit ?? ""} | ${ref}`);
            }
          }
          if (points.length < 2 || !unit) return fail(`${label}: fewer than two periods or categories could be drawn${str(raw?.factId) ? "; the earlier filings do not report this line the same way" : ""}.`);
          series.push({ id: `s${i + 1}`, label, unit, currency: unit === "USD" || unit === "per_share" ? "USD" : null, points });
        }
        const scaleTagPattern = /\(\s*\$?\s*(?:m|mm|mn|millions?|b|bn|billions?|k|thousands?)\s*\)|\bin\s+(?:thousands|millions|billions)\b/i;
        for (const item of series) {
          if (item.unit !== "USD") continue;
          const maxAbs = Math.max(...item.points.map(pt => Math.abs(pt.value)));
          if (maxAbs >= 1_000_000 && (scaleTagPattern.test(title) || scaleTagPattern.test(item.label))) {
            return fail(`Chart "${id}" unit/scale mismatch: series "${item.label}" plots base USD values (up to ${Math.round(maxAbs)}) which compilePoints auto-scales into $M/$B, conflicting with hardcoded scale text in "${scaleTagPattern.test(title) ? title : item.label}". Remove the hardcoded scale label such as ($m)/($B) from title/series label and retry.`);
          }
        }
        const result = compilePoints({ id, title, aspect: args.aspect === "square" ? "square" : "wide", span: months === 12 ? "fiscal_year" : "quarter", mark: markType, series });
        if (!result.chart) return fail(`The chart did not compile:\n${result.errors.map(e => `- ${e}`).join("\n")}`);
        const width = 720;
        state.composer.charts[id] = { id, title: result.chart.title ?? title, svg: renderChartSvg(result.chart, { width, height: chartHeight(width, result.chart.aspect) }, { still: true }), points: [], compiled: result.chart };
        (s.chartRefs ??= {})[id] = [...new Set(refs)];
        (s.charted ??= []).push(id);
        return ok(`Chart "${id}" compiled. Place it with <figure data-chart="${id}"></figure>. Points drawn (series | period/category | value | cite as):\n${lines.join("\n")}`);
      }),
    handTool<S>({ name: "read_transcript", description: "An earnings call around the terms you give. Without a periodEnd: the calls on file. The excerpt becomes a source you can cite.",
      input_schema: object({ periodEnd: { type: "string" }, focus: strings }) },
      async (args, state) => {
        const calls = await transcripts(db, ticker, 8, deps.expectations?.asOf, filing.reportDate || undefined);
        const wanted = str(args.periodEnd);
        if (!wanted) return ok(calls.length ? calls.map(c => `${c.periodEnd} | ${c.title} | ${c.content.length} characters`).join("\n") : "No earnings call is on file.");
        const call = calls.find(c => c.periodEnd === wanted);
        if (!call) return fail("No call for that period; call read_transcript without a periodEnd for the list.");
        const incomingId = `transcript:${call.id}`;
        const isIncomingTopicSource = Boolean(deps.incomingAccessions?.has(incomingId));
        const id = isIncomingTopicSource ? incomingId : `t${call.periodEnd}`;
        const text = excerpts(call.content, list(args.focus).map(String).filter(Boolean), 12_000);
        p(state).texts[id] = isIncomingTopicSource ? call.content.slice(0, 120_000) : `${p(state).texts[id] ?? ""}\n${text}`.slice(-40_000);
        if (isIncomingTopicSource) markIncomingRead(state, incomingId);
        registerSource(state.composer, id, { title: `${call.title}, period ending ${call.periodEnd}`, url: null, kind: "web" });
        return ok(`[source ${id}]\n${text}`);
      }),
    handTool<S>({ name: "add_lead", description: "Record a question to investigate from the filing material.", input_schema: object({ question: { type: "string" }, why: { type: "string" }, priority: { type: "string", enum: ["high", "normal"] } }, ["question"]) },
      (args, state) => {
        const s = p(state);
        const lead: Lead = { id: `L${s.leads.length + 1}`, source: "session", priority: args.priority === "high" ? "high" : "normal", question: str(args.question).slice(0, 300), why: str(args.why).slice(0, 300), refs: [] };
        if (!lead.question) return fail("A lead needs a question.");
        s.leads.push(lead);
        return ok(`Recorded as ${lead.id}.`);
      }),
    handTool<S>({ name: "close_lead", description: "Close leads with what you found. Each: the lead id, a verdict (highlight, risk, nothing unusual, open), the finding in a sentence or two with its size and history, and the notes (E…), facts (f…), results (c…) or sections it rests on. An open lead says what is missing and where it would show up next. Send several at once.",
      input_schema: object({ leads: { type: "array", items: object({ id: { type: "string" }, verdict: { type: "string", enum: ["highlight", "risk", "nothing unusual", "open"] }, finding: { type: "string" }, evidence: strings }, ["id", "verdict", "finding"]) } }, ["leads"]) },
      (args, state) => {
        const s = p(state);
        const out: string[] = [];
        for (const raw of list(args.leads) as Array<Record<string, unknown>>) {
          const lead = s.leads.find(l => l.id === str(raw?.id));
          const verdict = str(raw?.verdict) as Lead["verdict"];
          if (!lead) { out.push(`${str(raw?.id) || "?"}: no such lead`); continue; }
          if (!verdict || !["highlight", "risk", "nothing unusual", "open"].includes(verdict)) { out.push(`${lead.id}: the verdict is highlight, risk, nothing unusual or open`); continue; }
          const finding = str(raw?.finding).slice(0, 600);
          if (!finding) { out.push(`${lead.id}: say what you found`); continue; }
          if ((verdict === "highlight" || verdict === "risk") && !list(raw?.evidence).length) { out.push(`${lead.id}: a highlight or risk names the notes, facts or sections it rests on`); continue; }
          Object.assign(lead, { verdict, finding, evidence: list(raw?.evidence).map(String).slice(0, 12) });
          out.push(`${lead.id}: ${verdict}`);
        }
        const left = s.leads.filter(l => !l.verdict);
        return ok(`${out.join("\n")}\nNot closed: ${left.length ? left.map(l => `${l.id}${l.priority === "high" ? " (high)" : ""}`).join(", ") : "none"}.`);
      }),
    handTool<S>({ name: "list_leads", description: "The leads and where each stands.", input_schema: object({}) }, (_args, state) => ok(p(state).leads.map(leadLine).join("\n") || "No leads recorded yet.")),
    handTool<S>({ name: "note_evidence", description: "Record facts you confirmed, so they outlast the conversation's memory. Each: the section it is in (a section id you have read), the words that state it copied exactly, the fact in one sentence with its period, and the fact ids of its figures. The quote is checked against the section. Send several at once.",
      input_schema: object({ entries: { type: "array", items: object({ section: { type: "string" }, quote: { type: "string" }, statement: { type: "string" }, facts: strings }, ["section", "quote", "statement"]) } }, ["entries"]) },
      async (args, state) => {
        const s = p(state);
        const out: string[] = [];
        for (const raw of list(args.entries) as Array<Record<string, unknown>>) {
          const section = str(raw?.section), quote = str(raw?.quote).slice(0, 600), statement = str(raw?.statement).slice(0, 400);
          const known = s.texts[section] ?? (/#\d+$/.test(section) && await resolve(section, state) ? s.texts[section] : state.composer.sources[section] ? await sectionText(section, state) : null);
          if (!known) { out.push(`"${statement.slice(0, 40)}…": ${section || "the section"} is not a source you have read`); continue; }
          if (!quoteInText(quote, known)) { out.push(`"${statement.slice(0, 40)}…": the quote is not in ${section} word for word`); continue; }
          const entry: Evidence = { id: `E${s.evidence.length + 1}`, section, ordinal: -1, statement, quote, facts: list(raw?.facts).map(String).filter(f => FACT_ID.test(f)).slice(0, 8), origin: "session" };
          s.evidence.push(entry);
          out.push(`${entry.id}: recorded`);
        }
        return ok(out.join("\n") || "Nothing to record.");
      }),
    handTool<S>({name:"revise_evidence",description:"Correct one existing evidence note against the exact original note hash and pinned original quotation. Preserves the note id and never changes the archived parent checkpoint.",input_schema:object({id:{type:"string"},expectedOldHash:{type:"string"},section:{type:"string"},quote:{type:"string"},statement:{type:"string"},facts:strings},["id","expectedOldHash","section","quote","statement","facts"])},async(args,state)=>{
      const s=p(state),id=str(args.id),at=s.evidence.findIndex(note=>note.id===id);
      if(at<0)return fail("Existing evidence note required");
      if(await evidenceHash(s.evidence[at]!)!==str(args.expectedOldHash))return fail("Evidence note changed; exact original hash required");
      const section=str(args.section),quote=str(args.quote),statement=str(args.statement),facts=list(args.facts).map(String);
      const original=await sectionText(section, state);
      if(!statement||statement.length>400||!quote||quote.length>600||!original||!quoteInText(quote,original))return fail("Evidence correction requires the exact pinned original quotation and a bounded statement");
      for(const fact of facts)if(!FACT_ID.test(fact)||!await resolve(fact,state))return fail(`Unknown pinned evidence fact ${fact}`);
      await resolve(section,state);
      const entry:Evidence={...s.evidence[at]!,section,statement,quote,facts};s.evidence[at]=entry;
      return ok(JSON.stringify(entry));
    }),
    handTool<S>({ name: "read_evidence", description: "Read notes in full: by ids (E12, E40), or those whose statement holds a word. Each gives the statement, the section to cite, the exact words, fact ids and noteHash. Use that noteHash as expectedOldHash for revise_evidence; never guess it.", input_schema: object({ ids: strings, search: { type: "string" } }) },
      async (args, state) => {
        const s = p(state);
        const ids = new Set(list(args.ids).map(String)), word = str(args.search).toLowerCase();
        const found = s.evidence.filter(e => ids.size ? ids.has(e.id) : word ? `${e.statement} ${e.quote}`.toLowerCase().includes(word) : true).slice(0, 60);
        return ok(found.length ? (await Promise.all(found.map(async e => `${e.id} [cite as ${e.section}${e.ordinal >= 0 ? `#${e.ordinal}` : ""}] ${e.statement}\n  "${e.quote}"${e.facts.length ? `\n  facts: ${e.facts.join(", ")}` : ""}\n  noteHash: ${await evidenceHash(e)}`))).join("\n") : "No note matches.");
      }),
  ];

  return {
    tools, restore, resolve,
    figure: async (id, state) => { const s = p(state); return s.impactComputations?.[id] ? Object.values(s.impactComputations[id]!.values) : s.computed[id] ? [checkedComputed(id, state).value] : s.facts[id] ? [s.facts[id]!.value] : null; },
    read: (id, state) => {
      const s = p(state);
      if (s.computed[id]) return { title: `Computed: ${s.computed[id]!.label}`, text: computedText(checkedComputed(id, state)) };
      if (s.facts[id]) return { title: state.composer.sources[id]?.title ?? id, text: s.facts[id]!.text };
      if (s.texts[id] !== undefined) return { title: state.composer.sources[id]?.title ?? id, text: s.texts[id]! };
      return null;
    },
    precheck: (state) => {
      const s = p(state);
      const unitIssue = impactPrecheck(state);
      if (unitIssue) return unitIssue;
      if (!s.investmentChains?.length) return "Record at least one supported assumption-to-financial-impact chain with record_investment_impact. A specific unquantifiable gap is a valid result; do not invent a price.";
      if (!s.reportCard || s.reportCard.highlights.length < 2) return "Call set_report_card before finishing to record the overall directional signal and 2-4 source-grounded key points for the feed card.";
      if (deps.isEvolution && s.reportCardReviewed === false) return "Call set_report_card after evaluating the newly arrived material to confirm or update the feed card's overallSignal and highlights before finishing.";
      if (deps.isEvolution && !s.incomingRead) return "Read the newly arrived source material before updating or confirming the existing Artifact.";
      if (!s.markdownRead && !(deps.isEvolution && s.incomingRead)) return "Read this filing with read_filing_markdown before finishing.";
      if (!deps.isEvolution && snapshot.tables.length && !s.tablesFound) return "Use find_filing_tables to confirm the relevant CSV by its table name or description before finishing.";
      if (!deps.isEvolution && snapshot.tables.length && !s.tablesRead.length) return "Find and read the relevant archived CSV with find_filing_tables and read_filing_table before finishing.";
      const open = s.leads.filter(l => l.priority === "high" && !l.verdict);
      return open.length ? `these high-priority leads are not closed: ${open.map(l => l.id).join(", ")}. Close each with close_lead (highlight, risk, nothing unusual, or open with what is missing)` : null;
    },
    impactPrecheck,
    standing: (state) => {
      const s = p(state);

      const open = s.leads.filter(l => !l.verdict);
      return ` Notes on file: ${s.evidence.length} (read_evidence), results computed: ${Object.keys(s.computed).length}. Leads not closed: ${open.length ? open.slice(0, 12).map(l => `${l.id}${l.priority === "high" ? "!" : ""}`).join(", ") + (open.length > 12 ? "…" : "") : "none"}.`;
    },
    detail: (state) => {
      const s = p(state);
      const verdicts: Record<string, number> = {};
      for (const l of s.leads) verdicts[l.verdict ?? "not closed"] = (verdicts[l.verdict ?? "not closed"] ?? 0) + 1;
      const sources: Record<string, number> = {};
      for (const l of s.leads) sources[l.source] = (sources[l.source] ?? 0) + 1;
      return { investmentChains: s.investmentChains ?? [], reportCard: s.reportCard ?? null, material: snapshot.ref, reading: snapshot.coverage, tablesRead: s.tablesRead, leads: { total: s.leads.length, high: s.leads.filter(l => l.priority === "high").length, highOpen: s.leads.filter(l => l.priority === "high" && !l.verdict).length, verdicts, sources },
        notes: { total: s.evidence.length, session: s.evidence.filter(e => e.origin === "session").length }, computed: Object.keys(s.computed).length, factsCited: Object.keys(s.facts).length, charts: s.charted ?? [] };
    },
  };
}
