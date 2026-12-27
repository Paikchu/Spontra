import assert from "node:assert/strict";
import { test } from "node:test";
import { linkedSources, citationIssue, reviewInput } from "./citations.ts";
import type { EvidenceEntry, SourceDocument } from "./evidence.ts";

const doc = { id: "ref-1", title: "定价说明", url: "https://docs.example.test/fees", text: "按月订阅，每月计费。" };
const entry = { sourceId: doc.id, quote: "按月订阅", claim: "按月订阅", offset: 0, scope: "试用结束后" };
const link = `[按月订阅](${doc.url})`;
const fact = `正式版按月订阅。${link}`;

test("link titles, headers, code and bibliography do not turn a note into a cited claim", () => {
  const body = [
    "# 按月订阅",
    "## 产品",
    link,
    "[ref-1]",
    "~~~",
    "按月订阅",
    "~~~",
    "## 参考资料",
    link,
    "按月订阅",
  ].join("\n");
  assert.ok(citationIssue(body, [doc], [entry]));
  assert.equal(reviewInput(body, [doc], [entry]).checks[0]?.line, 0);
  const real = body + "\n## 补充说明\n" + fact;
  const input = reviewInput(real, [doc], [entry]);
  assert.equal(input.checks.length, 2);
  assert.ok(input.checks.every((c) => c.line === 12));
  assert.equal(citationIssue(real, [doc], [entry]), null);
});

test("one valid inline link cannot hide another unverified URL or unsupported citation", () => {
  for (const extra of [
    "<https://other.test/>",
    "https://other.test/",
    '[标题](https://other.test/ "题注")',
    "[未知][source]",
    "[source]: https://other.test/",
    "[未知](https://other.test/ref-1)",
    "[伪造](https://other.test/)",
  ]) {
    assert.equal(linkedSources(fact + " " + extra, [doc]), null, extra);
    assert.ok(citationIssue(fact + "\n" + extra, [doc], []));
  }
  assert.deepEqual(linkedSources(`价格 [原文](<${doc.url}#annual> "标题")`, [doc]), [{ id: doc.id, url: doc.url }]);
  for (const text of [`已读：<${doc.url}#monthly>`, `已读：${doc.url}（查阅日）`, `已读：${doc.url}。`]) {
    assert.deepEqual(linkedSources(text, [doc]), [{ id: doc.id, url: doc.url }]);
    assert.equal(citationIssue(fact + "\n## 参考资料\n- " + text, [doc], []), null);
  }
  assert.deepEqual(linkedSources("价格 ref-1", [doc]), [{ id: doc.id, url: doc.url }]);
});

test("the fifth and subsequent quotations on a long page keep context, overlapping passages merge", () => {
  const long = {
    ...doc,
    text: Array.from({ length: 8 }, (_, i) => "定".repeat(1300) + "第" + i + "个句子及其适用范围").join(""),
  };
  const entries = Array.from({ length: 8 }, (_, i) => {
    const quote = "第" + i + "个句子";
    return { ...entry, quote, offset: long.text.indexOf(quote) };
  });
  const input = reviewInput(fact, [long], [...entries, entries[7]!]);
  const source = input.sources[0]!;
  assert.equal(source.passages.length, 8);
  for (const e of entries) {
    const segment = source.passages.find((s) => s.text.includes(e.quote))!;
    assert.ok(segment.text.includes(e.quote + "及其适用范围"));
    assert.equal(segment.start + segment.text.indexOf(e.quote), e.offset);
  }
});

test("large payloads prioritize cited documents and reduce redundant context without dropping quotations", () => {
  const docs: SourceDocument[] = Array.from({ length: 30 }, (_, i) => ({
    id: `ref-${i}`,
    title: "资料",
    text: "例".repeat(1400) + "客户按月支付账单" + "结".repeat(800),
  }));
  const body = Array.from({ length: 60 }, (_, i) => "营".repeat(160) + " ref-" + (i % 20)).join("\n");
  const entries: EvidenceEntry[] = Array.from({ length: 32 }, (_, i) => ({
    ...entry,
    quote: "客户按月支付账单",
    claim: "说".repeat(130),
    offset: 1400,
    sourceId: `ref-${i % 20}`,
  }));
  const input = reviewInput(body, docs, entries);
  assert.ok(new TextEncoder().encode(JSON.stringify(input)).length < 104_000);
  assert.equal(input.checks.length, 92);
  for (const e of entries)
    assert.ok(input.sources.find((s) => s.id === e.sourceId)?.passages.some((p) => p.text.includes(e.quote)));
});

test("reviewer sees the source beside each assertion regardless of the displayed link label", () => {
  const other = { ...doc, id: "ref-2", url: "https://demo.test/other" };
  const input = reviewInput(fact + " 另一款按年付费。[按月订阅](" + other.url + ")", [doc, other], []);
  assert.deepEqual(input.lines, ["[1] 正式版按月订阅。按月订阅〔ref-1〕 另一款按年付费。按月订阅〔ref-2〕"]);
  assert.deepEqual(
    input.checks.map((c) => c.sourceIds),
    [[doc.id], [other.id]],
  );
});

test("an adjacent shorthand citation has its own judgement and must never guess across sources or headings", () => {
  const also = { ...doc, id: "ref-2", url: "https://demo.test/another" };
  const docs = [doc, also];
  const statement = "因此客户均会续约（同上）。";
  const input = reviewInput(fact + "\n\n" + statement, docs, []);
  assert.deepEqual(
    input.checks.map((c) => c.sourceIds),
    [["ref-1"], ["ref-1"]],
  );
  assert.equal(input.lines[1], "[2] 因此客户均会续约（同上）〔ref-1〕。");
  for (const before of [fact + " [来源二](" + also.url + ")", fact + "\n### 新章节", fact + "\n中间没有引文。"]) {
    assert.match(citationIssue(before + "\n" + statement, docs, [])!, /同上/);
  }
});

test("citation validation scans source bodies once per report, keeping same-URL selection and blank-source rejection", () => {
  let reads = 0;
  const counted = (id: string, url: string, body: string): SourceDocument => ({
    id, url, title: id,
    get text() { reads++; return body; },
  });
  const docs = [
    counted("ref-1", doc.url + "#first", "第一个证据"),
    counted("ref-2", doc.url + "#second", "第二个证据"),
    counted("ref-3", "https://demo.test/empty", " \n "),
  ];
  const body = Array.from({ length: 40 }, (_, i) =>
    `已披露的收费规则 ${i} ref-2 [来源](${doc.url})`,
  ).join("\n");
  assert.equal(citationIssue(body, docs, []), null);
  assert.equal(reads, docs.length, "source eligibility is unchanged across lines");
  const input = reviewInput(body, docs, []);
  assert.ok(input.checks.every(c => c.sourceIds.join() === "ref-2"));
  assert.deepEqual(linkedSources(fact, docs)?.map(s => s.id), ["ref-1", "ref-2"]);
  assert.equal(linkedSources("空材料 ref-3", docs), null);
  assert.equal(linkedSources("空材料 [链接](https://demo.test/empty)", docs), null);
});
