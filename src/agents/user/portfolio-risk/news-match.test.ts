import { strict as assert } from "node:assert";
import test from "node:test";
import { compareNews, isObviousRecap, type MatchArticle } from "./news-match.ts";

const at = "2026-12-28T15:00:00Z";
const lead = (title: string, summary = "", ticker = "ALPHA"): MatchArticle => ({ title, summary, ticker, publishedAt: at });

test("wire copy is merged even when a news desk added formatting; revisions are not", () => {
  const source = lead("Alpha signs an agreement to supply Beta with storage", "First shipments are due in March.");
  const copy = lead("UPDATE 2 - ALPHA SIGNS AN AGREEMENT TO SUPPLY BETA WITH STORAGE", "First shipments are due in March");
  assert.deepEqual(compareNews(copy, source), { relation: "same", score: 1 });
  assert.equal(
    compareNews(lead("Alpha signs agreement to supply Beta with storage", source.summary), source).relation,
    "same",
  );
  copy.summary = "The regulator rejected the supply agreement.";
  assert.notEqual(compareNews(copy, source).relation, "same");
  assert.notEqual(
    compareNews(lead(source.title, "".padEnd(600, "a") + "approved"), lead(source.title, "".padEnd(600, "a") + "denied"))
      .relation,
    "same",
  );
});

test("different headlines and tickers for a shared event reach the batch comparator", () => {
  const first = lead(
    "Update: Shares of US Chipmakers Fall, Rare Earth Stocks Rise Premarket as Trump to Allow Export Controls Modernization Act to Become Law",
    "",
    "NVDA",
  );
  const other = lead(
    "MP Materials Climbs 4% and USA Rare Earth Jumps 8% After Trump Says He’ll Let the China Chip Export Bill Become Law Without His Signature",
    "",
    "AVGO",
  );
  assert.equal(compareNews(first, other).relation, "possible");
  assert.equal(compareNews(other, first).relation, "possible");
  assert.equal(compareNews(first, { ...other, ticker: first.ticker }).relation, "possible");
  assert.equal(
    compareNews(
      lead("特朗普表示将放任对华AI芯片出口限制法案不经签署生效", "新规涉及芯片流向追踪和出口限制。"),
      lead("《出口管制法案》将不经签署自动生效，英伟达未新增披露", "美方将收紧先进芯片出口限制并强化流向追踪。"),
    ).relation,
    "possible",
  );
});

test("a ticker, market backdrop or a common headline template cannot prove the event is the same", () => {
  assert.equal(
    compareNews(lead("Alpha shares jump after new plant opens"), lead("Alpha stock climbs as CEO departs")).relation,
    "different",
  );
  assert.notEqual(
    compareNews(
      lead("Alpha acquires Beta in European cash takeover", "The deal will close in April."),
      lead("Beta acquires Alpha in European cash takeover", "The deal will close in April."),
    ).relation,
    "same",
  );
  assert.notEqual(
    compareNews(
      lead("甲公司与乙公司签订A区风场五年期风电机组供货协议", "双方约定分批交付设备。"),
      lead("丙公司与丁公司签订B区风场五年期风电机组供货协议", "双方约定分批交付设备。", "BETA"),
    ).relation,
    "same",
  );
  assert.equal(
    compareNews(lead("Alpha Q1 2026 earnings beat expectations"), lead("Alpha Q2 2026 earnings beat expectations"))
      .relation,
    "different",
  );
  assert.equal(compareNews(lead("Alpha 2026 Q1 results"), lead("Alpha 2025 Q1 results")).relation, "different");
  assert.equal(compareNews(lead("甲公司发布第一季度财报"), lead("甲公司发布第二季度财报")).relation, "different");
});

test("signed contracts, altered prices, reversals, corrections and denials remain eligible for research", () => {
  const terms = lead("Alpha signs a five-year $1 billion supply contract with Beta");
  for (const [current, previous] of [
    [terms, lead("Alpha in talks for a five-year $1 billion supply contract with Beta")],
    [lead("Alpha signs a five-year $2 billion supply contract with Beta"), terms],
    [lead("Alpha denies signing a five-year $1 billion supply contract with Beta"), terms],
    [lead("Correction: Alpha signs a five-year $1 billion supply contract with Beta"), terms],
    [lead("Alpha cuts fiscal revenue guidance to $4B"), lead("Alpha raises fiscal revenue guidance to $4B")],
    [lead("北区风电项目二期扩建获批"), lead("北区风电项目二期扩建提交申请")],
    [lead("甲公司上调全年收入指引至20亿元"), lead("甲公司下调全年收入指引至19亿元")],
    [lead("五年供货合同", "总价从20亿元调整到28亿元。"), lead("五年供货合同", "预计总价为20亿元。")],
    [lead("五年供货合同", "首次披露总价为28亿元。"), lead("五年供货合同", "交易对方尚未公开总价。")],
    [lead("北区风电项目", "今日正式获批。"), lead("北区风电项目", "上周启动环境影响评估。")],
    [
      lead("President signs national semiconductor export control bill"),
      lead("Congress passes national semiconductor export control bill"),
    ],
  ]) {
    const comparison = compareNews(current, previous);
    assert.equal(comparison.relation, "update", JSON.stringify([current.title, comparison]));
    assert.ok(comparison.score > 0 && comparison.score <= 1);
  }
  assert.notEqual(compareNews(lead("Alpha signs a five-year $1bn supply contract with Beta"), terms).relation, "update");
  assert.notEqual(
    compareNews(
      { ...terms, publishedAt: "2025-12-28T00:00:00Z" },
      lead("Alpha terminates a five-year $1 billion supply contract with Beta"),
    ).relation,
    "update",
  );
});

test("high-confidence retrospectives are quiet but current developments with older background proceed", () => {
  const now = Date.parse(at);
  for (const title of [
    "If You Invested $10,000 in Alpha 10 Years Ago, Here's What It Would Be Worth Today",
    "The history of industrial computing",
    "2023 year in review: the optical industry",
    "甲公司2021年重大事件回顾",
    "如果你五年前买入该公司，今天会怎样？",
  ])
    assert.ok(isObviousRecap(lead(title), now), title);
  for (const [title, summary] of [
    ["Alpha wins approval for its 2024 acquisition today", ""],
    ["Alpha to pay for equipment delivered in 2027", ""],
    ["Alpha revises 2023 results after accounting review", ""],
    ["甲公司2023年项目复盘", "监管机构今日正式宣布撤销原许可。"],
    ["The history of an acquisition", "A correction was published this morning."],
    ["甲公司刚刚上调全年营收指引", ""],
  ])
    assert.ok(!isObviousRecap(lead(title, summary), now), title);
  assert.ok(isObviousRecap(lead("项目进度说明", "原文发表于2024年6月30日。"), now));
  assert.ok(isObviousRecap(lead("Plant expansion", "Originally published on 2026-10-19."), now));
  assert.ok(!isObviousRecap(lead("Plant expansion", "Originally published on 2026-12-27."), now));
  assert.ok(!isObviousRecap(lead("Plant expansion", "Originally published on 2026-10-19. Updated with new permits."), now));
  assert.ok(!isObviousRecap(lead("项目进度说明", "原文发表于2024年2月31日。"), now));
});
