import assert from "node:assert/strict";
import test from "node:test";
import { createInMemoryWorkspace, mountWorkspaceFiles } from "../../../ai/computer/index.ts";
import type { MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";
import type { FilingSpec } from "./filing-spec.ts";
import {
  buildFilingWorkspaceFiles,
  previewFilingDeliverables,
  recordFilingPreview,
  verifyFilingAtFinish,
  verifyFilingDeliverables,
  type FilingVerifyContext,
} from "./pi-pipeline.ts";
import { profileById } from "./profiles.ts";

function sampleSnapshot(): MaterialSnapshot {
  return {
    format: "filing-material.index.v2",
    ref: { ticker: "ACME", accession: "0000001-26-000001", version: "1" },
    filing: {
      ticker: "ACME",
      cik: "0000000001",
      companyName: "Acme Corp",
      form: "10-Q",
      filedAt: "2026-10-30",
      acceptedAt: "2026-10-30T20:00:00Z",
      reportDate: "2026-09-30",
      accession: "0000001-26-000001",
      primaryDocument: "acme-10q.htm",
      documentUrl: "https://archive.example.test/acme-10q.htm",
      indexUrl: "https://archive.example.test/index.html",
      items: "",
    },
    createdAt: "2026-10-30T20:05:00Z",
    documents: [
      {
        id: "d1",
        filename: "acme-10q.htm",
        type: "10-Q",
        url: "https://archive.example.test/acme-10q.htm",
        contentType: "text/html",
        rawKey: "raw/acme-10q.htm",
        sha256: "abc123",
        bytes: 120,
        container: null,
      },
    ],
    markdown: { key: "md/acme-10q.md", bytes: 120, chars: 120 },
    toc: [],
    blocks: [
      {
        id: "b_mdna",
        documentId: "d1",
        filename: "acme-10q.htm",
        sourceUrl: "https://archive.example.test/acme-10q.htm",
        title: "MD&A",
        path: ["Item 2", "MD&A"],
        kind: "paragraph",
        tableId: null,
        locator: { start: 0, end: 120, page: null },
        range: null,
        storage: "inline",
        text: "Revenue reached $1,200 million and operating income reached $300 million in Q3.",
      },
    ],
    tables: [],
    facts: [
      {
        factId: "f_rev",
        passageId: "b_mdna",
        ordinal: 1,
        row: null,
        col: null,
        label: "Revenue",
        concept: "Revenues",
        dimensions: "",
        periodStart: "2026-07-01",
        periodEnd: "2026-09-30",
        periodMonths: 3,
        value: 1200,
        shown: "$1,200M",
        unit: "USD_millions",
        tagged: true,
      },
      {
        factId: "f_prior", passageId: "b_mdna", ordinal: 3, row: null, col: null,
        label: "Revenue", concept: "Revenues", dimensions: "", periodStart: "2026-04-01",
        periodEnd: "2026-06-30", periodMonths: 3, value: 1100, shown: "$1,100M", unit: "USD_millions", tagged: true,
      },
      {
        factId: "f_opinc",
        passageId: "b_mdna",
        ordinal: 2,
        row: null,
        col: null,
        label: "Operating Income",
        concept: "OperatingIncomeLoss",
        dimensions: "",
        periodStart: "2026-07-01",
        periodEnd: "2026-09-30",
        periodMonths: 3,
        value: 300,
        shown: "$300M",
        unit: "USD_millions",
        tagged: true,
      },
    ],
    coverage: {
      expectedDocuments: 1,
      archivedDocuments: 1,
      documents: [],
      sourceBlocks: 1,
      retainedBlocks: 1,
      duplicates: [],
      excluded: [],
      tableCells: 0,
      checkedCells: 0,
      issues: [],
    },
    attachments: [],
  };
}

function sampleSpec(mode: "rewrite" | "evolve" = "rewrite"): FilingSpec {
  const snapshot = sampleSnapshot();
  return {
    ticker: "ACME",
    profile: "periodic",
    mode,
    sessionId: "sess-acme-1",
    jobId: "job-acme-1",
    jobVersion: "pi.v1",
    requestedBy: "manual",
    material: snapshot.ref,
    filing: {
      ticker: "ACME",
      cik: "0000000001",
      cikNumber: 1,
      companyName: "Acme Corp",
      form: "10-Q",
      filingDate: "2026-10-30",
      acceptedAt: "2026-10-30T20:00:00Z",
      reportDate: "2026-09-30",
      accessionNumber: snapshot.ref.accession,
      primaryDocument: "acme-10q.htm",
      documentUrl: snapshot.filing.documentUrl,
      indexUrl: snapshot.filing.indexUrl,
      description: "10-Q",
      items: "",
    },
  };
}

function setupCtx(mode: "rewrite" | "evolve" = "rewrite"): FilingVerifyContext {
  const snapshot = sampleSnapshot();
  const spec = sampleSpec(mode);
  const profile = profileById("periodic");
  const built = buildFilingWorkspaceFiles({ spec, profile, snapshot });
  return {
    spec,
    profile,
    materialRef: snapshot.ref,
    priorRefs: [],
    sourceProvenance: built.sourceProvenance,
    validSourceSet: new Set(built.validSourceRefs),
  };
}

async function seedValidDeliverables(ws: ReturnType<typeof createInMemoryWorkspace>) {
  await mountWorkspaceFiles(ws.fs, [
    {
      path: "/workspace/out/calc.mjs",
      content: `export default async function () {
        return {
          computations: [
            {
              id: "calc_op_margin",
              label: "Q3 Operating Margin",
              codeSnippet: "round((op_income / revenue) * 100, 1)",
              value: 25,
              unit: "percent",
              inputs: [{ ref: "f_opinc" }, { ref: "f_rev" }],
            },
          ],
        };
      }`,
    },
    {
      path: "/workspace/out/charts/rev-trend.json",
      content: JSON.stringify({
        id: "rev-trend",
        title: "Quarterly Revenue",
        aspect: "wide",
        span: "quarter",
        mark: "bar",
        sourceIds: ["f_rev", "f_prior"],
        series: [
          {
            id: "rev",
            label: "Revenue",
            unit: "USD",
            currency: "USD",
            points: [
              { end: "2026-06-30", value: 1_100_000_000 },
              { end: "2026-09-30", value: 1_200_000_000 },
            ],
          },
        ],
      }),
    },
    {
      path: "/workspace/out/meta.json",
      content: JSON.stringify({
        title: "Margin expansion lifts operating leverage",
        category: "earnings_update",
        reportCard: {
          overallSignal: { direction: "up", strength: 2 },
          highlights: [
            { signal: "positive", text: "Operating margin reached 25.0%", sourceIds: ["calc_op_margin", "f_rev"] },
          ],
        },
        investmentChains: [
          {
            id: "chain-margin",
            priorAssumption: "Operating margin 23%",
            newEvidence: "Operating margin reached 25%",
            revisedAssumption: "Operating margin sustains near 25%",
            financialEffect: "Higher EBIT conversion",
            valuationEffect: "Supports cash flow multiple",
            quantificationStatus: "quantifiable",
            sourceIds: ["f_rev", "f_opinc"],
            computationRefs: ["calc_op_margin"],
            missingInputs: [],
            counterEvidence: "Input costs may rise",
            verification: "Track Q4 margin",
            window: "2026-Q4",
          },
        ],
      }),
    },
    {
      path: "/workspace/out/blocks/summary.html",
      content: `<h2>Margin expansion lifts operating leverage</h2><p>Revenue reached <data value="1200" data-ref="f_rev" data-origin="source">$1,200M</data> with a <data value="25" data-ref="calc_op_margin" data-origin="computed">25.0%</data> margin.</p>`,
    },
    {
      path: "/workspace/out/blocks/highlights.html",
      content: `<h2>Revenue and operating income expanded</h2><p>Operating income hit <data value="300" data-ref="f_opinc" data-origin="source">$300M</data>.</p><figure data-chart="rev-trend"></figure>`,
    },
    {
      path: "/workspace/out/blocks/risks.html",
      content: `<h2>Margin durability depends on cost discipline</h2><p>Key assumptions carry execution risk (<a data-source="b_mdna">MD&amp;A</a>).</p>`,
    },
    {
      path: "/workspace/out/blocks/overlooked.html",
      content: `<h2>Footnotes highlight working capital focus</h2><p>Details documented in <a data-source="b_mdna">MD&amp;A</a>.</p>`,
    },
    {
      path: "/workspace/out/blocks/versus-prior.html",
      content: `<h2>Operating profitability tracked higher sequentially</h2><p>Margin stood at <data value="25" data-ref="calc_op_margin" data-origin="computed">25.0%</data>.</p>`,
    },
    {
      path: "/workspace/out/blocks/what-to-watch.html",
      content: `<h2>Monitor fourth quarter margin sustainability</h2><p>Watch revenue progression (<a data-source="b_mdna">MD&amp;A</a>).</p>`,
    },
  ]);
}

test("verifyFilingDeliverables validates calc.mjs, dual-track provenance, and compiled charts", async () => {
  const ws = createInMemoryWorkspace();
  const ctx = setupCtx("rewrite");
  await seedValidDeliverables(ws);

  const res = await verifyFilingDeliverables(ws, ctx);
  assert.equal(res.ok, true, res.errors.join("; "));
  assert.ok(res.assembled?.doc);
  assert.equal(res.assembled?.composer?.dataProvenance?.calc_op_margin?.origin, "computed");
  assert.equal(res.assembled?.composer?.dataProvenance?.f_rev?.origin, "source");
  assert.ok(res.assembled?.composer?.charts["rev-trend"]?.svg.includes("<svg"));

  const preview = await previewFilingDeliverables(ws, { BROWSER: undefined }, ctx);
  assert.equal(preview.ok, true);
  assert.equal(preview.browserAvailable, false);
});

test("verifyFilingDeliverables rejects missing calc.mjs or tampered computations.json", async () => {
  const ws = createInMemoryWorkspace();
  const ctx = setupCtx("rewrite");
  await seedValidDeliverables(ws);

  await ws.fs.writeFile(
    "/workspace/out/computations.json",
    JSON.stringify([
      {
        id: "calc_op_margin",
        label: "Q3 Operating Margin",
        codeSnippet: "round((op_income / revenue) * 100, 1)",
        value: 31,
        unit: "percent",
        inputs: [{ ref: "f_opinc" }, { ref: "f_rev" }],
      },
    ]),
  );

  const tampered = await verifyFilingDeliverables(ws, ctx);
  assert.equal(tampered.ok, false);
  assert.ok(tampered.errors.some((e) => e.includes("Re-execution mismatch")));
});

test("verifyFilingDeliverables rejects unknown data-ref and supports evolve noRevision", async () => {
  const ws = createInMemoryWorkspace();
  const ctx = setupCtx("rewrite");
  await seedValidDeliverables(ws);
  await ws.fs.writeFile(
    "/workspace/out/blocks/risks.html",
    `<h2>Cost risk</h2><p>Bad fact <data value="99" data-ref="f_missing" data-origin="source">$99M</data>.</p>`,
  );

  const badRef = await verifyFilingDeliverables(ws, ctx);
  assert.equal(badRef.ok, false);
  assert.ok(badRef.errors.some((e) => e.includes("f_missing")));

  const evolveWs = createInMemoryWorkspace();
  const evolveCtx = setupCtx("evolve");
  await evolveWs.fs.writeFile(
    "/workspace/out/meta.json",
    JSON.stringify({
      noRevision: {
        reason: "Prepared remarks repeat 10-Q figures without new drivers or guidance changes.",
        checkedSources: ["0000001-26-000001"],
      },
    }),
  );
  const noRev = await verifyFilingDeliverables(evolveWs, evolveCtx);
  assert.equal(noRev.ok, true, noRev.errors.join("; "));
  assert.ok(noRev.assembled?.noRevision);
});

test("verifyFilingDeliverables enforces missingFactors on explicit partial_data_insufficient bailout", async () => {
  const ws = createInMemoryWorkspace();
  const ctx = setupCtx("rewrite");
  await seedValidDeliverables(ws);

  const metaObj = JSON.parse(await ws.fs.readFile("/workspace/out/meta.json", "utf8")) as Record<string, unknown>;
  await ws.fs.writeFile("/workspace/out/meta.json", JSON.stringify({ ...metaObj, status: "partial_data_insufficient", missingFactors: [] }));
  const emptyBail = await verifyFilingDeliverables(ws, ctx);
  assert.equal(emptyBail.ok, false);
  assert.ok(emptyBail.errors.some((e) => e.includes("missingFactors")));

  await ws.fs.writeFile(
    "/workspace/out/meta.json",
    JSON.stringify({ ...metaObj, status: "partial_data_insufficient", missingFactors: ["Segment unit volume omitted in filing"] }),
  );
  const validBail = await verifyFilingDeliverables(ws, ctx);
  assert.equal(validBail.ok, true, validBail.errors.join("; "));
  assert.equal(validBail.assembled?.metaStatus, "partial_data_insufficient");
  assert.deepEqual(validBail.assembled?.missingFactors, ["Segment unit volume omitted in filing"]);
});

test("verifyFilingDeliverables resolves dynamically mounted operator & web sources", async () => {
  const { appendOperatorSources, prepareOperatorSupplements } = await import("../../../ai/computer/index.ts");
  const { buildResumeFollowUpPrompt } = await import("./start.ts");

  const ws = createInMemoryWorkspace();
  const ctx = setupCtx("rewrite");
  await seedValidDeliverables(ws);

  const sups = await prepareOperatorSupplements(
    [{ title: "IR Call Clarification", url: "https://ir.acme.test/q3-notes", content: "Tooling yield improves next quarter." }],
    "2026-12-11T09:00:00.000Z",
  );
  const supRef = sups[0]!.ref;
  const webRef = "w_deadbeef1234";
  await appendOperatorSources(ws.fs, [
    ...sups,
    {
      ref: webRef,
      kind: "web",
      title: "Industry Brief",
      url: "https://news.example.com/brief",
      path: `/workspace/in/operator/web_${webRef}.md`,
      addedAt: "2026-12-11T09:02:00.000Z",
      content: "# Industry Brief\nLead times stabilizing.\n",
    },
  ]);

  await ws.fs.writeFile(
    "/workspace/out/blocks/what-to-watch.html",
    `<h2>Monitor fourth quarter margin sustainability</h2><p>Watch revenue progression (<a data-source="b_mdna">MD&amp;A</a>, <a data-source="${supRef}">IR Call</a>, <a data-source="${webRef}">Industry Brief</a>).</p>`,
  );

  const verified = await verifyFilingDeliverables(ws, ctx);
  assert.equal(verified.ok, true, verified.errors.join("; "));
  const sources = verified.assembled?.doc?.sources ?? [];
  assert.equal(sources.find((s) => s.id === supRef)?.kind, "data");
  assert.equal(sources.find((s) => s.id === webRef)?.kind, "web");

  const prompt = buildResumeFollowUpPrompt({
    guidance: "Recheck gross margin guidance.",
    fetchUrls: ["https://news.example.com/followup"],
    webSearchQueries: ["Q4 yield ramp commentary"],
    mountedSupplements: sups,
  });
  assert.ok(prompt?.includes("Recheck gross margin guidance."));
  assert.ok(prompt?.includes("https://news.example.com/followup"));
  assert.ok(prompt?.includes("Q4 yield ramp commentary"));
  assert.ok(prompt?.includes(supRef));
});

test("verifyFilingDeliverables enforces table-container and accordion data-slot markup", async () => {
  const ws = createInMemoryWorkspace();
  const ctx = setupCtx("rewrite");
  await seedValidDeliverables(ws);

  await ws.fs.writeFile(
    "/workspace/out/blocks/highlights.html",
    `<h2>Revenue and operating income expanded</h2><div class="overflow-x-auto"><table><thead><tr><th>Metric</th><th>Q3</th></tr></thead><tbody><tr><td>Revenue</td><td><data value="1200" data-ref="f_rev" data-origin="source">$1,200M</data></td></tr></tbody></table></div><figure data-chart="rev-trend"></figure>`,
  );
  const badTable = await verifyFilingDeliverables(ws, ctx);
  assert.equal(badTable.ok, false);
  assert.ok(badTable.errors.some((e) => e.includes("table-container")));

  await seedValidDeliverables(ws);
  await ws.fs.writeFile(
    "/workspace/out/blocks/overlooked.html",
    `<h2>Footnotes highlight working capital focus</h2><div data-slot="accordion" data-type="multiple"><div class="accordion-item"><div class="accordion-trigger">Item</div><div class="accordion-content"><p>Note (<a data-source="b_mdna">MD&amp;A</a>)</p></div></div></div>`,
  );
  const badAccordionClass = await verifyFilingDeliverables(ws, ctx);
  assert.equal(badAccordionClass.ok, false);
  assert.ok(badAccordionClass.errors.some((e) => e.includes("accordion")));

  await ws.fs.writeFile(
    "/workspace/out/blocks/overlooked.html",
    `<h2>Footnotes highlight working capital focus</h2><div data-slot="accordion" data-type="multiple"><div data-slot="accordion-item"><div data-slot="accordion-trigger">Item</div><div data-slot="accordion-content"><p>Note (<a data-source="b_mdna">MD&amp;A</a>)</p></div></div></div>`,
  );
  const badAccordionTag = await verifyFilingDeliverables(ws, ctx);
  assert.equal(badAccordionTag.ok, false);
  assert.ok(badAccordionTag.errors.some((e) => e.includes("<button data-slot=\"accordion-trigger\">")));

  await ws.fs.writeFile(
    "/workspace/out/blocks/highlights.html",
    `<h2>Revenue and operating income expanded</h2><div data-slot="table-container" data-pattern="compare"><table data-slot="table"><thead><tr><th>Metric</th><th>Q3</th></tr></thead><tbody><tr><td>Revenue</td><td><data value="1200" data-ref="f_rev" data-origin="source">$1,200M</data></td></tr></tbody></table></div><figure data-chart="rev-trend"></figure>`,
  );
  await ws.fs.writeFile(
    "/workspace/out/blocks/overlooked.html",
    `<h2>Footnotes highlight working capital focus</h2><div data-slot="accordion" data-type="multiple" data-pattern="disclosure-list"><div data-slot="accordion-item" data-value="k1"><button data-slot="accordion-trigger"><span>Working capital</span><small>$1,200M</small></button><div data-slot="accordion-content"><p>Detail in <a data-source="b_mdna">MD&amp;A</a>.</p></div></div></div>`,
  );
  const validSlots = await verifyFilingDeliverables(ws, ctx);
  assert.equal(validSlots.ok, true, validSlots.errors.join("; "));
});

test("verifyFilingDeliverables blocks magnitude mismatch, 3M/9M period mix, codeSnippet drift, and stripped links", async () => {
  const { computationProvenanceIssues, sourceFactMagnitudeIssue } = await import("./pi-pipeline.ts");

  const magErr = sourceFactMagnitudeIssue(
    { ref: "f_rev", value: "518000", text: "$518B" },
    { origin: "source", ref: "f_rev", label: "Revenue", shown: "$1,200M", valueBase: 1_200_000_000, url: "https://example.test" },
  );
  assert.ok(magErr && magErr.includes("does not match cited fact"));

  const periodMixErr = computationProvenanceIssues(
    {
      id: "calc_ocf_to_ni",
      label: "Nine-month OCF to net income",
      codeSnippet: "round(122675 / 183297 * 100, 2)",
      value: 66.93,
      unit: "percent",
      inputs: [{ ref: "f_ocf_9m" }, { ref: "f_ni_3m" }],
    },
    {
      f_ocf_9m: { origin: "source", ref: "f_ocf_9m", label: "OCF", period: "9 months to 2026-10-25", url: "https://example.test" },
      f_ni_3m: { origin: "source", ref: "f_ni_3m", label: "Net income", period: "3 months to 2026-10-25", url: "https://example.test" },
    },
  );
  assert.ok(periodMixErr.some((e) => e.includes("mixes 9-month input")));

  const snippetDriftErr = computationProvenanceIssues(
    {
      id: "calc_gross_margin_q2",
      label: "Q2 gross margin",
      codeSnippet: "round(72142 / 96221 * 100, 2)",
      value: 75,
      unit: "percent",
      inputs: [{ ref: "f_rev" }],
    },
    {},
  );
  assert.ok(snippetDriftErr.some((e) => e.includes("74.98")));

  const ws = createInMemoryWorkspace();
  const ctx = setupCtx("rewrite");
  await seedValidDeliverables(ws);
  await ws.fs.writeFile(
    "/workspace/out/blocks/risks.html",
    `<h2>Cost risk</h2><p>Margin risk (gross margin commentary) and controls (board investigation).</p>`,
  );
  await ws.fs.writeFile(
    "/workspace/out/blocks/overlooked.html",
    `<h2>Footnotes highlight working capital</h2><p>Guarantees described in note (guarantee mechanics).</p>`,
  );
  await ws.fs.writeFile(
    "/workspace/out/blocks/what-to-watch.html",
    `<h2>Monitor fourth quarter margin</h2><p>Watch revenue progression (receivables commentary).</p>`,
  );
  const strippedLinks = await verifyFilingDeliverables(ws, ctx);
  assert.equal(strippedLinks.ok, false);
  assert.ok(strippedLinks.errors.some((e) => e.includes("0 clickable <a data-source")));
});

test("chart documentHtml deduplicates figcaption, formatFigure pads decimals, and renderChartSvg dashes forecast segment", async () => {
  const { documentHtml } = await import("../../../foundation/publishing/artifact/document.ts");
  const { formatFigure } = await import("../../../foundation/publishing/lens/format.ts");
  const { compilePoints } = await import("../../../foundation/publishing/lens/compile.ts");
  const { renderChartSvg } = await import("../../../foundation/publishing/lens/render.ts");

  assert.equal(formatFigure(75, "percent", null), "75.0%");

  const compiled = compilePoints(
    {
      id: "margin-trend",
      title: "Gross and operating margin, actual vs Q4 guide",
      aspect: "wide",
      span: "quarter",
      mark: "line",
      series: [
        {
          id: "gm",
          label: "GAAP gross margin",
          unit: "percent",
          currency: null,
          points: [
            { end: "Q2 FY27", value: 75.0 },
            { end: "Q3 FY27", value: 74.8 },
            { end: "Q4 FY27 guide", value: 71.5 },
          ],
        },
      ],
    },
    "en",
  );
  assert.ok(compiled.chart);
  const svg = renderChartSvg(compiled.chart!, { width: 640, height: 320 }, { still: true, locale: "en" });
  assert.ok(svg.includes("line forecast"), "Expected dashed forecast line class for Q4 FY27 guide");
  assert.ok(svg.includes("75.0%"), "Expected consistent 1-decimal percentage label 75.0%");

  const docHtml = documentHtml({
    kind: "filing-report",
    ticker: "TEST",
    subject: "10-Q:2026-10-25",
    version: 1,
    lang: "en",
    blocks: [{ id: "highlights", title: "Highlights", sources: [], html: `<h2>Highlights</h2><figure data-chart="margin-trend"></figure>`, state: "passed" }],
    charts: [{ id: "margin-trend", title: "Gross and operating margin, actual vs Q4 guide", svg, points: [], compiled: compiled.chart! }],
  });
  assert.ok(!docHtml.includes("<figcaption>Gross and operating margin, actual vs Q4 guide</figcaption>"));
});

test("reported values, chart points and independent arithmetic must match frozen facts", async () => {
  for (const variation of ["sign","scale","shown","chart","chain","formula"]) {
    const ws = createInMemoryWorkspace();
    await seedValidDeliverables(ws);
    const change = async (file:string, mutate:(s:string)=>string) => {
      const path = "/workspace/out/"+file;
      await ws.fs.writeFile(path,mutate(await ws.fs.readFile(path,"utf8")));
    };
    if (variation === "sign") await change("blocks/summary.html",s=>s.replace('"1200"','"-1200"').replace("$1,200M","-$1,200M"));
    if (variation === "scale") await change("blocks/summary.html",s=>s.replace("$1,200M","$1,200B"));
    if (variation === "shown") await change("blocks/summary.html",s=>s.replace("$1,200M","$8,000M"));
    if (variation === "chart") await change("charts/rev-trend.json",s=>s.replace("1200000000","9999999999"));
    if (variation === "chain") await change("meta.json",s=>s.replace('["f_rev","f_opinc"]',"[]"));
    if (variation === "formula") {
      await change("calc.mjs",s=>s.replace("value: 25","value: 95"));
      for (const path of ["blocks/summary.html","blocks/versus-prior.html","meta.json"]) await change(path,s=>s.replaceAll("25","95"));
    }
    const result=await verifyFilingDeliverables(ws,setupCtx());
    assert.equal(result.ok,false,variation);
  }
});

test("focused facts retain period, scale, identifiers and a continuation cursor", async () => {
  const {lookupFacts}=await import("./pi-pipeline.ts");
  const snapshot=sampleSnapshot();
  const hit=lookupFacts([snapshot],{query:"Revenue",months:3,end:"2026-09-30"});
  assert.equal(hit.items?.[0]?.valueBase,1200000000);
  assert.equal(hit.items?.[0]?.ref,"f_rev");
  assert.equal(hit.total,1);
  assert.equal(lookupFacts([snapshot],{query:"revenue",months:9}).total,0);
  assert.equal(lookupFacts(Array(9).fill(snapshot),{query:"Revenue"}).nextOffset,12);
});

test("do not compare growth on different bases or accept a ratio with missing operands", async () => {
  const {mixedGrowthComparison,computationProvenanceIssues}=await import("./pi-pipeline.ts");
  assert.equal(mixedGrowthComparison("Sales grew 10% sequentially against cost growth of 18% year over year."),true);
  assert.equal(mixedGrowthComparison("Sales grew 10% sequentially and 18% year over year."),false);
  const ctx=setupCtx();
  const rec={id:"ratio",label:"Profit margin",unit:"percent",codeSnippet:"round(profit / revenue * 100, 2)",inputs:[{ref:"f_rev"}],value:25};
  assert.match(computationProvenanceIssues(rec,ctx.sourceProvenance).join(" "),/distinct original reference/);
  assert.deepEqual(computationProvenanceIssues({...rec,inputs:[{ref:"f_opinc"},{ref:"f_rev"}]},ctx.sourceProvenance),[]);
});

test("Pi mounts current and comparison source slices without fetching Markdown, and resolves each original by ref", async () => {
  const { filingPiLoader } = await import("./pi-pipeline.ts");
  const { materialSnapshotKey } = await import("../../../foundation/filing-material/store.ts");
  const { sha256 } = await import("../../../lib/sha256.ts");
  const current = sampleSnapshot();
  const prior = sampleSnapshot();
  prior.ref.accession = prior.filing.accession = "0000001-26-000000";
  prior.ref.version = "older";
  prior.blocks[0]!.id = "b_previous";
  prior.facts = [{ ...prior.facts[0]!, passageId: "b_previous", factId: "f_previous", tagged: false }];
  const spec = sampleSpec();
  spec.shadow = true;
  spec.isolatedEvaluation = true;
  spec.targetVersion = null;
  spec.incomingSources = [{ sourceId: "prior", form: "10-Q", filingDate: "2026-07-01", material: prior.ref, disclosureKind: "periodic-report" }];
  const fixture = new Map<string, string>();
  for (const snapshot of [current, prior]) {
    const source = snapshot.documents[0]!;
    const passage = snapshot.blocks[0]!;
    const raw = snapshot === current ? "This quarter." : "Previous quarter.";
    source.rawKey = "raw/" + snapshot.ref.accession;
    source.sha256 = await sha256(raw);
    source.bytes = raw.length;
    passage.text = raw;
    passage.locator.end = raw.length;
    snapshot.blocks.push({
      ...passage, id: "tech-" + snapshot.ref.accession, kind: "code", storage: "markdown", text: null,
      range: { anchorOffset: 0, offset: 1, chars: 100_000, length: 100_000, sha256: "not-loaded" },
    });
    fixture.set(materialSnapshotKey(snapshot.ref), JSON.stringify(snapshot));
    fixture.set(source.rawKey, raw);
  }
  const reads: string[] = [];
  const env = {
    SEC_FILINGS: {
      get: async (key: string) => {
        reads.push(key);
        const body = fixture.get(key);
        if (!body) throw new Error("Unexpected file " + key);
        return { text: async () => body, arrayBuffer: async () => new TextEncoder().encode(body).buffer };
      },
    },
  } as unknown as Parameters<typeof filingPiLoader>[1];
  const loader = await filingPiLoader(spec, env);
  assert.deepEqual(reads, [materialSnapshotKey(current.ref), materialSnapshotKey(prior.ref)]);
  const files = new Map(loader.workspaceFiles.map(file => [file.path, file.content]));
  assert.equal([...files.keys()].some(key => key.includes("/sections/")), false);
  const host = loader.hostModules!(createInMemoryWorkspace() as unknown as Parameters<NonNullable<typeof loader.hostModules>>[0]).spontra!;
  const facts = await host.facts!([{ query: "revenue", tagged: false }], {} as never) as {
    items: Array<{ ref: string; slice: string; tagged: boolean; shown: string }>;
  };
  assert.deepEqual(facts.items.map(f => f.ref), ["f_previous"]);
  assert.equal(facts.items[0]!.tagged, false);
  assert.equal(facts.items[0]!.shown, "$1,200M");
  assert.ok(facts.items[0]!.slice.startsWith("/workspace/in/prior/" + prior.ref.accession + "/slices/"));
  assert.match(String(files.get(facts.items[0]!.slice)), /\[source: b_previous\]\s*Previous quarter\./);
  const raw = await host.original!([{ ref: "b_previous", accession: prior.ref.accession }], {} as never) as { text: string };
  assert.equal(raw.text, "Previous quarter.");
  assert.equal(reads.at(-1), prior.documents[0]!.rawKey);
  assert.equal(reads.includes(current.markdown.key), false);
});

test("filing host resolves only listed attachments, and preserves the precise cached chunk as evidence", async () => {
  const { filingPiLoader } = await import("./pi-pipeline.ts");
  const { materialSnapshotKey } = await import("../../../foundation/filing-material/store.ts");
  const { readCachedAttachmentSource } = await import("../../../foundation/filing-material/attachment.ts");
  const snapshot = sampleSnapshot();
  const spec = { ...sampleSpec(), shadow: true, isolatedEvaluation: true, targetVersion: null };
  const body = "<html><p>Facility size</p><table><tr><td>Principal</td><td colspan='2'>$1,205</td></tr></table></html>";
  const encode = (text: string) => new TextEncoder().encode(text);
  snapshot.documents.push({ ...snapshot.documents[0]!, id: "sub", type: "SUBMISSION", rawKey: "sub.txt", bytes: body.length });
  snapshot.attachments = [{ id: "ex10", filename: "credit.htm", type: "EX-10", tier: "lazy-exhibit",
    contentType: "text/html", url: "https://example.test/credit.htm", start: 0, end: body.length, container: null, description: "", bytes: body.length }];
  const files = new Map([[materialSnapshotKey(snapshot.ref), encode(JSON.stringify(snapshot))], ["sub.txt", encode(body)]]);
  const env = { SEC_FILINGS: {
    async get(key: string) {
      const value = files.get(key);
      return value ? { text: async () => new TextDecoder().decode(value), arrayBuffer: async () => value.slice().buffer } : null;
    },
    async put(key: string, content: string | Uint8Array) {
      files.set(key, typeof content === "string" ? encode(content) : new Uint8Array(content));
    },
  } } as unknown as Parameters<typeof filingPiLoader>[1];
  const loaded = await filingPiLoader(spec, env);
  const host = loaded.hostModules!(createInMemoryWorkspace() as unknown as Parameters<NonNullable<typeof loaded.hostModules>>[0]).spontra!;
  const read = async (attachmentId: string) => host.attachment!([{ accession: spec.material.accession, attachmentId }], {} as never);
  await assert.rejects(read("unlisted"), /UNKNOWN_FILING_ATTACHMENT/);
  assert.equal(loaded.hostState!.evidence!.size, 0);
  const result = await read("ex10") as { sources: Array<{ ref: string; text: string }> };
  const first = result.sources[0]!;
  assert.match(first.text, /Facility size/);
  assert.match(first.text, /\[B:C\] \$1,205/);
  const receipt = loaded.hostState!.evidence!.get(first.ref) as { cacheKey: string; sourceId: string };
  assert.equal((await readCachedAttachmentSource(env, receipt.cacheKey, receipt.sourceId))?.text, first.text);
  await read("ex10");
  assert.equal(loaded.hostState!.evidence!.size, 1);
});

test("bound reports render one trusted result across prose, metadata and chart, ignoring authored JavaScript", async () => {
  const ws = createInMemoryWorkspace();
  const ctx = setupCtx();
  ctx.spec.shadow = true;
  ctx.spec.isolatedEvaluation = true;
  const built = buildFilingWorkspaceFiles({spec:ctx.spec,profile:ctx.profile,snapshot:sampleSnapshot()});
  assert.match(built.contractMarkdown, /metrics.json/);
  assert.doesNotMatch(built.contractMarkdown, /data-origin="source"/);
  assert.match(String(built.files.find(f=>f.path.endsWith("amounts.jsonl"))?.content),/1200000000/);
  assert.match(String(built.files.find(f=>f.path.endsWith("changes.jsonl"))?.content),/9.091/);
  const { write, chart, summary, meta } = await seedBoundDeliverables(ws);
  const res = await verifyFilingDeliverables(ws,ctx);
  assert.equal(res.ok,true,res.errors.join("; "));
  assert.match(res.assembled!.doc!.blocks[0]!.html,/\$1.2B/);
  assert.match(res.assembled!.doc!.blocks[0]!.html,/25%/);
  assert.equal(res.assembled?.periodic?.reportCard?.highlights[0]?.text,"Margin reached 25%");
  assert.deepEqual(res.assembled?.doc?.charts[0]?.compiled?.series[0]?.values,[1.1e9,1.2e9]);
  for (const forged of ["$77M","25&#37;","{{b_mdna}}","<data value=\"77\">77</data>","9.5 billion","４７％"]) {
    await write("blocks/summary.html",summary.replace("{{f_rev}}",forged));
    assert.equal((await verifyFilingDeliverables(ws,ctx)).ok,false,forged);
  }
  await write("blocks/summary.html",summary);
  await write("charts/rev-trend.json",{...chart,series:[{...chart.series[0],points:[{ref:"f_rev",value:1}]}]});
  assert.equal((await verifyFilingDeliverables(ws,ctx)).ok,false);
  await write("charts/rev-trend.json",chart);
  meta.reportCard.highlights[0].text="Growth was 25%";
  await write("meta.json",meta);
  assert.equal((await verifyFilingDeliverables(ws,ctx)).ok,false);
});

test("bound passages use signed magnitudes from exact text and ambiguous points cannot be dated", async () => {
  const {indexProseAmounts, bindChart, bindText} = await import("./bound-figures.ts");
  const sources = setupCtx().sourceProvenance;
  const text="Costs fell 12.5%, from $2.45 billion. The negative balance is -$13 million. Guidance rose 25 basis points.";
  const lines=indexProseAmounts(sources,[["b_mdna",text]]);
  const ids=lines.map(line=>JSON.parse(line).ref);
  assert.deepEqual(ids.map(ref=>sources[ref]!.valueBase),[0.125,2450000000,-13000000,0.0025]);
  assert.equal(bindText(ids.map(id=>"{{"+id+"}}").join(" "),sources,{},"detail"),"12.5% $2.45B -$13M 25 bps");
  const chart={id:"p",title:"Revenue",span:"quarter",mark:"bar",series:[{id:"r",label:"Revenue",unit:"USD",points:[{ref:ids[1]}]}]};
  assert.throws(()=>bindChart(chart,sources,{}),/distinct dates/);
  assert.throws(()=>bindText("Revenue was {{constructor}}",sources,{},"title"),/numeric fact/);
});

test("host-bound display rejects counterfeit signs, series mixing and hand-scaled rates",async()=>{
  const {bindBlock,bindChart,bindText,indexProseAmounts}=await import("./bound-figures.ts");
  const sources=setupCtx().sourceProvenance;
  for(const label of ["-{{f_rev}}","{{f_rev}} billion","{{f_rev}}×","＋{{f_rev}}"]) {
    assert.throws(()=>bindText(label,sources,{},"meta"));
  }
  assert.throws(()=>bindBlock("<p>Loss <span>−</span>{{f_rev}}</p>",sources,{},"summary"));
  const rows=indexProseAmounts(sources,[["b_mdna","10%-20% amid ( $9 million ) over a 14-week quarter vs a 13-week one."]]);
  assert.deepEqual(rows.map(r=>JSON.parse(r).valueBase),[0.1,0.2,14,13]);
  const chart = {id:"test",title:"Income",span:"quarter",mark:"bar",series:[{id:"income",label:"Income",unit:"USD",points:[{ref:"f_opinc"},{ref:"f_prior"}]}]};
  assert.throws(()=>bindChart(chart,sources,{}),/one consistent/);
  chart.series[0]!.unit="points";
  assert.throws(()=>bindChart(chart,sources,{}),/percent/);
});

test("percentage presentation follows issuer scale while guidance can be normalized by different fiscal weeks",async()=>{
  const {indexProseAmounts,bindText}=await import("./bound-figures.ts");
  const {computeMetrics}=await import("./numeric-engine.ts");
  const sources=setupCtx().sourceProvenance;
  sources.tax={origin:"source",ref:"tax",unit:"ratio",valueBase:0.174,shown:"17.4",label:"Effective Income Tax Rate",url:"https://example.test"};
  const rows=indexProseAmounts(sources,[["b_mdna","A 13-week quarter, then a 14-week quarter. The new outlook is $1.4 billion."]]);
  const [priorWeeks,nextWeeks,guidance]=rows.map(s=>JSON.parse(s).ref);
  const computed=computeMetrics([{id:"weekly",op:"formula",label:"Weekly revenue outlook",periodMode:"bridge",refs:[guidance,nextWeeks,"f_rev",priorWeeks],expression:"(next / nextWeeks) / (current / currentWeeks) - 1",unit:"percent"}],sources);
  assert.equal(bindText("Tax rate {{tax}}, weekly growth {{weekly}}",sources,computed,"summary"),"Tax rate 17.4%, weekly growth 8.33%");
  assert.throws(()=>bindText("Growth was five percent",sources,computed,"summary"),/literal/);
});

test("revenue concentration uses its printed denominator, not the segment attached to the customer",async()=>{
  const {indexRevenueScopes,numericClaimIssues}=await import("./numeric-claims.ts");
  const snapshot=sampleSnapshot();
  const fact=snapshot.facts[0]!;
  fact.concept="us-gaap:ConcentrationRiskPercentage1";
  fact.dimensions="SegmentAxis=SoftwareMember";
  snapshot.blocks[0]!.text="Two customers represented 25% and 30% of total revenue, primarily attributable to Software.";
  const src=setupCtx().sourceProvenance;
  assert.equal(indexRevenueScopes(snapshot,src).length,1);
  assert.equal(numericClaimIssues("Our customer was {{f_rev}} of Software revenue",src,{}).length,1);
  assert.equal(numericClaimIssues("Our customer was {{f_rev}} of total revenue",src,{}).length,0);
  snapshot.blocks[0]!.text="Our five largest customers represented 30% of our Canadian revenue in the quarter.";
  indexRevenueScopes(snapshot,src);
  assert.equal(numericClaimIssues("They were {{f_rev}} of quarterly revenue",src,{}).length,1);
  assert.equal(numericClaimIssues("They were {{f_rev}} of Canadian revenue",src,{}).length,0);
});

test("reported cash reconciliations and directional changes override unsupported prose",async()=>{
  const {reportedCashFlowIssues,numericClaimIssues}=await import("./numeric-claims.ts");
  const {computeMetrics}=await import("./numeric-engine.ts");
  const sources=setupCtx().sourceProvenance;
  const current=sources.f_rev!, prior=sources.f_prior!;
  sources.flow={...current,ref:"flow",label:"Free cash flow",unit:"USD",valueBase:880_000_000};
  const metrics=computeMetrics([{id:"result",label:"Free cash flow",op:"subtract",refs:["f_rev","f_opinc"]}],sources);
  assert.match(reportedCashFlowIssues(sources,metrics).join(" "),/issuer's free cash flow/);
  sources.flow.valueBase=900_000_000;
  assert.deepEqual(reportedCashFlowIssues(sources,metrics),[]);
  const cash=(value:number,period:string)=>({...metrics.result!,label:"Net cash",value,inputs:[{ref:"example",period}]});
  const statement="The company moved from net debt {{a}} to net cash {{b}}.";
  const net={a:cash(50,prior.period!),b:cash(100,current.period!)};
  assert.equal(numericClaimIssues(statement,sources,net).length,1);
  net.a.value=-50;
  assert.deepEqual(numericClaimIssues(statement,sources,net),[]);
});

test("issuer non-reliance cannot substitute for evidence of auditor withdrawal, and duration units appear once",async()=>{
  const {auditEvidence, requireAuditSource}=await import("./numeric-claims.ts");
  const {bindBlock,bindText}=await import("./bound-figures.ts");
  const refs=auditEvidence([["a","The report on internal control should no longer be relied upon."],["b","The independent auditor withdrew its opinion on internal control."]]);
  assert.throws(()=>requireAuditSource("A withdrawn auditor opinion",refs,["a"]),/explicit/);
  assert.doesNotThrow(()=>requireAuditSource("The auditor withdrew its opinion",refs,["b"]));
  assert.doesNotThrow(()=>requireAuditSource("The issuer said the opinion should no longer be relied upon.",refs,[]));
  const sources=setupCtx().sourceProvenance;
  sources.weekCount={origin:"source",ref:"weekCount",label:"Quarter length",valueBase:14,unit:"weeks",url:"https://example.test"};
  assert.equal(bindText("A quarter of {{weekCount}} weeks",sources,{},"summary"), "A quarter of 14 weeks");
  assert.match(bindBlock("<p>A quarter of {{weekCount}} weeks.</p>",sources,{},"summary"),/14 weeks<\/data>\.<\/p>/);
});

test("a token refusal after the last mobile screenshot may finish only the unchanged fully verified report", async () => {
  const ws = createInMemoryWorkspace();
  const ctx = setupCtx("evolve");
  await seedValidDeliverables(ws);
  const verified = await verifyFilingDeliverables(ws, ctx);
  assert.ok(verified.ok, verified.errors.join(" / "));
  const bases = [{id:"test-article",version:2}];
  const receipt = {digest:null as string | null, mobileShots:[] as string[]};
  const screenshots = ["1440x900 light", "390x844 light"].map(s => "/workspace/review/screenshots/"+s+"_summary_p1.jpg");
  const preview = { ok:true, browserAvailable:true, geometryIssues:[] as string[], screenshots };
  await recordFilingPreview(receipt,verified,bases,preview);
  const saved = JSON.parse(JSON.stringify(receipt));
  type Finish = Parameters<typeof verifyFilingAtFinish>[4];
  const run: Finish = {
    status:"unanswered",reason:"model_error",capped:true,tokenLimitReached:true,
    sessionTrace:{steps:[{tools:[{name:"exec",error:false}]},{tools:[{name:"read",error:false,args:JSON.stringify({path:screenshots[1]})}]},
      {tools:[],error:"Provider request budget exhausted"}]} as Finish["sessionTrace"],
  };
  const finish = (patch: Partial<Finish> = {}) => verifyFilingAtFinish(ws,ctx,bases,saved,{...run,...patch});
  const recovered = await finish();
  assert.equal(recovered.ok,true,recovered.errors.join(" / "));
  assert.deepEqual(recovered.assembled?.doc,verified.assembled!.doc);
  for (const patch of [{reason:"aborted"},{reason:"turn_limit"},{reason:"no_model"},{capped:false},{tokenLimitReached:false},{isStopped:()=>true}]) {
    assert.equal((await finish(patch)).ok,false);
  }
  assert.equal((await finish({sessionTrace:{...run.sessionTrace,steps:[]}})).ok,false);
  assert.equal((await verifyFilingAtFinish(ws,ctx,[{...bases[0]!,version:3}],saved,run)).ok,false);
  assert.equal((await verifyFilingAtFinish(ws,{...ctx,spec:{...ctx.spec,shadow:true}},bases,saved,run)).ok,false);
  for (const invalid of [{ok:false},{browserAvailable:false},{geometryIssues:["overflow"]},{screenshots:[screenshots[0]!]}]) {
    await recordFilingPreview(receipt,verified,bases,{...preview,...invalid});
    assert.equal(receipt.digest,null);
    assert.equal((await verifyFilingAtFinish(ws,ctx,bases,receipt,run)).ok,false);
  }
  // Even an independently valid edit needs a fresh preview before recovery.
  await ws.fs.writeFile("/workspace/out/blocks/what-to-watch.html",
    '<h2>Monitor next quarter margin sustainability</h2><p>Check revenue progression (<a data-source="b_mdna">MD&amp;A</a>).</p>');
  assert.equal((await verifyFilingDeliverables(ws,ctx)).ok,true);
  assert.equal((await finish()).ok,false);
  assert.equal((await finish({status:"done",reason:"stop",capped:false,tokenLimitReached:false})).ok,true);
  await ws.fs.writeFile("/workspace/out/meta.json","{}");
  assert.equal((await finish()).ok,false);
});

async function seedBoundDeliverables(ws: ReturnType<typeof createInMemoryWorkspace>) {
  await seedValidDeliverables(ws);
  const write = (path: string, raw: unknown) => ws.fs.writeFile("/workspace/out/"+path, typeof raw === "string" ? raw : JSON.stringify(raw));
  const meta = JSON.parse(await ws.fs.readFile("/workspace/out/meta.json","utf8") as string);
  const chain=meta.investmentChains[0];
  chain.priorAssumption="Lower prior margin";
  chain.newEvidence="Margin reached {{calc_op_margin}}";
  chain.revisedAssumption="Margin is improving";
  meta.reportCard.highlights[0].text=chain.newEvidence;
  await write("meta.json",meta);
  await write("metrics.json",[{op:"margin",id:"calc_op_margin",label:"Operating margin",refs:["f_opinc","f_rev"]}]);
  await write("calc.js","throw Error('user script must not be run')");
  const chart = {id:"rev-trend",title:"Revenue",mark:"bar",span:"quarter",series:[{id:"rev",label:"Sales",unit:"USD",points:[{ref:"f_prior"},{ref:"f_rev"}]}]};
  await write("charts/rev-trend.json",chart);
  const summary = "<h2>Margin expansion lifts operating leverage</h2><p>Revenue reached {{f_rev}} and margin was {{calc_op_margin}}.</p>";
  await write("blocks/summary.html",summary);
  await write("blocks/highlights.html",'<h2>Income improved</h2><p>Operating income was {{f_opinc}}.</p><figure data-chart="rev-trend"></figure>');
  await write("blocks/versus-prior.html","<h2>Operating leverage</h2><p>Margins reached {{calc_op_margin}}.</p>");
  return { write, chart, summary, meta };
}

test("independent filing review tests prior hypotheses, blocks bad drafts and approves only the exact edition", async () => {
  const { filingPiLoader } = await import("./pi-pipeline.ts");
  const { createReviewAgent } = await import("../../../ai/analysis/index.ts");
  const { materialSnapshotKey } = await import("../../../foundation/filing-material/store.ts");
  const spec = sampleSpec();
  Object.assign(spec,{shadow:true,isolatedEvaluation:true,targetVersion:null,analysisReview:true});
  const snapshot=sampleSnapshot();
  const prior={ticker:spec.ticker,accession:"prior",version:"frozen"};
  const warnings:string[]=[];
  spec.expectations={asOf:spec.filing.acceptedAt, comparison:prior, history:{
    asOf:spec.filing.acceptedAt,periodEnd:spec.filing.reportDate,periods:[],materials:[prior],warnings,
    judgments:[{id:"last",source:"report",statement:"Will profitability hold?",test:"Read revenue",falsifier:"Expenses accelerate",duePeriod:null,periodEnd:"2026-06-30",ref:"report",refs:[]}]
  }} as unknown as FilingSpec["expectations"];
  const stored = new Map<string,string>([[materialSnapshotKey(snapshot.ref),JSON.stringify(snapshot)]]);
  const env = {SEC_FILINGS:{
    get:async (key:string)=>stored.has(key)?{text:async()=>stored.get(key)}:null,
    put:async (key:string,v:string)=>stored.set(key,v),
  }} as unknown as Parameters<typeof filingPiLoader>[1];
  let reviews=0;
  const loader=await filingPiLoader(spec,env,(e,o)=>createReviewAgent(e,o,async request=>{
    const usage={input:300,output:120,cached:0};
    if(request.stage.includes("search"))return {result:{queries:["operating income","revenue"]},usage};
    reviews++;
    const tested=[{claim:"Read current revenue",refs:["f_rev"]}];
    const issue={severity:"P1",section:"summary",claim:"growth",problem:"Need comparison",correction:"Cite the earlier figure",refs:["f_rev"]};
    return {result:reviews===1?{verdict:"revise",issues:[issue],resolutions:[],tested}:
      {verdict:"approve",issues:[],resolutions:[{id:"R1-1",status:"resolved",reason:"Rechecked both periods",refs:["f_rev","f_prior"]}],tested},usage};
  }));
  const ws=createInMemoryWorkspace();
  const {write,summary,meta}=await seedBoundDeliverables(ws);
  type Context=Parameters<typeof loader.finalize>[0];
  const run={status:"done",reason:"stop",workspace:ws,sessionTrace:{steps:[]}} as unknown as Context;
  const check=()=>loader.validateBeforeFinish!(run.workspace);
  assert.match(String(loader.workspaceFiles.find(f=>f.path.endsWith("history.json"))?.content),/unavailable/);
  assert.deepEqual(warnings,[]);
  assert.match((await check()).feedback??"",/past judgment/);
  assert.equal(reviews,0);
  meta.historyChecks=[{id:"last",outcome:"confirmed",finding:"Revenue reached {{f_rev}}.",refs:["f_rev"]}];
  await write("meta.json",meta);
  const first=await check();
  assert.equal(first.ok,false);
  assert.match(first.feedback??"",/R1-1/);
  await write("review-reply.json",{responses:[{id:"R1-1",action:"accept",message:"Compared the prior period.",refs:["f_prior"]}]});
  assert.equal((await check()).ok,false);
  const revised=summary+"<p>The preceding quarter was {{f_prior}}.</p>";
  await write("blocks/summary.html",revised);
  assert.deepEqual(await check(),{ok:true});
  const output="research-shadow/"+spec.sessionId+"/validated.json";
  assert.equal(stored.has(output),false);
  await write("blocks/summary.html",summary);
  assert.equal((await loader.finalize(run)).ok,false);
  assert.equal(stored.has(output),false);
  await write("blocks/summary.html",revised);
  assert.equal((await loader.finalize(run)).ok,true);
  const final=JSON.parse(stored.get(output)!);
  assert.equal(final.review.verdict,"approve");
  assert.equal(final.review.rounds.length,2);
  assert.equal(final.history.checks[0].outcome,"confirmed");
  assert.equal(final.doc.researchMemory[0].test,meta.investmentChains[0].verification);
  assert.equal(reviews,2);
});
