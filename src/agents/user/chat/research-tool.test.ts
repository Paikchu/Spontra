import assert from "node:assert/strict";
import { test } from "node:test";
import { sha256 } from "../../../lib/sha256.ts";
import { extractMarkdownMeta, extractValuationDrivers } from "../../research/index.ts";
import { buildUserAgentTools } from "./tools.ts";

async function fixture(repeats: number, legacy = false) {
  const sections = Array.from({ length: 50 }, (_, i) => `## 产品 ${i + 1}\n具体功能与适用场景`);
  const drivers = Array.from({ length: 4 }, (_, i) => [
    `### 套餐 ${i + 1} 的续约价格提高`, "- 变量：定价",
    "- 传导：" + "续约涨价".repeat(repeats),
    "- 依据：[报价表](https://example.test/plan) " + "价格变化".repeat(repeats),
    "- 反证：" + "客户折价".repeat(repeats),
    "- 信心：中", "- 指标：" + "成交单价".repeat(repeats),
    "- 复核：" + "下次续约".repeat(repeats),
    "- 上调：" + "持续提价".repeat(repeats),
    "- 下调：" + "客户流失".repeat(repeats),
  ].join("\n"));
  const body = ["# 公司业务", ...sections, "## 估值假设与验证信号", ...drivers].join("\n\n");
  const report = await extractValuationDrivers(body, "TEST", "2026-12-26", [
    { id: "w2", url: "https://example.test/plan", text: "价格变化", title: "报价表" },
  ]);
  assert.ok(report.ok);
  const content = JSON.stringify(report.value);
  const row = {
    skill_id: "business", publication_id: "doc", ticker: "TEST", body_r2_key: "pub/doc.md",
    materials_r2_prefix: legacy ? null : "pub/doc/" + await sha256(content),
    content_sha256: await sha256(body), toc_json: JSON.stringify(extractMarkdownMeta(body).toc),
    data_as_of: "2026-12-26",
  };
  const env = {
    DB: { prepare: () => ({ bind: () => ({ first: async () => row, all: async () => ({ results: [] }) }) }) },
    SEC_FILINGS: { get: async (key: string) => ({ text: async () => key === row.body_r2_key ? body : content }) },
  };
  const tool = buildUserAgentTools({ env, onToolProgress: () => {} } as never)
    .find(t => t.name === "read_research_report")!;
  return { tool, report: report.value };
}

test("UserAgent reads later TOC sections and leaves short or legacy reports intact", async () => {
  for (const legacy of [false, true]) {
    const { tool, report } = await fixture(1, legacy);
    const section = JSON.parse(await tool.execute({ publicationId: "doc", sectionIndex: 51 }));
    assert.equal(section.sectionIndex, 51);
    assert.match(section.sectionMarkdown, /估值假设与验证信号/);
    assert.deepEqual(section.valuationDrivers, legacy ? undefined : report);
    const product = JSON.parse(await tool.execute({ publicationId: "doc", sectionIndex: 49 }));
    assert.equal(product.sectionTitle, "产品 49");
    assert.equal(product.valuationDrivers, undefined);
  }
});

test("UserAgent drops duplicate Markdown before it splits a valuation response", async () => {
  const { tool, report } = await fixture(58);
  const page = JSON.parse(await tool.execute({ publicationId: "doc", sectionIndex: 51 }));
  assert.equal(page.sectionMarkdownOmitted, true);
  assert.equal(page.nextDriverOffset, null);
  assert.deepEqual(page.valuationDrivers, report);
});

test("all long drivers are available exactly once via the immutable publication ID", async () => {
  const { tool, report } = await fixture(200);
  const all = [];
  let publicationId = "business:TEST";
  let offset = 0;
  while (offset < report.drivers.length) {
    const raw = await tool.execute({ publicationId, sectionIndex: 51, driverOffset: offset });
    assert.ok(raw.length <= 14_000);
    const page = JSON.parse(raw);
    assert.equal(page.totalDrivers, report.drivers.length);
    assert.equal(page.valuationDrivers.reportSha256, report.reportSha256);
    assert.equal(page.driverOffset, offset);
    assert.ok(page.valuationDrivers.drivers.length > 0 && page.valuationDrivers.drivers.length < page.totalDrivers);
    all.push(...page.valuationDrivers.drivers);
    assert.equal(page.nextDriverOffset, all.length < page.totalDrivers ? all.length : null);
    offset = all.length;
    publicationId = page.publication.publicationId;
  }
  assert.deepEqual(all, report.drivers);
  for (const [id, driverOffset] of [["business:TEST", 1], ["doc", 4]]) {
    assert.ok(JSON.parse(await tool.execute({ publicationId: id, sectionIndex: 51, driverOffset })).error);
  }
});
