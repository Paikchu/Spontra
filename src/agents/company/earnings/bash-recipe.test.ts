import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import type { SandboxExecutor } from "../../../ai/sandbox/contract.ts";
import { materializeWorkspace } from "../../../ai/sandbox/workspace.ts";
import type { MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";
import { openComposer } from "../../../foundation/publishing/artifact/document.ts";
import { SEC_DOMAIN } from "../../../foundation/sec-archive/sec-sources.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { buildFilingCheckScript, buildFilingWorkspaceSpec, filingBashRecipe, runFilingBashSubmitGate, type FilingBashState } from "./bash-recipe.ts";
import { profileById } from "./profiles.ts";
import type { FilingSpec } from "./recipe.ts";

const execFileAsync = promisify(execFile);
const DOC_URL = `https://www.${SEC_DOMAIN}/Archives/edgar/data/9999999/000999999926000001/filing.htm`;

function sampleSnapshot(): MaterialSnapshot {
  return {
    format: "filing-material.index.v2",
    ref: { ticker: "TEST", accession: "0009999999-26-000001", version: "1" },
    filing: {
      ticker: "TEST",
      accession: "0009999999-26-000001",
      cik: "0009999999",
      form: "8-K",
      filedAt: "2026-05-01",
      reportDate: "2026-03-31",
      companyName: "Test Corp",
      primaryDocument: "filing.htm",
      documentUrl: DOC_URL,
      indexUrl: `https://www.${SEC_DOMAIN}/Archives/edgar/data/9999999/000999999926000001/index.json`,
    },
    createdAt: "2026-05-02T00:00:00.000Z",
    documents: [],
    blocks: [
      {
        id: "b1",
        documentId: "d1",
        filename: "filing.htm",
        sourceUrl: DOC_URL,
        title: "Consolidated Statements of Operations",
        path: ["Financial Statements"],
        kind: "table",
        tableId: "t1",
        locator: { start: 0, end: 100, page: 4 },
        range: null,
        storage: "inline",
        text: "Revenue 1200; Operating Income 300",
      },
    ],
    tables: [
      {
        tableId: "t1",
        documentId: "d1",
        title: "Consolidated Statements of Operations",
        description: "Quarterly income statement",
        filename: "filing.htm",
        csvKey: "csv/t1.csv",
        csv: "Line Item,Q1 2026\nRevenue,1200\nOperating Income,300\n",
        sha256: "abc",
        sourceUrl: `${DOC_URL}#income`,
        anchor: "income",
        form: "8-K",
        filedAt: "2026-05-01",
        reportDate: "2026-03-31",
        table: {
          unit: "USDm",
          columns: ["Q1 2026"],
          rows: [
            { label: "Revenue", path: [], cells: [{ text: "$1,200", value: 1200 }] },
            { label: "Operating Income", path: [], cells: [{ text: "$300", value: 300 }] },
          ],
          notes: [],
          xbrlBlock: null,
        },
      },
    ],
    facts: [
      {
        factId: "f1",
        passageId: "b1",
        ordinal: 0,
        row: 0,
        col: 0,
        label: "Total Revenue",
        concept: "Revenues",
        dimensions: "",
        periodStart: "2026-01-01",
        periodEnd: "2026-03-31",
        periodMonths: 3,
        value: 1200,
        shown: "$1,200m",
        unit: "USDm",
        tagged: true,
      },
      {
        factId: "f2",
        passageId: "b1",
        ordinal: 1,
        row: 1,
        col: 0,
        label: "Operating Income",
        concept: "OperatingIncomeLoss",
        dimensions: "",
        periodStart: "2026-01-01",
        periodEnd: "2026-03-31",
        periodMonths: 3,
        value: 300,
        shown: "$300m",
        unit: "USDm",
        tagged: true,
      },
    ],
    markdown: { key: "md/1.md", bytes: 40, chars: 40 },
    toc: [{ anchor: "income", title: "Income Statement", chars: 40, offset: 0 }],
    coverage: {
      expectedDocuments: 1,
      archivedDocuments: 1,
      documents: [],
      sourceBlocks: 1,
      retainedBlocks: 1,
      duplicates: [],
      excluded: [],
      tableCells: 2,
      checkedCells: 2,
      issues: [],
    },
  };
}

function sampleSpec(snapshot: MaterialSnapshot): FilingSpec {
  return {
    runtimeMode: "bash",
    ticker: "TEST",
    profile: "current",
    filing: {
      ticker: "TEST",
      cik: "0009999999",
      cikNumber: 9999999,
      companyName: "Test Corp",
      form: "8-K",
      filingDate: "2026-05-01",
      reportDate: "2026-03-31",
      accessionNumber: "0009999999-26-000001",
      primaryDocument: "filing.htm",
      documentUrl: DOC_URL,
      indexUrl: snapshot.filing.indexUrl,
      description: "Current report",
      items: "2.02",
    },
    sessionId: "sess-bash-1",
    jobId: "job-bash-1",
    jobVersion: "v1",
    requestedBy: "manual",
    material: snapshot.ref,
  };
}

function makeTempFsExecutor(tmpRoot: string): SandboxExecutor {
  const mapPath = (p: string) =>
    p === "/workspace"
      ? tmpRoot
      : p.startsWith("/workspace/")
        ? path.join(tmpRoot, p.slice("/workspace/".length))
        : p;
  return {
    async exec(argv) {
      const cmd = (argv[2] ?? argv[0] ?? "").replaceAll("/workspace/", `${tmpRoot}/`);
      try {
        const res = await execFileAsync("/bin/bash", ["-lc", cmd]);
        return { exitCode: 0, stdout: res.stdout, stderr: res.stderr, durationMs: 10 };
      } catch (err: unknown) {
        const e = err as { code?: number; stdout?: string; stderr?: string };
        return { exitCode: e.code ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? "", durationMs: 10 };
      }
    },
    async writeFile(filePath, content) {
      const target = mapPath(filePath);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, content);
    },
    async readFile(filePath) {
      return fs.readFile(mapPath(filePath), "utf-8");
    },
    async mkdir(dirPath) {
      await fs.mkdir(mapPath(dirPath), { recursive: true });
    },
    async destroy() {},
  };
}

test("earnings bash submit gate validates re-executed computations, chart compilation, provenance binding, semantic audit, and multimodal QA", async (t) => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "spontra-earnings-bash-"));
  t.after(async () => {
    await execFileAsync("/bin/bash", ["-lc", `chmod -R u+w "${tmpRoot}"`]).catch(() => undefined);
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  const snapshot = sampleSnapshot();
  const spec = sampleSpec(snapshot);
  const profile = profileById("current");
  const built = buildFilingWorkspaceSpec({ spec, profile, snapshot });

  const exec = makeTempFsExecutor(tmpRoot);
  await materializeWorkspace(exec, built.workspaceSpec);

  const contractText = await exec.readFile("/workspace/CONTRACT.md");
  assert.match(contractText, /Filing Analysis Deliverable Contract/);
  const factsJsonl = await exec.readFile("/workspace/in/filing/facts.jsonl");
  assert.match(factsJsonl, /Total Revenue/);

  const baseState = (): FilingBashState => ({
    operationId: spec.sessionId,
    sandboxId: `filing:${spec.sessionId}`,
    composer: openComposer({
      kind: "filing-report",
      ticker: spec.ticker,
      subject: spec.filing.accessionNumber,
      title: "TEST 8-K",
      lang: "en",
    }),
    web: {},
    sourceProvenance: built.sourceProvenance,
    validSourceRefs: built.validSourceRefs,
  });

  // Write valid meta, chart JSON, calc.py, computations.json, and block HTML
  await exec.writeFile(
    "/workspace/out/meta.json",
    JSON.stringify({
      title: "TEST Q1 Financial Results",
      category: "earnings_update",
      reportCard: {
        overallSignal: { direction: "up", strength: 2 },
        highlights: [{ signal: "positive", text: "Operating margin expanded to 25.0%", sourceIds: ["f1", "f2"] }],
      },
      investmentChains: [
        {
          id: "chain-1",
          priorAssumption: "Margin near 22%",
          newEvidence: "Operating income reached $300m on $1,200m revenue",
          revisedAssumption: "Margin structurally at 25%",
          financialEffect: "+300 bps operating margin",
          valuationEffect: "Higher FCF conversion",
          quantificationStatus: "quantifiable",
          sourceIds: ["f1", "f2"],
          computationRefs: ["calc_op_margin"],
          missingInputs: [],
          counterEvidence: "Mix shift could normalize",
          verification: "Check next quarter gross margin",
          window: "1Q",
        },
      ],
    }),
  );

  await exec.writeFile(
    "/workspace/out/charts/rev-margin.json",
    JSON.stringify({
      id: "rev-margin",
      title: "Quarterly Revenue Trend",
      aspect: "wide",
      span: "quarter",
      mark: "bar",
      series: [
        {
          id: "rev",
          label: "Revenue",
          unit: "USD",
          currency: "USD",
          points: [
            { end: "2025-12-31", value: 1_000_000_000 },
            { end: "2026-03-31", value: 1_200_000_000 },
          ],
        },
      ],
    }),
  );

  await exec.writeFile(
    "/workspace/out/calc.py",
    `import json, os, pathlib
lines = (pathlib.Path(os.environ["SPONTRA_IN_DIR"]) / "filing" / "facts.jsonl").read_text().strip().splitlines()
facts = {json.loads(line)["ref"]: json.loads(line) for line in lines}
margin = round((facts["f2"]["valueBase"] / facts["f1"]["valueBase"]) * 100, 2)
out = [{
  "id": "calc_op_margin",
  "label": "Operating Margin",
  "codeSnippet": "round((f2 / f1) * 100, 2)",
  "value": margin,
  "unit": "percent",
  "inputs": [{"ref": "f2"}, {"ref": "f1"}]
}]
(pathlib.Path(os.environ["SPONTRA_OUT_DIR"]) / "computations.json").write_text(json.dumps(out))
`,
  );
  await exec.exec([
    "/bin/bash",
    "-lc",
    "SPONTRA_IN_DIR=/workspace/in SPONTRA_OUT_DIR=/workspace/out python3 /workspace/out/calc.py",
  ]);

  // 1. Missing data-origin must fail submit gate and populate /workspace/review/issues.json
  await exec.writeFile(
    "/workspace/out/blocks/summary.html",
    `<h2>Summary</h2><p>Revenue was <data value="1200" data-ref="f1">$1,200m</data>.</p>`,
  );
  const env = {} as unknown as AnalysisEnv;
  const badOriginRes = await runFilingBashSubmitGate(baseState(), exec, { supportsVision: false }, {
    env,
    spec,
    profile,
    snapshot,
    publicationBases: [],
    compileCss: async () => "",
    semanticAudit: async () => [],
    saveDraft: async () => ({ version: 1, hash: "h1", html: "<article/>" }),
    renderReview: async () => null,
    publish: async () => {},
  });
  assert.equal(badOriginRes.ok, false);
  const issuesJson = JSON.parse(await exec.readFile("/workspace/review/issues.json")) as { stage: string };
  assert.equal(issuesJson.stage, "html-provenance");

  // 2. Valid HTML with source + computed + chart + QA screenshot failure
  await exec.writeFile(
    "/workspace/out/blocks/summary.html",
    `<h2>Summary</h2><p>Revenue reached <data value="1200" data-ref="f1" data-origin="source">$1,200m</data>, lifting operating margin to <data value="25" data-ref="calc_op_margin" data-origin="computed">25.0%</data>.</p><figure data-chart="rev-margin"></figure>`,
  );

  const qaFailResult = await runFilingBashSubmitGate(baseState(), exec, { supportsVision: true }, {
    env,
    spec,
    profile,
    snapshot,
    publicationBases: [],
    compileCss: async () => "",
    semanticAudit: async () => [],
    saveDraft: async () => ({ version: 1, hash: "h1", html: "<article/>" }),
    renderReview: async (_draft, capture) => {
      assert.equal(capture, true);
      return {
        issues: [
          {
            block: "summary",
            kind: "render",
            severity: "blocker",
            problem: "chart overlaps paragraph",
            viewport: "390x844 light",
            key: "k1",
          },
        ],
        scores: null,
        unavailable: null,
        shots: 1,
        screenshots: [
          {
            viewport: "390x844 light",
            block: "summary",
            part: 1,
            mimeType: "image/jpeg",
            base64: Buffer.from("fake-jpeg").toString("base64"),
          },
        ],
      };
    },
    publish: async () => {},
  });
  assert.equal(qaFailResult.ok, false);
  assert.equal(qaFailResult.images?.length, 1);
  assert.equal(qaFailResult.images?.[0]?.mimeType, "image/jpeg");

  // 3. Passing submission end-to-end builds dataProvenance, calls semanticAudit & publish
  let publishedCalls = 0;
  let auditedCalls = 0;
  const passState = baseState();
  const passRes = await runFilingBashSubmitGate(passState, exec, { supportsVision: false }, {
    env,
    spec,
    profile,
    snapshot,
    publicationBases: [],
    compileCss: async () => "",
    semanticAudit: async (st) => {
      auditedCalls += 1;
      assert.ok(st.periodic?.computed.calc_op_margin?.codeSnippet?.includes("round((f2 / f1)"));
      return [];
    },
    saveDraft: async (doc) => {
      assert.ok(doc.charts.length === 1 && doc.charts[0]?.svg.includes("<svg"));
      assert.equal(doc.dataProvenance?.f1?.origin, "source");
      assert.equal(doc.dataProvenance?.calc_op_margin?.origin, "computed");
      if (doc.dataProvenance?.calc_op_margin?.origin === "computed") {
        assert.equal(doc.dataProvenance.calc_op_margin.verified, true);
        assert.equal(doc.dataProvenance.calc_op_margin.inputs[0]?.url, `${DOC_URL}#income`);
      }
      return { version: 2, hash: "h2", html: "<article/>" };
    },
    renderReview: async (_draft, capture) => {
      assert.equal(capture, false);
      return {
        issues: [],
        scores: { layout: 9, hierarchy: 9, density: 9, consistency: 9, readability: 9 },
        unavailable: null,
        shots: 1,
        visualReviewed: true,
      };
    },
    publish: async (_st, draft) => {
      publishedCalls += 1;
      assert.equal(draft.version, 2);
    },
  });

  assert.equal(passRes.ok, true);
  assert.equal(auditedCalls, 1);
  assert.equal(publishedCalls, 1);
  assert.equal(passState.composer.phase, "published");
});

test("filingBashRecipe hydrates companion materials, block provenance tags, chartRefs, and topic metadata", async (t) => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "spontra-earnings-companion-"));
  t.after(async () => {
    await execFileAsync("/bin/bash", ["-lc", `chmod -R u+w "${tmpRoot}"`]).catch(() => undefined);
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  const primary = sampleSnapshot();
  primary.ref = { ticker: "TEST", accession: "0009999999-26-000002", version: "1" };
  primary.filing = {
    ...primary.filing,
    accession: "0009999999-26-000002",
    form: "10-Q",
    filedAt: "2026-05-10",
  };

  const companion = sampleSnapshot();
  const cBlock0 = companion.blocks[0]!;
  companion.blocks[0] = {
    id: "b_companion_guidance",
    documentId: cBlock0.documentId,
    filename: cBlock0.filename,
    sourceUrl: cBlock0.sourceUrl,
    path: cBlock0.path,
    locator: cBlock0.locator,
    range: cBlock0.range,
    kind: "paragraph",
    tableId: null,
    title: "Q2 Margin Guidance",
    storage: "inline",
    text: "Next-quarter gross margin guided to 71.5%.",
  };

  const spec: FilingSpec = {
    ...sampleSpec(primary),
    profile: "periodic",
    artifactSubject: "earnings:2026-03-31",
    quarterBundle: {
      meta: {
        topicId: "earnings:2026-03-31",
        topicKind: "earnings",
        status: "active",
        version: 1,
        artifactSubject: "earnings:2026-03-31",
        periodEnd: "2026-03-31",
        fiscalPeriod: null,
        canonicalAccession: "0009999999-26-000002",
        sources: [
          { sourceId: primary.ref.accession, accessionNumber: primary.ref.accession, form: "10-Q", filingDate: "2026-05-10", disclosureKind: "periodic-report" },
          { sourceId: companion.ref.accession, accessionNumber: companion.ref.accession, form: "8-K", filingDate: "2026-05-01", disclosureKind: "earnings-release" },
        ],
      },
      priorArtifactSubject: companion.ref.accession,
      priorVersion: 1,
      incomingSourceIds: [primary.ref.accession],
      companionMaterials: [companion.ref],
    },
  };

  const built = buildFilingWorkspaceSpec({
    spec,
    profile: profileById("periodic"),
    snapshot: primary,
    priorSnapshots: [companion],
  });
  const exec = makeTempFsExecutor(tmpRoot);
  await materializeWorkspace(exec, built.workspaceSpec);

  const companionSection = await exec.readFile(`/workspace/in/prior/${companion.ref.accession}/sections/001-financial-statements.md`);
  assert.match(companionSection, /\[source: b_companion_guidance\]/);
  assert.ok(built.validSourceRefs.includes("b_companion_guidance"));

  const recipe = filingBashRecipe({
    env: {} as unknown as AnalysisEnv,
    spec,
    profile: profileById("periodic"),
    snapshot: primary,
    publicationBases: [],
    priorSnapshots: [companion],
    getExecutor: () => exec,
  });
  const opened = recipe.open(spec);
  assert.equal(opened.periodic?.materials.length, 2);
});

test("buildFilingCheckScript catches invalid enums/HTML/values and passes 1-point outlook series + multiple unit", async (t) => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "spontra-check-py-"));
  t.after(async () => {
    await execFileAsync("/bin/bash", ["-lc", `chmod -R u+w "${tmpRoot}"`]).catch(() => undefined);
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  const snapshot = sampleSnapshot();
  const spec = sampleSpec(snapshot);
  const built = buildFilingWorkspaceSpec({ spec, profile: profileById("current"), snapshot });
  const exec = makeTempFsExecutor(tmpRoot);
  await materializeWorkspace(exec, built.workspaceSpec);

  await exec.writeFile(
    "/workspace/out/calc.py",
    `import json, os, pathlib
lines = (pathlib.Path(os.environ["SPONTRA_IN_DIR"]) / "filing" / "facts.jsonl").read_text().strip().splitlines()
facts = {json.loads(line)["ref"]: json.loads(line) for line in lines}
rev_to_op = round(facts["f1"]["valueBase"] / facts["f2"]["valueBase"], 2)
out = [
  {
    "id": "calc_rev_op_mult",
    "label": "Revenue to Operating Income Multiple",
    "codeSnippet": "round(f1 / f2, 2)",
    "value": rev_to_op,
    "unit": "multiple",
    "inputs": [{"ref": "f1"}, {"ref": "f2"}]
  },
  {
    "id": "calc_neg_pct",
    "label": "Negative Delta",
    "codeSnippet": "-80.74",
    "value": -80.74,
    "unit": "percent",
    "inputs": [{"ref": "f1"}]
  }
]
(pathlib.Path(os.environ["SPONTRA_OUT_DIR"]) / "computations.json").write_text(json.dumps(out))
print("wrote 2 computations")
`,
  );
  const calcRun = await exec.exec([
    "/bin/bash",
    "-lc",
    "SPONTRA_IN_DIR=/workspace/in SPONTRA_OUT_DIR=/workspace/out python3 /workspace/out/calc.py",
  ]);
  assert.equal(calcRun.exitCode, 0);

  await exec.writeFile(
    "/workspace/out/charts/rev-outlook.json",
    JSON.stringify({
      id: "rev-outlook",
      title: "Revenue & Outlook",
      aspect: "wide",
      span: "quarter",
      mark: "bar",
      series: [
        {
          id: "actual",
          label: "Reported Revenue",
          unit: "USD",
          points: [
            { end: "2025-12-31", value: 1_000_000_000 },
            { end: "2026-03-31", value: 1_200_000_000 },
          ],
        },
        {
          id: "outlook",
          label: "Guidance Midpoint",
          unit: "USD",
          points: [{ end: "2026-06-30", value: 1_300_000_000 }],
        },
      ],
    }),
  );

  // Invalid meta enums + missing <h2> + computed value mismatch should all fail check.py
  await exec.writeFile(
    "/workspace/out/meta.json",
    JSON.stringify({
      title: "Q1 Summary",
      category: "earnings",
      reportCard: {
        overallSignal: { direction: "up", strength: 2 },
        highlights: [{ text: "Revenue hit $1.2B", sourceIds: ["f1"] }],
      },
      investmentChains: [
        {
          id: "chain-1",
          priorAssumption: "Multiple 3x",
          newEvidence: "Multiple reached 4x",
          revisedAssumption: "Multiple 4x",
          financialEffect: "+1x",
          valuationEffect: "Neutral",
          quantificationStatus: "partially quantified in filing",
          sourceIds: ["f1"],
          computationRefs: ["calc_rev_op_mult"],
          missingInputs: [],
          counterEvidence: "One quarter",
          verification: "Check next quarter",
          window: "1Q",
        },
      ],
    }),
  );
  await exec.writeFile(
    "/workspace/out/blocks/summary.html",
    `<p>Multiple is <data value="99" data-ref="calc_rev_op_mult" data-origin="computed">4.0x</data> and drop is <data value="-80.74" data-ref="calc_neg_pct" data-origin="computed">80.7%</data>.</p><figure data-chart="rev-outlook"></figure>`,
  );

  const badCheck = await exec.exec([
    "/bin/bash",
    "-lc",
    "SPONTRA_IN_DIR=/workspace/in SPONTRA_OUT_DIR=/workspace/out python3 /workspace/check.py",
  ]);
  assert.equal(badCheck.exitCode, 1);
  assert.match(badCheck.stdout, /invalid category/);
  assert.match(badCheck.stdout, /highlights\[0\]\.signal/);
  assert.match(badCheck.stdout, /quantificationStatus/);
  assert.match(badCheck.stdout, /<h2> heading/);
  assert.match(badCheck.stdout, /differs from computations\.json/);
  assert.match(badCheck.stdout, /shown '80\.7%' differs from computed -80\.74 percent/);

  // Fix meta + block -> check.py and full submit gate (1-point outlook + multiple unit) pass
  await exec.writeFile(
    "/workspace/out/meta.json",
    JSON.stringify({
      title: "Q1 Summary",
      category: "earnings_update",
      reportCard: {
        overallSignal: { direction: "up", strength: 2 },
        highlights: [{ signal: "positive", text: "Revenue to EBIT multiple at 4.0x", sourceIds: ["f1", "f2"] }],
      },
      investmentChains: [
        {
          id: "chain-1",
          priorAssumption: "Multiple 3x",
          newEvidence: "Multiple reached 4x",
          revisedAssumption: "Multiple 4x",
          financialEffect: "+1x",
          valuationEffect: "Neutral",
          quantificationStatus: "quantifiable",
          sourceIds: ["f1", "f2"],
          computationRefs: ["calc_rev_op_mult"],
          missingInputs: [],
          counterEvidence: "One quarter",
          verification: "Check next quarter",
          window: "1Q",
        },
      ],
    }),
  );
  await exec.writeFile(
    "/workspace/out/blocks/summary.html",
    `<h2>Q1 Revenue Reached $1.2B</h2><p>Revenue reached <data value="1200" data-ref="f1" data-origin="source">$1,200m</data> (<data value="4" data-ref="calc_rev_op_mult" data-origin="computed">4.0x</data> operating income).</p><figure data-chart="rev-outlook"></figure>`,
  );

  const goodCheck = await exec.exec([
    "/bin/bash",
    "-lc",
    "SPONTRA_IN_DIR=/workspace/in SPONTRA_OUT_DIR=/workspace/out python3 /workspace/check.py",
  ]);
  assert.equal(goodCheck.exitCode, 0, goodCheck.stdout + goodCheck.stderr);

  const scriptText = buildFilingCheckScript({ requiredBlocks: ["summary"], isEvolution: false, requireEarningsQuestions: false });
  assert.match(scriptText, /earnings_update/);

  const state: FilingBashState = {
    operationId: spec.sessionId,
    sandboxId: `filing:${spec.sessionId}`,
    composer: openComposer({
      kind: "filing-report",
      ticker: spec.ticker,
      subject: spec.filing.accessionNumber,
      title: "TEST 8-K",
      lang: "en",
    }),
    web: {},
    sourceProvenance: built.sourceProvenance,
    validSourceRefs: built.validSourceRefs,
  };
  let publishedOk = false;
  const gateRes = await runFilingBashSubmitGate(state, exec, { supportsVision: false }, {
    env: {} as unknown as AnalysisEnv,
    spec,
    profile: profileById("current"),
    snapshot,
    publicationBases: [],
    compileCss: async () => "",
    semanticAudit: async () => [],
    saveDraft: async () => ({ version: 1, hash: "h-check", html: "<section/>" }),
    renderReview: async () => null,
    publish: async () => { publishedOk = true; },
  });
  assert.equal(gateRes.ok, true, JSON.stringify(gateRes));
  assert.equal(publishedOk, true);
  assert.ok(state.composer.charts["rev-outlook"]);
});

test("toLegacyComputed preserves narrative block refs and chained computation refs in state.periodic.computed.inputRefs", async (t) => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "spontra-narrative-lineage-"));
  t.after(async () => {
    await execFileAsync("/bin/bash", ["-lc", `chmod -R u+w "${tmpRoot}"`]).catch(() => undefined);
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  const snapshot = sampleSnapshot();
  const spec = sampleSpec(snapshot);
  const built = buildFilingWorkspaceSpec({ spec, profile: profileById("current"), snapshot });
  const exec = makeTempFsExecutor(tmpRoot);
  await materializeWorkspace(exec, built.workspaceSpec);

  await exec.writeFile(
    "/workspace/out/calc.py",
    `import json, os, pathlib
out = [
  {
    "id": "calc_guide_gm_mid",
    "label": "Guided gross margin midpoint",
    "codeSnippet": "(71.0 + 72.0) / 2",
    "value": 71.5,
    "unit": "percent",
    "inputs": [{"ref": "b1"}]
  },
  {
    "id": "calc_guide_gm_drop_bps",
    "label": "Gross margin stepdown bps",
    "codeSnippet": "(calc_guide_gm_mid - 74.8) * 100",
    "value": -330.0,
    "unit": "bps",
    "inputs": [{"ref": "calc_guide_gm_mid"}, {"ref": "b1"}]
  }
]
(pathlib.Path(os.environ["SPONTRA_OUT_DIR"]) / "computations.json").write_text(json.dumps(out))
`,
  );
  await exec.exec([
    "/bin/bash",
    "-lc",
    "SPONTRA_IN_DIR=/workspace/in SPONTRA_OUT_DIR=/workspace/out python3 /workspace/out/calc.py",
  ]);
  await exec.writeFile(
    "/workspace/out/meta.json",
    JSON.stringify({
      title: "Guided Margin Check",
      category: "earnings_update",
      investmentChains: [
        {
          id: "chain-gm",
          priorAssumption: "74.8% margin",
          newEvidence: "71.5% midpoint",
          revisedAssumption: "Lower margin",
          financialEffect: "-330 bps",
          valuationEffect: "Lower gross profit",
          quantificationStatus: "quantifiable",
          sourceIds: ["b1"],
          computationRefs: ["calc_guide_gm_mid", "calc_guide_gm_drop_bps"],
          missingInputs: [],
          counterEvidence: "Initial ramp",
          verification: "Check next Q",
          window: "1Q",
        },
      ],
    }),
  );
  await exec.writeFile(
    "/workspace/out/blocks/summary.html",
    `<h2>Guidance Preserves Narrative Refs</h2><p>Midpoint is <data value="71.5" data-ref="calc_guide_gm_mid" data-origin="computed">71.5%</data> (<data value="-330" data-ref="calc_guide_gm_drop_bps" data-origin="computed">-330 bps</data>).</p>`,
  );

  const state: FilingBashState = {
    operationId: spec.sessionId,
    sandboxId: `filing:${spec.sessionId}`,
    composer: openComposer({
      kind: "filing-report",
      ticker: spec.ticker,
      subject: spec.filing.accessionNumber,
      title: "TEST 8-K",
      lang: "en",
    }),
    web: {},
    sourceProvenance: built.sourceProvenance,
    validSourceRefs: built.validSourceRefs,
  };
  let seenInputRefs: string[] = [];
  const gateRes = await runFilingBashSubmitGate(state, exec, { supportsVision: false }, {
    env: {} as unknown as AnalysisEnv,
    spec,
    profile: profileById("current"),
    snapshot,
    publicationBases: [],
    compileCss: async () => "",
    semanticAudit: async (s) => {
      seenInputRefs = s.periodic?.computed.calc_guide_gm_drop_bps?.inputRefs ?? [];
      return [];
    },
    saveDraft: async () => ({ version: 1, hash: "h-lin", html: "<section/>" }),
    renderReview: async () => null,
    publish: async () => {},
  });
  assert.equal(gateRes.ok, true, JSON.stringify(gateRes));
  assert.deepEqual(state.periodic?.computed.calc_guide_gm_mid?.inputRefs, ["b1"]);
  assert.deepEqual(seenInputRefs, ["calc_guide_gm_mid", "b1"]);
});
