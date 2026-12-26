import { test } from "node:test";
import assert from "node:assert/strict";
import { businessGuide, classifyLines, filingLeads } from "./classifier.ts";
import { validatePlanPatch } from "../../planner.ts";

test("industry and charging methods are selected per line and survive edits", () => {
  const businessLines = classifyLines([
    { line: "门店", industry: "retail", models: ["membership"] },
    { line: "云服务", industry: "cloud", models: ["usage", "subscription"] },
  ]);
  const guide = businessGuide(businessLines);
  assert.match(guide, /一篮子商品/);
  assert.match(guide, /预订容量/);
  assert.match(guide, /会员制/);
  assert.doesNotMatch(guide, /量产良率/);
  const patch = validatePlanPatch({ businessLines, summary: "研究", items: [] }, { items: [{ goal: "按产品核实" }] });
  assert.ok(patch.ok);
  assert.deepEqual(patch.plan.businessLines, businessLines);
});

test("fallback uses product disclosures, rejects untrusted keys and makes no ticker guesses", () => {
  assert.deepEqual(
    classifyLines(null, ["Cloud", "保险", "Cloud storage"]).map((l) => l.industry),
    ["cloud", "insurance"],
  );
  assert.equal(classifyLines([], ["其他"])[0]?.industry, "generic");
  assert.deepEqual(classifyLines([{ line: "服务", industry: "../x", models: ["invalid"] }]), [
    { line: "服务", industry: "generic", models: [] },
  ]);
  assert.doesNotMatch(businessGuide(classifyLines([{ line: "bad\ninput", industry: "retail" }])), /bad/);
});

test("retail financial products retain the financial profile and valid charging methods survive", () => {
  assert.deepEqual(
    classifyLines(null, ["Retail Banking", "Retail Insurance"]).map((l) => l.industry),
    ["banking", "insurance"],
  );
  const lines = classifyLines([
    { line: "企业应用", industry: "SaaS", models: ["subscription", "bad", "subscription"] },
  ]);
  assert.deepEqual(lines, [{ line: "企业应用", industry: "software", models: ["subscription"] }]);
});

test("a truncated plan can use a labelled filing even without financial product fields", () => {
  const leads = filingLeads([
    { kind: "text", label: "20-F 业务描述", content: "本公司业务包括云计算及企业软件。" },
    { kind: "text", label: "竞争对手", content: "保险和零售" },
  ]);
  assert.deepEqual(
    classifyLines(null, leads).map((line) => line.industry),
    ["cloud", "software"],
  );
});
