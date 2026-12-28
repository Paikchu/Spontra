// The initial pass uses public news copy only. No network, model or portfolio reads.
export type MatchArticle = { title: string; summary: string; publishedAt: string; ticker: string };
type Comparison = { relation: "same" | "possible" | "different" | "update"; score: number };

const stop = new Set(
  (
    "a an the this that of for with in by at to as from after on over into its their and or is are has have was were will be " +
    "how what why when here it new company inc corp announces says said stock stocks share shares price market markets investor investors " +
    "report reports reported reporting today yesterday update breaking news premarket trading rises rise falls fall jumps jump climbs climb"
  ).split(" "),
);

// These roots help retrieve candidates for semantic review. They cannot establish equivalence.
const roots: [RegExp, string][] = [
  [/^(?:chip(?:makers?|s|making)?|semiconductors?)$/, "chip"],
  [/^(?:legislation|law|act|bill)$/, "law"],
  [/^(?:restrictions?|restricts?|curbs?|controls?)$/, "control"],
  [/^(?:permits?|allows?|lets?)$/, "allow"],
  [/^(?:agreements?|contracts?|deals?)$/, "contract"],
  [/^(?:mergers?|takeovers?|acquisitions?|acquir(?:es?|ed|ing)|buys?|bought)$/, "acquire"],
  [/^(?:forecasts?|outlook|guidance|projections?)$/, "guidance"],
  [/^(?:indict(?:s|ed|ment)?|charges?|charged)$/, "charge"],
];

function words(text: string) {
  const terms = new Set<string>();
  for (const [raw] of text.matchAll(/[a-z][a-z0-9]*|[\p{Script=Han}]+/gu)) {
    if (raw.length < 2 || stop.has(raw)) continue;
    if (/^[a-z]/.test(raw)) {
      terms.add(roots.find(([pattern]) => pattern.test(raw))?.[1] ?? raw.replace(/([^s])s$/, "$1"));
    } else {
      for (let i = 1; i < raw.length; i++) terms.add(raw.slice(i - 1, i + 1));
    }
  }
  return terms;
}

function clean(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/^(?:(?:breaking|update(?:\s+\d+)?|exclusive|快讯|最新消息)\s*[-:|]+\s*)+/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[。.]+$/, "");
}

function overlap(a: Set<string>, b: Set<string>) {
  if (a.size > b.size) return overlap(b, a);
  let count = 0;
  for (const word of a) if (b.has(word)) count++;
  return { count, dice: (2 * count) / (a.size + b.size || 1), coverage: count / (Math.min(a.size, b.size) || 1) };
}

const stages: [RegExp, string][] = [
  [
    /\b(?:denies|refutes|denial|debunks?|corrects?|correction|clarifies|retracts?)\b|否认|辟谣|更正|澄清|撤稿/,
    "correction",
  ],
  [
    /\b(?:rejects?|rejected|withdraws?|withdrawn|veto(?:es|ed)?|cancels?|cancelled|terminates?|terminated)\b|驳回|撤回|否决|解约|取消|终止/,
    "stopped",
  ],
  [/\b(?:delays?|delayed|postpones?|postponed)\b|延期|延后|推迟/, "delayed"],
  [/\b(?:has signed|signed|inked)\b|已签|正式签(?:署|约|订)/, "signed"],
  [/\bapproved\b|获批|获准|已批准/, "approved"],
  [
    /\b(?:in talks|negotiates?|negotiations?|plans?|proposes?|proposed|considers?|mulls?|seeks?|applies)\b|洽谈|谈判|拟|计划|方案提交|申请|提议/,
    "proposal",
  ],
  [/\b(?:approves?|approval|approved|passes|passed|clears?)\b|获批|批准|通过/, "approved"],
  [/\b(?:signs?|signed|inks?|inked)\b|签署|签订|签约/, "signed"],
  [
    /\b(?:takes effect|effective today|enacted|completed|completes|launches|begins shipments)\b|正式生效|完成交割|量产|开始交付/,
    "effective",
  ],
  [/\b(?:raises?|raised|lifts?|boosts?|increases?)\b|上调|调高|提高/, "up"],
  [/\b(?:cuts?|cutting|lowers?|lowered|reduces?|reduced|trims?)\b|下调|调低|削减/, "down"],
];

function stage(text: string) {
  if (/\b(?:without (?:his |a )?signature|without signing|not sign)\b|不(?:会|经)?签署|拒签/.test(text)) return "unsigned";
  if (/\b(?:no|not|never|hasn't|won't|fails to|yet to)\b|未获|未签|未通过|不会|没有|未能/.test(text)) return "negative";
  return stages.find(([pattern]) => pattern.test(text))?.[1];
}

function quarter(text: string) {
  const match = text.match(/(?:\bq([1-4])\b|\b([1-4])q\b|第?([一二三四1-4])季|\b(first|second|third|fourth)[ -]quarter\b)/);
  if (!match) return 0;
  const value = match[1] || match[2] || match[3];
  return value
    ? Number(value) || "一二三四".indexOf(value) + 1
    : ["first", "second", "third", "fourth"].indexOf(match[4]) + 1;
}

function features(lead: MatchArticle) {
  const title = clean(lead.title),
    summary = clean(lead.summary);
  const text = title + " " + summary.slice(0, 500);
  const figures = new Set(
    text
      .replace(/(\d),(?=\d{3})/g, "$1")
      .match(/[$€£¥]?[+-]?\d+(?:\.\d+)?\s*(?:billion|million|trillion|bn\b|[mbk]\b|[万亿](?:美元|元|股)?|%|台|股|元)?/g)
      ?.map((n) =>
        n
          .replace(/\s+/g, "")
          .replace(/billion|bn$/, "b")
          .replace("million", "m"),
      ) ?? [],
  );
  const amounts = new Set(
    [...figures].filter(
      (n) => /[$€£¥亿万元]|[bm]$/.test(n) || (n.endsWith("%") && /guidance|forecast|target|指引|预期|目标/.test(title)),
    ),
  );
  return {
    title,
    summary,
    head: words(title),
    all: words(text),
    figures,
    amounts,
    quarter: quarter(title),
    fiscalYear:
      /\b(?:fy|q[1-4]|fiscal|quarter|earnings|revenue|results?|forecast|guidance)\b|财报|营收|指引|季度|财年/.test(title)
        ? title.match(/(?:^|[^\d])(20\d{2})(?!\d)/)?.[1]
        : undefined,
    action: stage(title),
    detail: stage(summary),
    published: Date.parse(lead.publishedAt),
  };
}

// A scan scores each article against many recent events. Avoid reparsing either
// side on every comparison; object identity is only an optimization.
const parsed = new WeakMap<
  MatchArticle,
  { title: string; summary: string; published: string; value: ReturnType<typeof features> }
>();
function read(article: MatchArticle) {
  const cached = parsed.get(article);
  if (
    cached &&
    cached.title === article.title &&
    cached.summary === article.summary &&
    cached.published === article.publishedAt
  )
    return cached.value;
  const value = features(article);
  parsed.set(article, { title: article.title, summary: article.summary, published: article.publishedAt, value });
  return value;
}

export function compareNews(a: MatchArticle, b: MatchArticle): Comparison {
  const current = read(a),
    prior = read(b);
  const sameTitle = !!current.title && current.title === prior.title;
  if (sameTitle && current.summary === prior.summary) return { relation: "same", score: 1 };

  const sameTicker = a.ticker === b.ticker;
  const head = overlap(current.head, prior.head);
  if (!head.count && !sameTitle && !sameTicker) return { relation: "different", score: 0 };
  const all = overlap(current.all, prior.all);
  const score = Math.min(0.98, Math.max(head.dice * 0.65 + head.coverage * 0.35, all.dice * 0.8 + all.coverage * 0.2));
  const different: Comparison = { relation: "different", score: Math.min(0.29, score) };
  const possible: Comparison = { relation: "possible", score: Math.max(0.3, Math.min(0.89, score)) };
  if (
    (current.quarter && prior.quarter && current.quarter !== prior.quarter) ||
    (current.fiscalYear && prior.fiscalYear && current.fiscalYear !== prior.fiscalYear)
  )
    return different;
  // Different feeds can share a specific agreement or policy, but a ticker
  // alone or boilerplate in the summary is never enough to retrieve a match.
  if (
    !sameTitle &&
    !(
      (head.count >= 3 && head.coverage >= 0.3) ||
      (all.count >= 5 && all.coverage >= 0.3 && (head.count >= 1 || sameTicker)) ||
      (sameTicker && head.count >= 2 && (head.coverage >= 0.55 || (current.action && prior.action)))
    )
  )
    return different;

  const figures = overlap(current.figures, prior.figures);
  const changedNumbers = figures.count !== Math.max(current.figures.size, prior.figures.size);
  const changedAction = current.action !== prior.action || current.detail !== prior.detail;
  const newStage =
    current.action !== prior.action &&
    current.action &&
    (prior.action || current.action === "correction" || current.action === "stopped");
  const revisedTerms =
    changedNumbers &&
    current.amounts.size &&
    (prior.amounts.size || sameTitle) &&
    overlap(current.amounts, prior.amounts).count < Math.max(current.amounts.size, prior.amounts.size);
  const changedSummary = sameTitle && current.detail && current.detail !== prior.detail;
  if (newStage || revisedTerms || changedSummary) {
    if (
      current.published >= prior.published &&
      sameTicker &&
      (sameTitle || (head.count >= 3 && head.coverage >= 0.65 && all.dice >= 0.4))
    ) {
      return { relation: "update", score: Math.max(0.6, score) };
    }
    return possible;
  }
  if (changedAction || changedNumbers) return possible;
  // Order matters: "A buys B" and "B buys A" share every keyword. Require
  // identical wire copy and preserve all names in the headline.
  const copy = (title: string) =>
    title
      .replace(/\b(?:the|an)\b/g, " ")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  if (
    sameTicker &&
    head.count >= 4 &&
    current.summary &&
    current.summary === prior.summary &&
    copy(current.title) === copy(prior.title)
  ) {
    return { relation: "same", score: Math.max(0.95, score) };
  }
  return possible;
}

export function isObviousRecap(lead: MatchArticle, now: number): boolean {
  if (!Number.isFinite(now)) return false;
  const title = clean(lead.title);
  const text = title + " " + clean(lead.summary);
  if (
    /\bif you (?:had )?invested.*(?:years? ago|in (?:19|20)\d{2})\b|如果[你您]?.*年前.*(?:买入|投资)/.test(title) &&
    !/\b(?:announces?|announced|approved|correction)\b|更正|宣布|获批/.test(text)
  )
    return true;
  // A current correction or action with historical background still needs a look.
  if (
    /\b(?:today|this morning|this week|now|newly|breaking|has just|announces?|revises?|restates?|correction|denies|withdraws?|rejects?|updated|new developments?)\b|今日|今天|刚刚|本周新|最新|现已|新进展|本次|刚获|刚签|更正|修正|否认|辟谣|宣布|重启|撤销|终止|获批|更新/.test(
      text,
    )
  )
    return false;
  // Only use an explicitly identified original publication date. A past
  // financial period or project start date is not the date of the disclosure.
  const original = text.match(
    /(?:\boriginally published(?: on)?|首发于|原文发表于)\s*(20\d{2})[-/年](\d{1,2})[-/月](\d{1,2})/,
  );
  if (original) {
    const [, y, m, d] = original.map(Number);
    const day = new Date(Date.UTC(y, m - 1, d));
    if (day.getUTCMonth() === m - 1 && day.getUTCDate() === d && now - day.getTime() > 3 * 86_400_000) return true;
  }
  if (
    /\b(?:on this day in \d{4}|looking back at|a look back at|year in review|the history of)\b|历史回顾|回顾过去|回顾[：:]|往年盘点|周年回顾/.test(
      title,
    )
  )
    return true;
  const year = Number(title.match(/\b(20\d{2})\b/)?.[1]);
  return (
    year < new Date(now).getUTCFullYear() && /\b(?:recap|retrospective|flashback|in review)\b|回顾|盘点|复盘/.test(title)
  );
}
