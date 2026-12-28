import type { PortfolioNewsItem } from "../portfolio-risk/contract.ts";

type Story = Pick<PortfolioNewsItem, "title" | "summary" | "story" | "developmentAt" | "change">;

function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, "").replace(/[^\p{L}\p{N}+.%-]+/gu, " ").trim();
}

// Compare pairs of adjacent characters so word boundaries are not required for Chinese.
function pairs(text: string) {
  return new Set([...normalize(text).matchAll(/(?=([\p{L}\p{N}]{2}))/gu)].map(m => m[1]));
}

function common(a: Set<string>, b: Set<string>) {
  let n = 0;
  for (const word of a) if (b.has(word)) n++;
  return n;
}

function features(item: Story) {
  const title = pairs(item.title);
  // Do not let the same filing or verification boilerplate at the end dominate two unrelated reports.
  const intro = item.summary.split(/本轮|此前|未取得|尚未/, 1)[0].slice(0, 120);
  const lead = pairs(intro);
  const amounts = new Set(normalize(item.title + "。" + intro).match(/[+-]?\d+(?:\.\d+)?(?:%|[万亿]?(?:美元|元|股)|亿|万)/g) ?? []);
  const action = item.title + " " + (item.story?.milestone ?? "");
  const changes = new Set(action.match(/签约|签署|交付|量产|生效|提案|申请|通过|谈判|起诉|判决/g) ?? []);
  const decision = action.match(/未获批|未批准|未签约|已签约|撤回|驳回|终止|取消|延期|上调|下调|获批|批准/)?.[0]?.replace("获批", "批准");
  return { title, lead, all: new Set([...title, ...lead]), amounts, changes, decision };
}

function sameCoverage(a: ReturnType<typeof features>, b: ReturnType<typeof features>) {
  // When a financial figure or action has changed, prefer a possible repeat over missing the update.
  if (a.amounts.size && b.amounts.size && common(a.amounts, b.amounts) < Math.max(a.amounts.size, b.amounts.size)) return false;
  if (a.changes.size && b.changes.size && !common(a.changes, b.changes)) return false;
  if (a.decision !== b.decision) return false;
  // Require both titles and lead paragraphs to agree. A shared ticker or topic is insufficient.
  const smaller = Math.min(a.all.size, b.all.size);
  const shared = common(a.all, b.all);
  const headline = Math.max(common(a.title, b.all) / (a.title.size || 1), common(b.title, a.all) / (b.title.size || 1));
  return shared >= 20 && shared >= smaller * 0.28 && headline >= 0.5 &&
    common(a.title, b.title) >= 5 && common(a.lead, b.lead) >= 10;
}

export function repeatsNews(item: Story, prior: Story[]): boolean {
  const current = features(item);
  return prior.some(previous => {
    if (normalize(item.title) === normalize(previous.title) && normalize(item.summary) === normalize(previous.summary)) return true;
    if (item.story && previous.story && normalize(item.story.subject) === normalize(previous.story.subject) &&
        normalize(item.story.milestone) === normalize(previous.story.milestone)) return true;
    // Parallel research jobs can phrase the same milestone differently.
    return sameCoverage(current, features(previous));
  });
}

type CompanyStory = Story & { ticker: string; correction: boolean; publishedAt?: string };

function comparableNames(left: string, right: string) {
  if (normalize(left) === normalize(right)) return true;
  const a = pairs(left), b = pairs(right);
  const overlap = common(a, b);
  return overlap >= 5 && overlap >= Math.min(a.size, b.size) * 0.8 && overlap >= Math.max(a.size, b.size) * 0.65;
}

// A shared event can affect two issuers differently. Matching ordinary company
// results (e.g. two earnings reports) by a short generic headline is unsafe.
export function sameNewsEvent(item: CompanyStory, previous: CompanyStory) {
  if (item.correction && !previous.correction) return false;
  // A checked follow-up can share most of the original wording with its predecessor.
  if (item.change && item.story && item.developmentAt && previous.story &&
      normalize(item.story.milestone) !== normalize(previous.story.milestone) &&
      Date.parse(item.developmentAt) > Date.parse(previous.developmentAt ?? previous.publishedAt ?? "")) return false;
  if (item.ticker === previous.ticker) return repeatsNews(item, [previous]);
  const scopes = [item.story?.scope, previous.story?.scope];
  if (scopes.includes("issuer")) return false;
  if (item.story && previous.story) {
    if (!comparableNames(item.story.subject, previous.story.subject)) return false;
    if (scopes.includes("shared") && normalize(item.story.milestone) === normalize(previous.story.milestone)) return true;
  }
  // Older research had no scope. Require detailed overlap in both the title
  // and the opening facts, not just identical generic subject/milestone labels.
  return sameCoverage(features(item), features(previous));
}
