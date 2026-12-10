import assert from "node:assert/strict";
import test from "node:test";
import { packState, unpackState } from "../../ai/pi/state.ts";
import { checkBlock } from "../publishing/artifact-runtime/html.ts";
import { validateDiagramSvg } from "../publishing/artifact-runtime/diagram.ts";
import { extractArtifactTranslation } from "../publishing/artifact-runtime/localization.ts";
import { documentHtml, openComposer, toDocument, type ComposerState } from "../publishing/artifact/document.ts";
import { DEFAULT_ARTIFACT_RUBRIC, DEFAULT_VIEWPORTS, runStaticArtifactAudit } from "../visual-qa/index.ts";
import {
  blockContentDigest,
  blockRenderDigest,
  checkFactLock,
  consultStageDesigner,
  consultVisualQa,
  createAddDiagramTool,
  createStandaloneStudio,
  createStudioTools,
  documentContentDigest,
  documentRenderDigest,
  STUDIO_SECTOR_PRESETS,
  type StudioTransport,
} from "./index.ts";

const VALID_FLYWHEEL_SVG = `<svg viewBox="0 0 640 240" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="flowGrad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="var(--brand)" stop-opacity="0.2" />
      <stop offset="100%" stop-color="var(--chart-1)" stop-opacity="0.2" />
    </linearGradient>
    <marker id="arrowHead" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto">
      <path d="M0,0 L8,4 L0,8 Z" fill="var(--brand)" />
    </marker>
  </defs>
  <rect x="24" y="48" width="220" height="120" rx="12" fill="url(#flowGrad)" stroke="var(--border)" stroke-width="1.5" />
  <text x="134" y="102" text-anchor="middle" fill="var(--foreground)" font-size="14" font-weight="600">Cloud Backlog</text>
  <text x="134" y="126" text-anchor="middle" fill="var(--muted-foreground)" font-size="12">Multi-year demand</text>
  <line x1="252" y1="108" x2="380" y2="108" stroke="var(--brand)" stroke-width="2" marker-end="url(#arrowHead)" />
  <rect x="388" y="48" width="220" height="120" rx="12" fill="var(--card)" stroke="var(--border)" stroke-width="1.5" />
  <text x="498" y="102" text-anchor="middle" fill="var(--foreground)" font-size="14" font-weight="600">CapEx Deployment</text>
  <text x="498" y="126" text-anchor="middle" fill="var(--loss)" font-size="12">Near-term FCF drag</text>
</svg>`;

test("validateDiagramSvg allows safe theme-var SVG and rejects scripts, inline styles, and hardcoded colors", () => {
  const ok = validateDiagramSvg(VALID_FLYWHEEL_SVG);
  assert.deepEqual(ok.errors, []);
  assert.ok(ok.svg.includes('viewBox="0 0 640 240"'));
  assert.ok(ok.svg.includes("<linearGradient"));
  assert.ok(ok.svg.includes('markerWidth="8"'));

  const cases = [
    `<svg viewBox="0 0 100 100"><script>alert(1)</script></svg>`,
    `<svg viewBox="0 0 100 100"><rect x="0" y="0" width="10" height="10" onclick="x()" fill="var(--brand)" /></svg>`,
    `<svg viewBox="0 0 100 100"><rect x="0" y="0" width="10" height="10" style="fill:red" /></svg>`,
    `<svg viewBox="0 0 100 100"><rect x="0" y="0" width="10" height="10" fill="#ff0000" /></svg>`,
    `<svg viewBox="0 0 100 100"><foreignObject width="20" height="20"><div>hi</div></foreignObject></svg>`,
    `<svg width="100" height="100"><rect x="0" y="0" width="10" height="10" fill="var(--brand)" /></svg>`,
  ];
  for (const bad of cases) {
    const res = validateDiagramSvg(bad);
    assert.ok(res.errors.length > 0, `expected error for ${bad}`);
  }
});

test("checkBlock, documentHtml, and extractArtifactTranslation handle custom diagrams cleanly", () => {
  const composer = openComposer({
    kind: "filing-report",
    ticker: "ACME",
    subject: "earnings:2026-08-31",
    title: "Quarterly Filing Analysis",
    lang: "en",
  });
  composer.sources["f1"] = { title: "Q1 Filing", url: "https://example.com/q1", kind: "sec" };
  composer.diagrams = {
    flywheel: {
      id: "flywheel",
      title: "Backlog to CapEx Bridge",
      caption: "Remaining backlog drives infrastructure investment",
      svg: validateDiagramSvg(VALID_FLYWHEEL_SVG).svg,
    },
  };
  const checked = checkBlock(
    `<h2>Executive Summary</h2><p>Revenue reached <data value="14.2" data-ref="f1">\$14.2B</data>.</p><figure data-diagram="flywheel"></figure>`,
    { sourceUrl: id => composer.sources[id]?.url, charts: new Set(), diagrams: new Set(["flywheel"]) },
  );
  assert.deepEqual(checked.errors, []);
  composer.blocks.push({ id: "summary", title: checked.title, sources: checked.sources, html: checked.html, state: "passed" });

  const doc = toDocument(composer, 1);
  assert.equal(doc.diagrams?.length, 1);
  const renderedHtml = documentHtml(doc);
  assert.ok(renderedHtml.includes('<figure data-diagram="flywheel" data-slot="diagram"><svg'));
  assert.ok(renderedHtml.includes("<figcaption>Remaining backlog drives infrastructure investment</figcaption>"));

  const plan = extractArtifactTranslation(doc);
  const zhMap = new Map<string, string>();
  for (const unit of plan.units) {
    zhMap.set(unit.id, `ZH:${unit.text}`);
  }
  const translated = plan.apply(zhMap);
  assert.equal(translated.lang, "zh-CN");
  assert.ok(translated.diagrams?.[0]?.svg.includes("ZH:Cloud Backlog"));
  assert.ok(translated.diagrams?.[0]?.svg.includes('fill="var(--brand)"'));
  assert.ok(documentHtml(translated).includes("ZH:Remaining backlog drives infrastructure investment"));
});

test("dual fingerprint and checkFactLock preserve content invariants across layout refactors and diagrams", async () => {
  const before = {
    id: "summary",
    title: "Executive Summary",
    sources: ["f1"],
    html: `<h2>Executive Summary</h2><p>Revenue reached <data value="14.2" data-ref="f1">\$14.2B</data> with backlog expansion.</p>`,
  };
  const layoutPolished = {
    id: "summary",
    title: "Executive Summary",
    sources: ["f1"],
    html: `<h2>Executive Summary</h2><div class="grid gap-4 @md:grid-cols-2"><div class="border border-border p-4"><p>Revenue reached <data value="14.2" data-ref="f1">\$14.2B</data> with backlog expansion.</p></div><figure data-diagram="flywheel"></figure></div>`,
  };
  const lockOk = checkFactLock(before, layoutPolished);
  assert.equal(lockOk.ok, true, lockOk.reasons.join("; "));
  assert.equal(await blockContentDigest(before), await blockContentDigest(layoutPolished));
  assert.notEqual(
    await blockRenderDigest(before, {}, {}),
    await blockRenderDigest(layoutPolished, {}, { flywheel: { id: "flywheel", title: "Flywheel", svg: "<svg></svg>" } }),
  );

  const alteredNumber = {
    ...before,
    html: `<h2>Executive Summary</h2><p>Revenue reached <data value="15.0" data-ref="f1">\$15.0B</data> with backlog expansion.</p>`,
  };
  const lockBad = checkFactLock(before, alteredNumber);
  assert.equal(lockBad.ok, false);
  assert.ok(lockBad.reasons.length >= 1);
  assert.notEqual(await blockContentDigest(before), await blockContentDigest(alteredNumber));
});

test("multi-turn Stage Designer & Visual QA subagents collaborate on shared workspace without persisting base64 images", async () => {
  const state: { composer: ComposerState } = {
    composer: openComposer({
      kind: "filing-report",
      ticker: "ACME",
      subject: "earnings:2026-08-31",
      title: "Quarterly Analysis",
      lang: "en",
    }),
  };
  state.composer.sources["f1"] = { title: "Q1 10-Q Revenue", url: "https://example.com/10q", kind: "sec" };

  // Test createAddDiagramTool directly as well.
  const diagramTool = createAddDiagramTool<{ composer: ComposerState }>();
  const badDiagram = await diagramTool.execute({ id: "bad", title: "Bad", svg: "<svg></svg>" }, { state, signal: new AbortController().signal, recipe: "test", stage: (_n: string, w: () => Promise<unknown>) => w() } as never) as { error?: boolean };
  assert.equal(badDiagram.error, true);

  // Reuse the same save validation path via checkBlock & composer state.
  const saveBlock = async (id: string, html: string, afterId: string, _via: string, requireFactLock: boolean) => {
    const checked = checkBlock(html, {
      sourceUrl: ref => state.composer.sources[ref]?.url,
      charts: new Set(Object.keys(state.composer.charts)),
      diagrams: new Set(Object.keys(state.composer.diagrams ?? {})),
    });
    if (checked.errors.length) return { ok: false, observation: checked.errors.join("; ") };
    const candidate = { id, title: checked.title || id, sources: checked.sources, html: checked.html, state: "draft" as const };
    const existing = state.composer.blocks.find(b => b.id === id);
    if (requireFactLock) {
      if (!existing) return { ok: false, observation: "No new blocks in polish_layout_only." };
      const lock = checkFactLock(existing, candidate);
      if (!lock.ok) return { ok: false, observation: `Fact-Lock rejected: ${lock.reasons.join("; ")}` };
    }
    if (existing) Object.assign(existing, candidate);
    else {
      const idx = state.composer.blocks.findIndex(b => b.id === afterId);
      state.composer.blocks.splice(idx >= 0 ? idx + 1 : state.composer.blocks.length, 0, candidate);
    }
    return { ok: true, observation: `Saved "${id}".` };
  };

  // Turn 1: Lead Researcher publishes structured brief via set_research_brief tool, then Designer drafts HTML + SVG
  let designerTurn = 0;
  let designerReadBrief = false;
  const designerTransport: StudioTransport = async (req) => {
    designerTurn += 1;
    if (designerTurn === 1) {
      return {
        content: null,
        toolCalls: [
          { id: "dc-0", name: "read_brief", arguments: "{}" },
          { id: "dc-1", name: "add_diagram", arguments: JSON.stringify({ id: "flywheel", title: "Flywheel", svg: VALID_FLYWHEEL_SVG }) },
        ],
        finishReason: "tool_calls",
      };
    }
    if (designerTurn === 2) {
      const briefToolMsg = req.messages.find(m => m.role === "tool" && String(m.content).includes("Cloud backlog surged"));
      designerReadBrief = Boolean(briefToolMsg);
      return {
        content: null,
        toolCalls: [{
          id: "dc-2",
          name: "write_blocks",
          arguments: JSON.stringify({
            blocks: [{
              id: "summary",
              html: `<h2>Executive Summary</h2><p>Revenue reached <data value="14.2" data-ref="f1">\$14.2B</data>.</p><figure data-diagram="flywheel"></figure>`,
            }],
          }),
        }],
        finishReason: "tool_calls",
      };
    }
    if (designerTurn === 3) {
      return {
        content: null,
        toolCalls: [{
          id: "dc-3",
          name: "reply_to_lead",
          arguments: JSON.stringify({ reply: "Built summary block with flywheel diagram from Research Brief." }),
        }],
        finishReason: "tool_calls",
      };
    }
    // Second consultation (polish_layout_only): first attempt alters prose -> rejected by Fact-Lock!
    if (designerTurn === 4) {
      return {
        content: null,
        toolCalls: [{
          id: "dc-4",
          name: "edit_block",
          arguments: JSON.stringify({
            id: "summary",
            edits: [{ old: `\$14.2B`, new: `\$99.0B` }],
          }),
        }],
        finishReason: "tool_calls",
      };
    }
    if (designerTurn === 5) {
      const lastToolMsg = req.messages.at(-1);
      assert.ok(lastToolMsg && lastToolMsg.role === "tool" && String(lastToolMsg.content).includes("Fact-Lock rejected"));
      return {
        content: null,
        toolCalls: [{
          id: "dc-5",
          name: "edit_block",
          arguments: JSON.stringify({
            id: "summary",
            edits: [{
              old: `<p>Revenue reached <data value="14.2" data-ref="f1">\$14.2B</data>.</p><figure data-diagram="flywheel" data-slot="diagram"></figure>`,
              new: `<div class="grid gap-4 @md:grid-cols-2"><p>Revenue reached <data value="14.2" data-ref="f1">\$14.2B</data>.</p><figure data-diagram="flywheel" data-slot="diagram"></figure></div>`,
            }],
          }),
        }],
        finishReason: "tool_calls",
      };
    }
    return {
      content: null,
      toolCalls: [{
        id: "dc-6",
        name: "reply_to_lead",
        arguments: JSON.stringify({ reply: "Wrapped summary in responsive 2-column grid without touching facts." }),
      }],
      finishReason: "tool_calls",
    };
  };

  // Turn 2 & Turn 4: Visual QA Subagent (Round 1 finds issue, Round 2 passes and stamps renderPassDigest)
  let qaTurn = 0;
  let sawTransientImage = false;
  let qaReadBlockHtml = false;
  const qaTransport: StudioTransport = async (req) => {
    qaTurn += 1;
    if (qaTurn === 1) {
      return {
        content: null,
        toolCalls: [
          { id: "qc-1", name: "run_static_audit", arguments: "{}" },
          { id: "qc-2", name: "run_browser_probe", arguments: "{}" },
          { id: "qc-2b", name: "read_block_html", arguments: JSON.stringify({ id: "summary" }) },
        ],
        finishReason: "tool_calls",
      };
    }
    if (qaTurn === 2) {
      qaReadBlockHtml = req.messages.some(m => m.role === "tool" && String(m.content).includes("Executive Summary"));
      return {
        content: null,
        toolCalls: [{
          id: "qc-3",
          name: "inspect_screenshots",
          arguments: JSON.stringify({ keys: ["shot-1"] }),
        }],
        finishReason: "tool_calls",
      };
    }
    if (qaTurn === 3) {
      const last = req.messages.at(-1);
      if (last && last.role === "user" && Array.isArray(last.content)) {
        sawTransientImage = last.content.some(p => p.type === "image_url" && p.image_url.url.includes("R0lGOD"));
      }
      return {
        content: null,
        toolCalls: [{
          id: "qc-4",
          name: "submit_qa_report",
          arguments: JSON.stringify({
            scores: { layout: 6, hierarchy: 8, density: 8, consistency: 9, readability: 9 },
            summary: "Summary stacks paragraph above diagram on desktop; use side-by-side grid.",
            issues: [{
              block: "summary",
              severity: "major",
              viewport: DEFAULT_VIEWPORTS[0]!.name,
              problem: "Diagram sits unaligned below narrative on wide screens.",
              suggestion: "Place prose and diagram in a two-column @md:grid-cols-2 container.",
            }],
          }),
        }],
        finishReason: "tool_calls",
      };
    }
    if (qaTurn === 4) {
      return {
        content: null,
        toolCalls: [{ id: "qc-5", name: "run_browser_probe", arguments: "{}" }],
        finishReason: "tool_calls",
      };
    }
    return {
      content: null,
      toolCalls: [{
        id: "qc-6",
        name: "submit_qa_report",
        arguments: JSON.stringify({
          scores: { layout: 9, hierarchy: 9, density: 8, consistency: 9, readability: 9 },
          summary: "Responsive 2-column grid verified across desktop and mobile viewports.",
          issues: [],
        }),
      }],
      finishReason: "tool_calls",
    };
  };

  const studioTools = createStudioTools<{ composer: ComposerState }>({
    env: {} as never,
    ledger: { ticker: "ACME", runId: "run-1" },
    requiredBlocks: () => ["summary"],
    maxDesignerCalls: 2,
    maxQaCalls: 2,
    readSource: async () => null,
    saveBlock: (_s, id, html, after, via, lock) => saveBlock(id, html, after, via, lock),
    saveDraft: async () => ({ version: 1, hash: "hash-1" }),
    renderUrl: async () => "https://example.com/preview",
    designerTransport,
    qaTransport,
  });

  const setBriefTool = studioTools.find(t => t.name === "set_research_brief")!;
  const execCtx = { state, signal: new AbortController().signal, recipe: "test", stage: (_n: string, w: () => Promise<unknown>) => w() } as never;
  const briefRes = await setBriefTool.execute({
    headline: "Cloud backlog surged while CapEx compressed FCF",
    thesis: "Revenue backlog expanded sharply alongside elevated infrastructure outlays.",
    visualDirection: "Pair headline KPI with backlog-to-CapEx causal diagram.",
    sections: [{
      id: "summary",
      title: "Executive Summary",
      intent: "Show top-line figure and structural investment tension.",
      priority: "hero",
      keyPoints: ["Revenue reached $14.2B in the quarter."],
      keyFigures: [{ label: "Revenue", value: "$14.2B", ref: "f1" }],
      diagramIdeas: ["Backlog to CapEx flywheel"],
      sourceIds: ["f1"],
    }],
  }, execCtx) as { error?: boolean; observation: string };
  assert.equal(Boolean(briefRes.error), false);
  assert.equal(state.composer.studio?.brief?.sections.length, 1);

  const talkDesigner = studioTools.find(t => t.name === "talk_to_designer")!;
  const draftOut = await talkDesigner.execute({ message: "Author full report from brief.", mode: "draft" }, execCtx) as { observation: string };
  assert.equal(designerReadBrief, true);
  assert.ok(draftOut.observation.includes("Changed blocks: summary"));
  assert.ok(draftOut.observation.includes("Added diagrams: flywheel"));
  assert.deepEqual(runStaticArtifactAudit(state.composer), []);

  const beforePolishContentDigest = await documentContentDigest(state.composer);

  // Run QA round 1 via consultVisualQa with probeFn
  const probeMock = async () => ({
    passes: [],
    issues: [],
    covered: { [DEFAULT_VIEWPORTS[0]!.name]: ["summary"] },
    measured: { [DEFAULT_VIEWPORTS[0]!.name]: ["summary"] },
    metrics: {},
    shots: [{
      block: "summary",
      part: 1,
      height: 420,
      viewport: DEFAULT_VIEWPORTS[0]!.name,
      image: { mediaType: "image/jpeg" as const, base64: "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" },
    }],
    errors: [],
    unavailable: null,
  });

  const qaRes = await consultVisualQa({
    env: {} as never,
    state: state.composer,
    ledger: { ticker: "ACME", runId: "run-1" },
    rubric: DEFAULT_ARTIFACT_RUBRIC,
    saveDraft: async () => ({ version: 1, hash: "hash-1" }),
    renderUrl: async () => "https://example.com/preview",
    probeFn: probeMock,
    transport: qaTransport,
  });
  assert.equal(sawTransientImage, true);
  assert.equal(qaReadBlockHtml, true);
  assert.equal(qaRes.report.id, "qa-1");
  assert.equal(qaRes.report.passed, false);
  assert.equal(state.composer.studio?.renderPassDigest, null);
  assert.equal(state.composer.studio?.qaReports.length, 1);

  // Confirm base64 payload was NOT persisted into studio session history!
  const serializedSession = JSON.stringify(state.composer.studio);
  assert.equal(serializedSession.includes("R0lGOD"), false);
  assert.ok(serializedSession.includes("inspected screenshots:"));

  // Turn 3: Designer receives QA feedback in polish_layout_only mode
  const polishOut = await talkDesigner.execute({
    message: `Fix ${qaRes.report.id}: put prose and diagram into a 2-column grid without altering text.`,
    focusBlocks: ["summary"],
    mode: "polish_layout_only",
  }, execCtx) as { observation: string };
  assert.ok(polishOut.observation.includes("Content/facts modified: no"));
  assert.equal(await documentContentDigest(state.composer), beforePolishContentDigest);

  // Turn 4: QA re-verifies and stamps renderPassDigest
  const qaRes2 = await consultVisualQa({
    env: {} as never,
    state: state.composer,
    ledger: { ticker: "ACME", runId: "run-1" },
    rubric: DEFAULT_ARTIFACT_RUBRIC,
    saveDraft: async () => ({ version: 2, hash: "hash-2" }),
    renderUrl: async () => "https://example.com/preview",
    probeFn: probeMock,
    transport: qaTransport,
  });
  assert.equal(qaRes2.report.id, "qa-2");
  assert.equal(qaRes2.report.passed, true);
  assert.equal(state.composer.studio?.renderPassDigest, await documentRenderDigest(state.composer));

  // Confirm Pi state pack/unpack preserves full studio dialogue cleanly
  const roundTripped = unpackState<{ composer: ComposerState }>(packState(state));
  assert.equal(roundTripped.composer.studio?.designerSession?.calls, 2);
  assert.equal(roundTripped.composer.studio?.qaSession?.calls, 2);
  assert.equal(roundTripped.composer.studio?.brief?.headline, "Cloud backlog surged while CapEx compressed FCF");

  // Confirm consultation cap enforcement
  const cappedOut = await talkDesigner.execute({ message: "Another tweak", mode: "polish_layout_only" }, execCtx) as { error?: boolean; observation: string };
  assert.equal(cappedOut.error, true);
  assert.ok(cappedOut.observation.includes("limit reached"));
});

test("Stage Designer & Visual QA subagents reuse cleanly across other sectors via createStandaloneStudio", async () => {
  assert.equal(Object.keys(STUDIO_SECTOR_PRESETS).length, 7);

  for (const [kind, requiredId] of [["macro-brief", "summary"], ["business-guide", "overview"]] as const) {
    let dTurn = 0;
    const designerTransport: StudioTransport = async () => {
      dTurn += 1;
      if (dTurn === 1) {
        return {
          content: null,
          toolCalls: [
            { id: "d1", name: "add_diagram", arguments: JSON.stringify({ id: "channel", title: "Causal Flow", svg: VALID_FLYWHEEL_SVG }) },
            {
              id: "d2",
              name: "write_blocks",
              arguments: JSON.stringify({
                blocks: [{
                  id: requiredId,
                  html: `<h2>Sector Overview</h2><p>Core metric stands at <data value="4.5" data-ref="m1">4.5%</data>.</p><figure data-diagram="channel"></figure>`,
                }],
              }),
            },
          ],
          finishReason: "tool_calls",
        };
      }
      return {
        content: null,
        toolCalls: [{ id: "d3", name: "reply_to_lead", arguments: JSON.stringify({ reply: `Drafted ${kind} visual report.` }) }],
        finishReason: "tool_calls",
      };
    };

    const qaTransport: StudioTransport = async () => ({
      content: null,
      toolCalls: [{
        id: "q1",
        name: "submit_qa_report",
        arguments: JSON.stringify({
          scores: { layout: 9, hierarchy: 9, density: 9, consistency: 9, readability: 9 },
          summary: `${kind} passed visual review.`,
          issues: [],
        }),
      }],
      finishReason: "tool_calls",
    });

    const studio = createStandaloneStudio({
      env: {} as never,
      kind,
      ticker: kind === "macro-brief" ? "MACRO" : "ACME",
      subject: `${kind}:2026-Q4`,
      title: `${kind} analysis`,
      compileCss: async classes => `/* classes:${classes.length} */`,
      validateClasses: async () => [],
      probeFn: async (_url, blocks) => ({
        passes: [],
        issues: [],
        covered: { [DEFAULT_VIEWPORTS[0]!.name]: [...blocks] },
        measured: { [DEFAULT_VIEWPORTS[0]!.name]: [...blocks] },
        metrics: {},
        shots: [],
        errors: [],
        unavailable: null,
      }),
      designerTransport,
      qaTransport,
    });

    studio.registerSource("m1", { title: "Primary Release", url: "https://example.com/macro", kind: "data" });
    studio.setResearchBrief({
      headline: `${kind} headline`,
      thesis: `${kind} thesis`,
      sections: [{
        id: requiredId,
        title: "Sector Overview",
        intent: "Present key causal flow cleanly.",
        priority: "hero",
        keyPoints: ["Core metric stands at 4.5%."],
        sourceIds: ["m1"],
      }],
    });

    const dRes = await studio.talkToDesigner({ message: "Build from brief.", mode: "draft" });
    assert.deepEqual(dRes.changedBlocks, [requiredId]);

    const qaRes = await studio.talkToVisualQa();
    assert.equal(qaRes.report.passed, true);

    const built = await studio.compile();
    assert.equal(built.document.kind, kind);
    assert.deepEqual(built.missingRequired, []);
    assert.deepEqual(built.staticIssues, []);
    assert.ok(built.html.includes(`<article data-artifact="${kind}"`));
    assert.ok(built.html.includes('<figure data-diagram="channel" data-slot="diagram"><svg'));
  }
});
