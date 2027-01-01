import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyResearchWebSnapshot } from "../types.ts";
import { evidenceDocuments, passageAt } from "./evidence.ts";

const quote = "试用期按月收费";

test("offline evidence admits supplied prose but a URL, dates and a link directory supply no article body", () => {
  const web = emptyResearchWebSnapshot();
  const url = "https://issuer.example.test/terms";
  const docs = evidenceDocuments(web, [
    { kind: "text", content: "2026-12-01\r\n" + url + "\r\n" + quote },
    { kind: "url", content: url },
    { kind: "text", content: url },
    { kind: "text", content: "材料目录\n" + url },
    { kind: "text", content: "# 参考资料\n" + url },
    { kind: "text", content: "2026-12-01\n" + url },
    { kind: "text", content: "参考目录\n产品 " + url + "\n价格 " + url + "/price" },
    { kind: "text", content: "   " },
  ]);
  assert.deepEqual(
    docs.map((d) => d.id),
    ["ref-1"],
  );
  assert.equal(docs[0]?.url, url);
});

test("evidenceDocuments hydrates SDK web pages with both final and requested URLs plus dates", () => {
  const docs = evidenceDocuments(
    {
      used: { searches: 1, webReads: 1 },
      pages: [
        {
          id: "w1234567890abcdef",
          url: "https://issuer.example.test/redirect",
          finalUrl: "https://issuer.example.test/terms",
          title: "合同示例",
          publishedAt: "2026-01-01",
          sha256: "fixture",
          r2Key: null,
          text: quote + "，正式合同另议。",
          createdAt: 1,
        },
        {
          id: "wblank00000000000",
          url: "https://issuer.example.test/empty",
          finalUrl: "",
          title: "空白页",
          publishedAt: null,
          sha256: "empty",
          r2Key: null,
          text: "   ",
          createdAt: 2,
        },
      ],
    },
    [],
  );
  assert.equal(docs.length, 1);
  assert.equal(docs[0]?.id, "w1234567890abcdef");
  assert.equal(docs[0]?.url, "https://issuer.example.test/terms");
  assert.equal(docs[0]?.finalUrl, "https://issuer.example.test/redirect");
  assert.equal(docs[0]?.date, "2026-01-01");
});

test("passageAt returns surrounding context only when offset and quote match verbatim", () => {
  const text = "测试前缀📦" + quote + "，第二组" + quote;
  const doc = { id: "ref-1", title: "合同", text };
  const first = text.indexOf(quote);
  const hit = passageAt(doc, { sourceId: "ref-1", quote, claim: "试用期月付", scope: "本期", offset: first });
  assert.ok(hit);
  assert.ok(hit.text.includes(quote));
  assert.equal(
    passageAt(doc, { sourceId: "ref-1", quote, claim: "试用期月付", scope: "本期", offset: first + 1 }),
    null,
  );
});
