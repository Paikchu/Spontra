import type { WorkspaceRuntimeValue } from "@cloudflare/computer";
import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyWorkspaceWebState } from "../../../../ai/computer/index.ts";
import {
  businessTools,
  evidenceDocuments,
  mergeEvidence,
  passageAt,
  type EvidenceEntry,
  type SourceDocument,
} from "./evidence.ts";

const quote = "试用期按月收费";
const entry = { sourceId: "ref-1", quote, claim: "试用期采用月付", scope: "本期试用客户" };

function fixture(docs: SourceDocument[]) {
  let saved: EvidenceEntry[] = [];
  const { collectEvidence } = businessTools({
    ticker: "TEST",
    documents: () => docs,
    save: async (entries) => {
      saved = mergeEvidence(saved, entries);
    },
  });
  const ctx = {} as never;
  return {
    saved: () => saved,
    list: async () => (await collectEvidence!([], ctx)) as { sourceId: string }[],
    collect: async (...items: WorkspaceRuntimeValue[]) =>
      (await collectEvidence!([items], ctx)) as {
        ok: boolean;
        saved: number;
        rejected: { index: number; error: string; offsets?: number[] }[];
        located: { sourceId: string; offset: number; quote: string; support: string }[];
      },
  };
}

test("offline evidence admits supplied prose but a URL, dates and a link directory supply no article body", async () => {
  const state = emptyWorkspaceWebState();
  const url = "https://issuer.example.test/terms";
  const docs = evidenceDocuments(state, [
    { kind: "text", content: "2026-12-01\r\n" + url + "\r\n" + quote },
    { kind: "url", content: url },
    { kind: "text", content: url },
    { kind: "text", content: "材料目录\n" + url },
    { kind: "text", content: "# 参考资料\n" + url },
    { kind: "text", content: "2026-12-01\n" + url },
    { kind: "text", content: "参考目录\n产品 " + url + "\n价格 " + url + "/price" },
    { kind: "text", content: "   " },
  ]);
  const t = fixture(docs);
  assert.deepEqual(
    (await t.list()).map((d) => d.sourceId),
    ["ref-1"],
  );
  const result = await t.collect(entry, { ...entry, quote: url }, { ...entry, sourceId: "ref-2" });
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.rejected.map((r) => [r.index, r.error]),
    [
      [1, "invalid_entry"],
      [2, "unknown_source"],
    ],
  );
  assert.equal(t.saved().length, 1);
  assert.equal(t.saved()[0]?.url, url);
  assert.deepEqual(state.used, { searches: 0, webReads: 0 });
});

test("a mixed batch saves only located body text and never promotes search summaries or stitched excerpts", async () => {
  const state = emptyWorkspaceWebState();
  const url = "https://issuer.example.test/terms";
  const hit = { id: "h1", title: "合同示例", url, snippet: "所有客户均可终身免费", publishedAt: "2026-01-01" };
  state.hits.push(hit);
  state.fetched.w1 = {
    id: "w1",
    title: hit.title,
    url,
    publishedAt: hit.publishedAt,
    text: quote + "，正式合同另议。",
    sha256: "fixture",
  };
  const t = fixture(evidenceDocuments(state, []));
  const good = { ...entry, sourceId: "w1" };
  const result = await t.collect(
    { ...good, sourceId: hit.id },
    { ...good, quote: hit.snippet },
    good,
    { ...good, quote: "试用期正式合同" },
    { ...good, quote: "   " },
    { ...good, quote: "......" },
  );
  assert.equal(result.saved, 1);
  assert.deepEqual(
    result.rejected.map((r) => r.index),
    [0, 1, 3, 4, 5],
  );
  assert.equal(t.saved()[0]?.date, hit.publishedAt);
  assert.equal(t.saved()[0]?.quote, quote);
});

test("matching the original words cannot certify either a related or unrelated claim", async () => {
  const t = fixture([{ id: entry.sourceId, title: "价目表", text: quote }]);
  const result = await t.collect(entry, { ...entry, claim: "该企业的专利能保障长期垄断" });
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.located.map((r) => r.support),
    ["pending", "pending"],
  );
  assert.equal(t.saved().length, 2);
});

test("repeated and overlapping quotes require an explicit matching offset", async () => {
  const text = "测试前缀📦" + quote + "，第二组" + quote;
  const t = fixture([{ id: entry.sourceId, title: "合同", text }]);
  const first = text.indexOf(quote),
    second = text.lastIndexOf(quote);
  const result = await t.collect(
    entry,
    { ...entry, offset: second + 1 },
    { ...entry, offset: second },
    { ...entry, offset: -1 },
  );
  assert.deepEqual(
    result.rejected.map((r) => r.error),
    ["ambiguous", "not_found", "invalid_entry"],
  );
  assert.deepEqual(result.rejected[0]?.offsets, [first, second]);
  assert.equal(t.saved().length, 1);
  assert.equal(t.saved()[0]?.offset, second);
  const overlap = fixture([{ id: entry.sourceId, title: "重复", text: "AAAAA" }]);
  assert.deepEqual((await overlap.collect({ ...entry, quote: "AAAA" })).rejected[0]?.offsets, [0, 1]);
});

test("layout whitespace and metacharacters retain original text and UTF-16 location for review", async () => {
  const original = "Plan (A+)\r\n   costs $4.50 [USD]";
  const text = "📦" + "原".repeat(220) + original + "，仅供试用。";
  const source = { id: entry.sourceId, title: "合同", text };
  const t = fixture([source]);
  const result = await t.collect({ ...entry, quote: " Plan (A+) costs $4.50 [USD] " });
  const saved = t.saved()[0]!;
  assert.equal(result.located[0]?.quote, original);
  assert.equal(saved.offset, text.indexOf(original));
  const context = passageAt(source, saved)!;
  assert.equal(context.start, saved.offset - 160);
  assert.ok(context.text.includes(original + "，仅供试用。"));
  assert.equal(passageAt({ ...source, id: "other" }, saved), null);
  assert.equal(passageAt({ ...source, text: "已改写" }, saved), null);
});

test("repeated submissions deduplicate by passage, claim and scope, retaining a bounded history", async () => {
  const t = fixture([{ id: entry.sourceId, title: "合同", text: quote }]);
  await t.collect(entry, entry);
  await t.collect(entry, { ...entry, scope: "新增客户" });
  assert.equal(t.saved().length, 2);
  const recent = Array.from({ length: 35 }, (_, i) => ({ ...t.saved()[0]!, claim: "陈述" + i }));
  const merged = mergeEvidence(t.saved(), recent);
  assert.equal(merged.length, 32);
  assert.equal(merged[0]?.claim, "陈述3");
  assert.equal(merged.at(-1)?.claim, "陈述34");
});
