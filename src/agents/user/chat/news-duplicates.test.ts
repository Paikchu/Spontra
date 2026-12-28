import assert from "node:assert/strict";
import test from "node:test";
import { repeatsNews, sameNewsEvent } from "./news-duplicates.ts";

test("parallel rewrites of the same decision match in either order even without story metadata", () => {
  const one = {
    title: "特朗普表示将放任对华AI芯片出口限制法案不经签署生效",
    summary: "多家媒体报道，特朗普不会签署、但会让限制中国获取先进AI芯片的法案自动成为法律。法案含AI芯片对华出口限制与转运防控要求。",
  };
  const two = {
    title: "《2026年出口管制现代化法案》将不经签署自动生效，英伟达未新增披露",
    summary: "多家媒体报道，特朗普表示不签署、也不否决，任其不经签名生效。法案整合AI芯片对华出口限制、芯片流向追踪等要求。",
  };
  assert.ok(repeatsNews(one, [two]));
  assert.ok(repeatsNews(two, [one]));
  const subject = "出口管制现代化法案";
  assert.ok(repeatsNews({ ...one, story: { subject, milestone: "总统表示不签署也不否决" } },
    [{ ...two, story: { subject, milestone: "总统拟让法案自动生效" } }]));
  assert.equal(repeatsNews({ title: "新加坡对芯片转运案提起诉讼", summary: "案件涉及另一家企业购买的服务器。" }, [one, two]), false);
});

test("closely worded updates with a new stage or a different amount remain eligible", () => {
  const deal = {
    title: "中西部工厂二期项目扩建计划提交申请",
    summary: "公司今日披露中西部工厂二期项目扩建计划，项目总投资约为20亿元，将分三期建设。",
    story: { subject: "中西部工厂二期扩建", milestone: "提交申请" },
  };
  assert.ok(!repeatsNews({
    ...deal, title: "中西部工厂二期项目扩建计划已获批",
    story: { ...deal.story, milestone: "获得许可" },
  }, [deal]));
  assert.ok(!repeatsNews({ title: deal.title, summary: deal.summary.replace("20亿元", "36亿元") }, [deal]));
  assert.ok(!repeatsNews({
    title: "中西部工厂二期项目扩建计划申请被驳回",
    summary: deal.summary + "申请已被驳回。",
  }, [deal]));
});

test("different issuers must share a specific event, not merely use similar templates", () => {
  const contract = (ticker: string, parties: string) => ({
    ticker, title: parties + "签署风场五年期风电机组供货协议",
    summary: "双方约定分批发货，首批将在下一季度交付，合同金额根据实际供货数量结算。",
    story: { scope: "shared" as const, subject: parties + "风场供货协议", milestone: "完成签约" },
    correction: false,
  });
  const a = contract("AAA", "甲乙双方A区");
  const b = contract("BBB", "丙丁双方B区");
  assert.equal(sameNewsEvent(a,b), false);
  assert.equal(sameNewsEvent(a,{...a, ticker:"CCC", title:"风场供应商确定"}),true);
  assert.equal(sameNewsEvent(a,{...a, ticker:"CCC", story:{ ...a.story, scope:"issuer" }}),false);
  assert.equal(sameNewsEvent({...a, correction:true},{...a,ticker:"CCC"}), false);
});

test("a verified newer milestone survives an otherwise identical summary", () => {
  const before = {
    ticker:"DEMO", title:"二期建设项目", summary:"二期建设项目", correction:false,
    story:{ subject:"二期项目", milestone:"申请建设许可" }, developmentAt:"2026-12-25T13:00:00Z"
  };
  const after = { ...before, change:"监管机构已正式批准建设", developmentAt:"2026-12-26T13:00:00Z",
    story:{ ...before.story, milestone:"许可获批" } };
  assert.equal(sameNewsEvent(after,before),false);
  assert.equal(sameNewsEvent(after,after),true);
});
