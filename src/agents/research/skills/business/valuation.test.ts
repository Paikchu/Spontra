import assert from "node:assert/strict";
import { test } from "node:test";
import { extractValuationDrivers } from "./valuation.ts";
import { sha256 } from "../../../../lib/sha256.ts";

const section = (name: string, variable: string) => `### ${name}
- **变量**：${variable}
- 传导：付款频率改变贡献收入
- 依据：[价目表](https://example.test/prices) 月度明码定价
- 反证：折扣可能抵消提价
- 信心：中
- 指标：续签后的实际单价
- 复核：下一次合同续约
- 上调：客户不依赖折扣
- 下调：客户要求更高折扣`;
const doc = [
  "# 企业简介",
  "## 估值假设与验证信号",
  section("续约仍能维持", "留存"),
  section("付款价格提升", "定价"),
  "## 参考资料",
  "### 文档",
].join("\n\n");
const source = { id: "w1", url: "https://example.test/prices", title: "价格", text: "月度明码定价" };
test("one correction identifies every assumption that lacks its own source", async () => {
  const bad = doc.replaceAll("[价目表](https://example.test/prices)", "参考前文");
  const result = await extractValuationDrivers(bad, "TEST", "2026-01-01", [source]);
  assert.equal(result.ok, false);
  assert.match(result.issue, /续约仍能维持/);
  assert.match(result.issue, /付款价格提升/);
  const repaired = await extractValuationDrivers(bad.replaceAll("参考前文", "【w1】"), "TEST", "2026-01-01", [source]);
  assert.ok(repaired.ok);
});
test("driver records use the exact final report, a verified source and the right section", async () => {
  const result = await extractValuationDrivers(doc.replaceAll("\n", "\r\n"), "TEST", "2026-01-01", [source]);
  assert.ok(result.ok);
  assert.deepEqual(
    result.value.drivers.map((d) => d.variable),
    ["留存", "定价"],
  );
  assert.deepEqual(result.value.drivers[0]!.sources, [{ id: "w1", url: source.url }]);
  assert.equal(result.value.reportSha256, await sha256(doc));
});
test("reject missing evidence, invented assignments, repeated hypotheses and identical directions", async () => {
  for (const bad of [
    doc.replace("留存", "0.5"),
    doc.replace("付款价格提升", "续约仍能维持"),
    doc.replace("客户不依赖折扣", "客户要求更高折扣"),
    doc.replace("复核", "未给"),
    doc.replace("example.test", "unknown.test"),
  ]) {
    assert.equal((await extractValuationDrivers(bad, "TEST", "2026-01-01", [source])).ok, false);
  }
  const unknown = doc.replaceAll(/依据：.*$/gm, "依据：待核实具体价格").replaceAll("信心：中", "信心：低");
  const result = await extractValuationDrivers(unknown, "TEST", "2026-01-01", []);
  assert.ok(result.ok);
  assert.equal(result.value.drivers[0]!.sources.length, 0);
});

test("URLs cannot masquerade as evidence IDs and conflicting hidden fields cannot overwrite prose", async () => {
  const docs = [source, { id: "ref-1", title: "补充", text: "已挂载的经营说明" }];
  for (const bad of [
    doc.replace("https://example.test/prices", "https://other.test/ref-1"),
    doc.replace("月度明码", "[冒用](https://other.test) 月度明码"),
    doc.replace("折扣可能", "[反例](https://other.test) 折扣可能"),
    doc.replace("- 传导：", "- 变量：定价\n- 传导："),
    doc.replace("月度明码定价", "月度明码定价\n  客户均已签署永久免单合同。"),
    doc.replace("- 传导：", "~~~\n- 变量：定价\n~~~\n- 传导："),
  ])
    assert.equal((await extractValuationDrivers(bad, "TEST", "2026-01-01", docs)).ok, false);
  const anchored = await extractValuationDrivers(doc.replace("月度明码", "sec-123-0 月度明码"), "TEST", "2026-01-01", [
    { ...source, id: "sec-123-0" },
    { ...source, id: "sec-123-999" },
  ]);
  assert.ok(anchored.ok);
  assert.deepEqual(
    anchored.value.drivers[0]!.sources.map((s) => s.id),
    ["sec-123-0"],
  );
  assert.equal(anchored.value.drivers[1]!.sources.length, 2);
});

test("multiple valuation chapters cannot bind another section's assumptions", async () => {
  const result = await extractValuationDrivers(doc + "\n\n" + doc, "TEST", "2026-01-01", [source]);
  assert.equal(result.ok, false);
});

test("support and contrary evidence keep distinct source IDs", async () => {
  const other = { ...source, id: "w2", url: "https://example.test/alternate" };
  const result = await extractValuationDrivers(
    doc.replace("折扣可能", "[对手](https://example.test/alternate)折扣可能"),
    "TEST",
    "2026-01-01",
    [source, other],
  );
  assert.ok(result.ok);
  const first = result.value.drivers[0]!;
  assert.deepEqual(
    first.sources.map((s) => s.id),
    ["w1"],
  );
  assert.deepEqual(
    first.counterSources?.map((s) => s.id),
    ["w2"],
  );
});
