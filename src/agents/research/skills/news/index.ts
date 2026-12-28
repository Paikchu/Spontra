import { z } from "zod";
import { publicUrl } from "../../../../ai/web-search/validation.ts";
import { stripInstructions } from "../../../../ai/web-search/read-page.ts";
import { D1SecRepository } from "../../../../foundation/sec-filings/index.ts";
import type { AnalysisEnv } from "../../../../operations.ts";
import type { ResearchReferenceInput } from "../../contract.ts";
import type { NewsFinding, NewsLead } from "../../news-contract.ts";
import type { ResearchSkillDefinition } from "../../tools/host.ts";
import { WEB_TOOLS } from "../../tools/policy.ts";
import { companySecModule } from "../company-sec.ts";
import { newsFilings } from "./filings.ts";

export const NEWS_TURNS = 4;
export const NEWS_OUTPUT_TOKENS = 2400;
export const NEWS_FORMAT = `直接在最终回复中返回一个 JSON 对象，不写文件，不生成长报告，不调用计划工具。
{"verdict":"confirmed|clarified|reported|unverified|unchanged","title":"简明主题","summary":"新增事实或核查局限","impact":"对公司的具体影响","watchFor":"下一项可核对的指标","severity":"watch|high","sources":[{"id":"实际读过的来源 ID 或 URL","quote":"可选短引文"}]}
先对照 recent，换来源复述同一进展直接返回 unchanged。仅 confirmed、clarified、reported 在同一对象中增加 "story":{"subject":"具体事项的稳定名称","milestone":"本次实质进展","scope":"issuer 或 shared"} 和 "preview":{"title":"10至18字的具体新闻标题","body":"30至60字的单句简介"}。涉及多家公司的同一事件用 shared。标题、摘要和预览写共同事实，impact 和 watchFor 只写本次标的的具体影响和观察点。保留必要的消息归属和条件。preview 中不写核实状态、查证过程、股票代码、账户信息或交易提示。
无实质变化可以只返回 {"verdict":"unchanged","summary":"简述理由"}。原文有缺口时明确说明，不向读者下达交易指令。所有事实和分析使用中文。`;

const leadSchema = z.object({
  ticker: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9.-]{0,15}$/),
  title: z.string().trim().min(1).max(500),
  summary: z.string().trim().max(3000).default(""),
  url: z.string().trim().max(4096),
  publishedAt: z.iso.datetime({ offset: true }),
});

export function parseNewsLead(ticker: string, value: unknown, refs: ResearchReferenceInput[] = []): NewsLead {
  if (value == null && refs.length === 1 && refs[0].kind === "text" && refs[0].label === "news") {
    try {
      value = JSON.parse(refs[0].content);
    } catch {
      throw new Error("新闻线索格式无效。");
    }
  }
  const parsed = leadSchema.safeParse(value);
  if (!parsed.success || parsed.data.ticker !== ticker || Date.parse(parsed.data.publishedAt) > Date.now()) {
    throw new Error("请提供与标的相符的新闻标题、公开链接及有效的发布时间。");
  }
  const lead = parsed.data;
  return { ...lead, url: publicUrl(lead.url), publishedAt: new Date(lead.publishedAt).toISOString() };
}

type Domain = { company_name: string; host: string; path_prefix: string };
export type NewsContext = {
  lead: NewsLead;
  asOf: string;
  issuers: Domain[];
  index: Array<{ accession: string; form: string; date: string }>;
  passages: Array<{ id: string; title: string; url: string; publishedAt: string; text: string }>;
  prior: Array<Pick<NewsFinding, "title" | "summary" | "publishedAt" | "story">>;
};

async function capture(env: AnalysisEnv, lead: NewsLead, asOf: string, automatic: boolean): Promise<NewsContext> {
  const db = env.DB;
  const { ticker } = lead;
  const terms = [...new Set((lead.title + " " + lead.summary).match(/[a-zA-Z][a-zA-Z0-9-]{3,}/g) ?? [])]
    .filter(
      (word) =>
        !/^(?:with|this|that|will|from|about|have|stock|market|shares|after|more|says|their|which|than|company)$/i.test(
          word,
        ),
    )
    .slice(0, 10);
  if (!db) return { lead, asOf, issuers: [], index: [], passages: [], prior: [] };
  const [domains, filings, excerpts, prior] = await Promise.all([
    db
      .prepare(
        "SELECT host, path_prefix, company_name FROM portfolio_news_domains WHERE ticker = ? ORDER BY host LIMIT 8",
      )
      .bind(ticker)
      .all<Domain>(),
    new D1SecRepository(db).listPublicFilings(ticker, null, 16),
    newsFilings(env, ticker, terms, Date.parse(asOf), 2),
    automatic
      ? db
          .prepare(
            `SELECT n.result_json FROM research_runs r JOIN research_news_results n ON n.run_id=r.run_id
      WHERE r.ticker=? AND r.skill_id='news' AND r.trigger_mode='auto' AND r.status='completed' AND n.completed_at <= ?
      AND json_extract(n.result_json,'$.research.verdict') IN ('confirmed','clarified','reported')
      ORDER BY n.completed_at DESC LIMIT 12`,
          )
          .bind(ticker, asOf)
          .all<{ result_json: string }>()
      : { results: [] },
  ]);
  return {
    lead,
    asOf,
    issuers: domains.results,
    index: filings.filings
      .filter(
        (f) =>
          f.ticker === ticker &&
          (f.acceptedAt ? Date.parse(f.acceptedAt) <= Date.parse(asOf) : f.filingDate <= asOf.slice(0, 10)),
      )
      .map((f) => ({ accession: f.accessionNumber, form: f.form, date: f.acceptedAt ?? f.filingDate })),
    passages: excerpts.slice(0, 2).map((p, i) => ({ ...p, id: "filing-" + (i + 1), text: p.text.slice(0, 1600) })),
    prior: prior.results.map((row) => {
      const { title, summary, publishedAt, story } = JSON.parse(row.result_json) as NewsFinding;
      return { title, summary: summary.slice(0, 160), publishedAt, story };
    }),
  };
}

export const newsSkill: ResearchSkillDefinition = {
  id: "news",
  displayName: "新闻调研",
  tools: { research: [], web: WEB_TOOLS, sec: ["readFiling"], business: [] },
  subjectKey({ ticker, sourceFingerprint }) {
    if (!sourceFingerprint) throw new Error("新闻任务需要事件标识。");
    return `news:${ticker.trim().toUpperCase()}:${sourceFingerprint}`;
  },
  async prepareWorkspace(env, input) {
    const pinned = input.journal?.get("news-context");
    if (input.restoring && !pinned) throw new Error("新闻任务缺少原始输入快照。");
    const lead = parseNewsLead(input.ticker, null, input.referenceInputs);
    let context: NewsContext;
    if (pinned) context = JSON.parse(pinned);
    else {
      context = await capture(env, lead, input.researchDate ?? new Date().toISOString(), input.triggerMode === "auto");
      if (input.journal) context = JSON.parse(input.journal.putOnce("news-context", JSON.stringify(context)));
    }
    if (context.lead.ticker !== input.ticker || context.lead.url !== lead.url) throw new Error("新闻快照与事件不符。");
    const content = JSON.stringify({
      asOf: context.asOf,
      article: { ...lead, title: stripInstructions(lead.title), summary: stripInstructions(lead.summary) },
      officialSites: context.issuers,
      secIndex: context.index,
      secPassages: context.passages,
      recent: context.prior,
    });
    return {
      dataAsOf: context.asOf,
      researchCutoff: context.asOf,
      workspaceFiles: [{ path: "/workspace/in/news.json", content }],
      contextSummary: content,
      initialSources: context.passages.map((p) => ({
        title: p.title,
        url: p.url,
        sourceType: "sec_filing",
        readAt: context.asOf,
      })),
      secHostModule: companySecModule(env, input.ticker, context.asOf),
    };
  },
};
