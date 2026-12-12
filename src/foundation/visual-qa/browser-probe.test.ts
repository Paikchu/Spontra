import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { buildInlinePreviewDocument, computeInlineBlockClips } from "./browser-probe.ts";
import { INLINE_FRAME_CSS, INLINE_TOKENS_CSS } from "./inline-frame-styles.ts";

const normalizeCss = (css: string) => css.replace(/\r\n/g, "\n").replace(/\n{2,}/g, "\n\n").trim();

test("inline-frame-styles matches web/preview/tokens.css and frame.css", () => {
  const tokens = fs
    .readFileSync(path.resolve("web/preview/tokens.css"), "utf8")
    .replace(/@font-face\s*\{[^}]*\}/g, "");
  const frame = fs
    .readFileSync(path.resolve("web/preview/artifact-frame/frame.css"), "utf8")
    .replace(/@import\s+"..\/tokens\.css";/, "");

  assert.equal(normalizeCss(INLINE_TOKENS_CSS), normalizeCss(tokens));
  assert.equal(normalizeCss(INLINE_FRAME_CSS), normalizeCss(frame));
});

test("computeInlineBlockClips emits distinct document-space y offsets per block", () => {
  const blocks = [
    { id: "summary", x: 342, y: 28, width: 756, height: 506 },
    { id: "highlights", x: 342, y: 562, width: 756, height: 1364 },
    { id: "risks", x: 342, y: 1954, width: 756, height: 913 },
    { id: "overlooked", x: 342, y: 2895, width: 756, height: 1426 },
  ];
  const viewport = { width: 1440, height: 900, parts: 3 };
  const allClips = blocks.map((b) => computeInlineBlockClips(b, viewport));

  assert.deepEqual(allClips[0]!.map((c) => c.clip.y), [28]);
  assert.deepEqual(allClips[1]!.map((c) => c.clip.y), [562, 1382]);
  assert.deepEqual(allClips[2]!.map((c) => c.clip.y), [1954, 2774]);
  assert.deepEqual(allClips[3]!.map((c) => c.clip.y), [2895, 3715]);

  const ys = allClips.flat().map((c) => c.clip.y);
  assert.equal(new Set(ys).size, ys.length);
  assert.ok(ys.every((y) => y > 0));
});

test("buildInlinePreviewDocument embeds artifact-frame typography, link, button, and table rules", () => {
  const doc = buildInlinePreviewDocument({ html: `<section data-block="summary"><p>Hi</p></section>`, css: "", dark: false });
  assert.ok(doc.includes("article[data-artifact] a"));
  assert.ok(doc.includes(":where(article[data-artifact] button)"));
  assert.ok(doc.includes(`[data-slot="table-container"]`));
  assert.ok(doc.includes(`[data-slot="accordion-trigger"]`));
  assert.ok(doc.includes(":root.light"));
});
