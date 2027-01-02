import { z } from "zod";
import { publicUrl } from "../../../../ai/web-search/validation.ts";
import { stripInstructions } from "../../../../ai/web-search/read-page.ts";
import { D1SecRepository } from "../../../../foundation/sec-filings/index.ts";
import type { AnalysisEnv } from "../../../../operations.ts";
import type { ResearchReferenceInput } from "../../contract.ts";
import { articleNewsSubject, newsArticleFingerprint, type NewsFinding, type NewsLead } from "../../news-contract.ts";
import {
  buildPriorFilingManifest,
  createPriorFilingLoader,
  priorFilingPrimarySourceId,
  priorFilingWorkspacePath,
} from "../prior-filings.ts";
import type { ResearchSkillDefinition } from "../types.ts";
import { newsFilings } from "./filings.ts";

export const NEWS_TURNS = 4;
export const NEWS_OUTPUT_TOKENS = 2400;
export const NEWS_FORMAT = `直接在最终回复中返回一个 JSON 对象，不写文件，不生成长报告，不调用计划工具。
{"verdict":"confirmed|clarified|reported|unverified|unchanged","title":"简明主题","summary":"新增事实或核查局限","impact":"对公司的具体影响","watchFor":"下一项可核对的指标","severity":"watch|high","sources":[{"id":"实际读过的来源 ID 或 URL","quote":"可选短引文"}]}
先对照 recent，换来源复述同一进展直接返回 unchanged。仅 confirmed、clarified、reported 在同一对象中增加 "story":{"subject":"具体事项的稳定名称","milestone":"本次实质进展","scope":"issuer 或 shared"}、"participants":[{"ticker":"股票代码","role":"有公开依据的具体角色"}] 和 "preview":{"title":"10至18字的具体新闻标题","body":"30至60字的单句简介"}。涉及多家公司的同一事件用 shared。
只核查一次整篇新闻。article.ticker 是检索入口，未必是当事方。标题、摘要和预览写共同事实，说明参与方、条款、进度及必要限定。participants 只列有依据的公开公司，不猜代码。若入口公司只是被顺带提及，保留事件本身的结论，impact 和 watchFor 留空。preview 中不写核实状态、查证过程、股票代码、账户信息或交易提示。
自动调研仅提醒 asOf 前 24 小时内首次公开的新事实。需提醒时另给 "freshness":{"sourceId":"本次原文 ID 或链接","basis":"disclosure"}，该原文须在 sources 中且本身首次披露此次变化。首发报道改用 "basis":"first_report" 和 "excerpt":"含首发或今日发生标记的原句"。引用 article.summary 时 sourceId 填 article。不得用转载、抓取、股价反应或未来执行时间。时效不明返回 unverified。
有 previous 时仅补查变化，给 "change":"本次与此前相比具体变了什么" 和新的 story.milestone。无实质变化直接返回 unchanged。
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

const automaticLead = leadSchema.extend({
  previous: z.object({ runId: z.string().regex(/^res_news_[A-Z0-9.-]{1,16}_[\w-]{1,64}$/) }).optional(),
  revision: z.string().regex(/^[0-9a-f]{64}$/).optional(),
}).refine(lead => !lead.revision || !!lead.previous);

export function parseNewsLead(ticker: string, value: unknown, refs: ResearchReferenceInput[] = [], automatic = false): NewsLead {
  if (value == null && refs.length === 1 && refs[0].kind === "text" && refs[0].label === "news") {
    try {
      value = JSON.parse(refs[0].content);
    } catch {
      throw new Error("新闻线索格式无效。");
    }
  }
  // Manual launches and admin retries must never hydrate an automatic investigation's state.
  const parsed = (automatic ? automaticLead : leadSchema).safeParse(value);
  if (!parsed.success || parsed.data.ticker !== ticker || Date.parse(parsed.data.publishedAt) > Date.now()) {
    throw new Error("请提供与标的相符的新闻标题、公开链接及有效的发布时间。");
  }
  const lead = parsed.data;
  return { ...lead, url: publicUrl(lead.url), publishedAt: new Date(lead.publishedAt).toISOString() };
}

type Domain = { ticker?: string; company_name: string; host: string; path_prefix: string };
type Baseline = Pick<NewsFinding, "title" | "summary" | "story" | "publishedAt" | "developmentAt">;
export type NewsContext = {
  lead: NewsLead;
  asOf: string;
  issuers: Domain[];
  index: Array<{ accession: string; form: string; date: string; documentUrl?: string }>;
  passages: Array<{ id: string; title: string; url: string; publishedAt: string; text: string }>;
  prior: Array<Pick<NewsFinding, "title" | "summary" | "publishedAt" | "story">>;
  previous?: Baseline;
};

async function previousFinding(db: D1Database, runId: string, asOf: string): Promise<Baseline> {
  const row = await db.prepare(`SELECT n.result_json FROM research_runs r JOIN research_news_results n
      ON n.run_id=r.run_id AND n.subject_key=r.subject_key
      WHERE r.run_id=? AND r.trigger_mode='auto' AND r.skill_id='news' AND r.status='completed'
        AND n.completed_at <= ? AND r.subject_key IN ('news:article:' || r.source_fingerprint,
          'news:' || r.ticker || ':' || r.source_fingerprint)
        AND json_extract(n.result_json,'$.ticker')=r.ticker
        AND json_extract(n.result_json,'$.eventKey')='portfolio-news:' || r.source_fingerprint`)
    .bind(runId, asOf).first<{ result_json: string }>();
  if (!row) throw new Error("前次自动新闻调研未完成或关联无效。");
  const { title, summary, story, publishedAt, developmentAt } = JSON.parse(row.result_json) as NewsFinding;
  return { title, summary: summary.slice(0, 360), story, publishedAt, developmentAt };
}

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
  if (!db && lead.previous) throw new Error("无法读取前次调研。");
  if (!db) return { lead, asOf, issuers: [], index: [], passages: [], prior: [] };
  const words = (value: string) => " " + value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() + " ";
  const publicText = words(lead.title + " " + lead.summary);
  const [domains, filings, excerpts, prior, previous] = await Promise.all([
    db
      .prepare(
        "SELECT ticker, host, path_prefix, company_name FROM portfolio_news_domains ORDER BY ticker = ? DESC, host",
      )
      .bind(ticker)
      .all<Domain>(),
    new D1SecRepository(db).listPublicFilings(ticker, null, 16),
    newsFilings(env, ticker, terms, Date.parse(asOf), 2),
    automatic && !lead.previous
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
    lead.previous ? previousFinding(db, lead.previous.runId, asOf) : undefined,
  ]);
  return {
    lead,
    asOf,
    previous,
    // Public article mentions can point to a counterparty's primary disclosure, without a portfolio lookup.
    issuers: domains.results.filter(d => d.ticker === ticker || d.company_name.split("|").some(alias =>
      alias.length >= 3 && publicText.includes(words(alias)))).slice(0, 8),
    index: filings.filings
      .filter(
        (f) =>
          f.ticker === ticker &&
          (f.acceptedAt ? Date.parse(f.acceptedAt) <= Date.parse(asOf) : f.filingDate <= asOf.slice(0, 10)),
      )
      .map((f) => ({
        accession: f.accessionNumber,
        form: f.form,
        date: f.acceptedAt ?? f.filingDate,
        ...(f.documentUrl ? { documentUrl: f.documentUrl } : {}),
      })),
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
  subjectKey({ sourceFingerprint }) {
    if (!sourceFingerprint) throw new Error("新闻任务需要事件标识。");
    return articleNewsSubject(sourceFingerprint);
  },
  async prepareWorkspace(env, input) {
    const pinned = input.journal?.get("news-context");
    if (input.restoring && !pinned) throw new Error("新闻任务缺少原始输入快照。");
    const lead = parseNewsLead(input.ticker, null, input.referenceInputs, input.triggerMode === "auto");
    let context: NewsContext;
    if (pinned) context = JSON.parse(pinned);
    else {
      context = await capture(env, lead, input.researchDate ?? new Date().toISOString(), input.triggerMode === "auto");
      if (input.journal) context = JSON.parse(input.journal.putOnce("news-context", JSON.stringify(context)));
    }
    if (context.lead.ticker !== input.ticker || await newsArticleFingerprint(context.lead) !== await newsArticleFingerprint(lead)
        || context.lead.previous?.runId !== lead.previous?.runId || Boolean(context.previous) !== Boolean(lead.previous)) {
      throw new Error("新闻快照与事件不符。");
    }
    const priorFilings = buildPriorFilingManifest(
      context.index.map((entry) => ({
        accessionNumber: entry.accession,
        form: entry.form,
        filingDate: entry.date.slice(0, 10),
        acceptedAt: entry.date.includes("T") ? entry.date : null,
        documentUrl: entry.documentUrl ?? null,
      })),
      16,
    );
    const { loadPriorFiling, loadPriorFilingDocuments } = createPriorFilingLoader(
      env,
      input.ticker.trim().toUpperCase(),
      priorFilings,
      input.journal,
    );
    const secIndex = context.index.map((entry) => {
      const prior = priorFilings.find((p) => p.accessionNumber === entry.accession);
      return {
        ...entry,
        ...(prior ? { sourceId: priorFilingPrimarySourceId(prior.accessionNumber), workspacePath: priorFilingWorkspacePath(prior) } : {}),
      };
    });
    const content = JSON.stringify({
      asOf: context.asOf,
      article: { ticker: lead.ticker, url: lead.url, publishedAt: lead.publishedAt,
        title: stripInstructions(lead.title), summary: stripInstructions(lead.summary) },
      previous: context.previous,
      officialSites: context.issuers,
      secIndex,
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
      priorFilings,
      loadPriorFiling,
      loadPriorFilingDocuments,
    };
  },
};
