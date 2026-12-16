import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { buildInlinePreviewDocument, computeInlineBlockClips, summarizeProbePasses } from "./browser-probe.ts";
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

test("summarizeProbePasses preserves measured geometry without shots and sorts shots round-robin across viewports", () => {
  const noShots = summarizeProbePasses(
    [
      {
        viewport: { name: "desktop", width: 1440, height: 900, dark: false, parts: 3 },
        measured: { stageWidth: 756, blocks: [{ id: "summary", x: 0, y: 0, width: 756, height: 240 }], problems: [] },
        frameRect: { x: 0, y: 0, width: 756, height: 240 },
        shots: [],
      },
    ],
    ["summary"],
    [],
  );
  assert.deepEqual(noShots.measured.desktop, ["summary"]);
  assert.equal(noShots.shots.length, 0);

  const img = { mediaType: "image/png" as const, base64: "AA==" };
  const sorted = summarizeProbePasses(
    [
      {
        viewport: { name: "desktop", width: 1440, height: 900, dark: false, parts: 3 },
        measured: { stageWidth: 756, blocks: [{ id: "summary", x: 0, y: 0, width: 756, height: 240 }, { id: "risks", x: 0, y: 260, width: 756, height: 240 }], problems: [] },
        frameRect: { x: 0, y: 0, width: 756, height: 500 },
        shots: [
          { block: "summary", part: 1, height: 240, image: img },
          { block: "summary", part: 2, height: 240, image: img },
          { block: "risks", part: 1, height: 240, image: img },
        ],
      },
      {
        viewport: { name: "mobile", width: 390, height: 844, dark: false, mobile: true, parts: 3 },
        measured: { stageWidth: 358, blocks: [{ id: "summary", x: 0, y: 0, width: 358, height: 240 }], problems: [] },
        frameRect: { x: 0, y: 0, width: 358, height: 240 },
        shots: [{ block: "summary", part: 1, height: 240, image: img }],
      },
    ],
    ["summary", "risks"],
    [],
  );
  assert.deepEqual(
    sorted.shots.map((s) => `${s.viewport}:${s.block}:${s.part}`),
    ["desktop:summary:1", "mobile:summary:1", "desktop:risks:1", "desktop:summary:2"],
  );
});
