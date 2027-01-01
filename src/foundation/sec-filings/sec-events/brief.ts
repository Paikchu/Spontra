import type { CompanyEvent, EventImportance, EventSummary, InsiderTransaction } from "./events-contract.ts";

export type Decision = {
  importance: EventImportance;
  subtype?: "withholding" | "dividend" | "vote" | "gift" | "trade";
  reason: string;
  route: "brief" | "review" | "event" | "earnings";
  source: "xml" | "model" | "publication";
  version: 1;
  group?: { key: string; owner: string; shares: number; director: boolean };
};

export function usefulTitle(value: string | null | undefined, form: string) {
  const title = value?.trim();
  if (
    !title ||
    !/[\u3400-\u9fff]/.test(title) ||
    /^(?:该?公司)?(?:已)?(?:提交|发布|披露|收录)?(?:了)?(?:一份)?(?:最新|新的?)?(?:公告|申报|文件|报告|动态|监管文件|申报文件)[。.]?$/.test(
      title,
    )
  )
    return null;
  const compact = (s: string) => s.toLowerCase().replace(/form|filing|申报|公告|报告|文件|[\s.·_-]/gi, "");
  return compact(title) === compact(form) ? null : title;
}

const amount = (n: number) => n.toLocaleString("zh-CN", { maximumFractionDigits: 10 });

// Only a single verified transaction may be folded into a routine group.
export function ownershipBrief(i: InsiderTransaction, at: string): EventSummary | null {
  const [l] = i.lines;
  if (
    !i.issuerCik ||
    !i.ownerCik ||
    i.lines.length !== 1 ||
    !l ||
    l.shares <= 0 ||
    !/^\d{4}-\d{2}-\d{2}$/.test(l.date) ||
    !/^[^<>]{1,140}$/.test(i.ownerName)
  )
    return null;
  const common = !l.derivative && /common (?:stock|shares)/i.test(i.securityTitle);
  const out = l.acquiredDisposed === "D";
  const dividend = i.footnotes.find((s) => /dividend equivalent/i.test(s) && /restricted stock units?/i.test(s));
  const shares = amount(l.shares);
  const owner = i.ownerName
    .trim()
    .replace(
      /^([A-Za-z'-]+),? ([A-Za-z'-]+)( [A-Z]\.?)?$/,
      (_, last, first, middle) => first + (middle ?? "") + " " + last,
    );
  const role = /chief financial officer|\bcfo\b/i.test(i.title ?? "") ? "CFO " : i.isDirector ? "董事 " : "";
  const decision: Decision = { version: 1, importance: "normal", source: "xml", route: "brief", reason: "" };
  let action: string;
  if (common && l.code === "F" && out) {
    action = "以 " + shares + " 股支付税款或行权款";
    decision.subtype = "withholding";
    decision.reason = "以股份结算税款或行权款，不能认定为主动卖出。";
  } else if (l.code === "A" && !out && l.derivative && dividend && l.price === 0) {
    action = "因分红获得 " + shares + " 个限制性股票单位";
    decision.subtype = "dividend";
    decision.reason = "股息等价权益增加，未发生现金买入。";
  } else if (common && l.code === "G") {
    action = (out ? "赠出 " : "获赠 ") + shares + " 股普通股";
    decision.subtype = "gift";
    decision.reason = "赠与改变股票归属，不能据此认定发生了市场买卖。";
  } else if (common && ((l.code === "P" && !out) || (l.code === "S" && out))) {
    action = (out ? "卖出 " : "买入 ") + shares + " 股普通股";
    decision.subtype = "trade";
    decision.reason = i.rule10b51 ? "申报披露了预设交易计划。" : "申报未说明交易动机。";
    if ((l.price ?? 0) * l.shares >= 1_000_000 || /chief|\bC[EFOT]O\b/i.test(i.title ?? "")) {
      decision.importance = "key";
      decision.route = "event";
    }
  } else return null;
  if (decision.subtype === "dividend" || decision.subtype === "withholding") {
    decision.importance = "routine";
    decision.group = {
      key: [decision.subtype, l.date, l.ownership].join(":"),
      owner: i.ownerCik,
      shares: l.shares,
      director: i.isDirector,
    };
  }
  const headline = role + owner + " " + action;
  const after =
    l.ownedAfter == null
      ? ""
      : "变动后，该行披露的" +
        (l.ownership === "I" ? "间接" : "直接") +
        (l.derivative ? "持有单位为" : "持股为") +
        amount(l.ownedAfter) +
        (l.derivative ? " 个。" : " 股。");
  const price = decision.subtype === "trade" && l.price != null ? "申报单价为 " + amount(l.price) + "。" : "";
  const facts = l.date + "，" + headline + "。" + price + after;
  return {
    headline,
    analystView: facts + "\n\n" + decision.reason,
    generatedAt: at,
    eventCategory: null,
    bullets: [{ label: "披露事实", detail: facts, importance: "medium" }],
    decision,
    evidence: [l.date, l.code, String(l.shares), ...(decision.subtype === "dividend" && dividend ? [dividend] : [])],
  };
}

export function cachedBrief(e: CompanyEvent) {
  const i = e.insider;
  if (
    e.form !== "4" ||
    !i ||
    !i.completeTransaction ||
    !i.issuerCik ||
    !e.documentUrl.includes("/data/" + Number(i.issuerCik) + "/")
  )
    return null;
  return ownershipBrief(i, e.acceptedAt ?? e.filedAt);
}
