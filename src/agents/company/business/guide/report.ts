import { z } from "zod";
import { productStudySchema, PRODUCT_STUDY_TASK } from "./study.ts";
import { OUTLOOK_SIGNALS } from "../publication/contract.ts";
import { sellsSoftware, type GuideFacts } from "./facts.ts";
import { hostOf } from "../../../../ai/web-search/read-page.ts";

const LEGACY_WRITING_TASK = `你为长期股权投资者研究整家公司。只写一篇中文研究，先回答客户为什么留下、谁拿走利润、优势将增强还是衰退，以及什么条件才值得承担投资风险。将公司当成一组相互作用的业务，找出最重要、最容易被低估的经济关系。禁止按财务分部、地理区域、收入排名逐段复述。不要写财报摘要。对用户说人话，少用术语，不用口号、空泛评级或开场白。

只用给出的证据。S 是公司 SEC 原文，W 是已读网页。管理层说法或自家新闻稿要标明，外部观察与推论要分开，不得捏造市价、共识、市场份额、客户留存、单位利润或未来目标。没有披露就讲清推理的边界。能收取费用不能证明已经提价，业务共用资产不能证明存在交叉补贴，涉及监管时按官方公告核对程序阶段，区分征求意见、正式指定与合规期限。没有当期官方来源不得断言监管的当前状态。网页 publishedAt 为空时只有查阅日，不得据此比较期间。标题、摘要和小标题也要严守这条界线。不要用飞轮、供血、赋能等比喻。每一节给出对该节事实有直接支持的原文 ID，主动使用独立的反向证据，全文至少引用一份 SEC 和两个不同网站的 W 来源。不得把引用编号写进正文。只有当软件订阅是公司的核心收入来源时才专门讨论席位收费，不能仅因为公司购买或提供技术就套用软件公司的风险。用同一产品自身的付费方式解释替代风险。每份文字只出现一次。正文一律不用数字、金额、比例、年份和目标价，连用中文写金额也不行。财务证据只在 diagnostic 里选择一个 checks.id，由系统自动显示数值，你只解释它支持、不能证明什么。仅允许 score 中填写分数。

逐项回答，尽量写出公司特有的因果机制。
model 谁为哪一步付费，最难替代的是哪一步，解释不同业务间的相互强化、冲突或独立性及利润归属，不编造交叉补贴。
moat 竞争对手即使投入同样资金仍很难复制什么？为什么客户很难迁走？给出真实替代方案和优势被绕开的路径。企业竞争优势总分为二十分，只评价护城河、定价权、竞争壁垒。区分存量客户切换成本与新订单的竞争力。若有份额、竞品或替代路线的反证，必须在打分处解释它为什么削弱或不足以推翻结论，说明何时下调。接近零表示高度可替代，十分表示优势有条件或局部，十五分表示多重壁垒已有验证且仍可被突破，满分要求持续定价权与难以绕开的强证据。解释得分和扣分，区分已证实与待验证。不给其他维度权重或仓位。
pricing 拆分对不同付费者的议价能力，谁能提价，谁被迫让利，量增和涨价要分清，用竞争对手或客户行为作检验。
cycle 区分结构性增长和周期波动，判断当下周期位置与资本投入到回报的时滞，利用 diagnostic 辨别因果与噪声。不要把公司整体现金流归到某个产品。
disruption 研究当下行业最可能改变利润分配的变量。具体解释 AI 对客户、分发渠道、成本、竞争者的正反影响。软件公司必须检验 AI 替代任务和按席位付费、工作流或数据壁垒、推理成本与新计费方式。若 AI 不重要，说明依据并深入真正的替代风险。直接回答谁可能接管原有的客户关系，原公司是否还能收取同一笔钱。
outlook 对未来约两三年提出有方向的基准情景、更好情景和最强反方解释。列出先发生什么、再影响什么、怎样观察。不要冒充市场预测。
decision 明确机会成立的前提、已经计入过高预期时为何等待、什么变化会让投资者转向。区分好公司与好价格。没有估值输入时不做现价买卖判断或个人仓位建议。
watch 要写可跟踪的经营行为或公司会披露的信号，明确哪种变化支持或推翻结论。只用能从公开披露重复核验的信号，禁止用没披露的产品利润率或价格作必要前提，写明代理指标的局限。

返回一个 JSON 对象。每个 chapter 的结构都是 {"headline":"一句有观点的小标题","body":"约一百五十至三百中文字，至多两段","refs":["S1","W2"]}。refs 用实际给出的编号，最多五个。
完整结构为 {"title":"公司独有的核心投资问题或判断，三十字内","thesis":"核心判断与最大分歧，约八十字","signal":"positive 或 mixed 或 cautious","score":整数,"confidence":"高 或 中 或 低","model":chapter,"moat":chapter,"pricing":chapter,"cycle":chapter,"disruption":chapter,"outlook":chapter,"decision":chapter,"diagnostic":{"id":"checks 中的 id","interpretation":"这项证据如何检验上文判断，也指出边界"},"watch":["可验证的领先信号和含义","足以推翻论点的信号和含义"]}。`;

export const GUIDE_WRITING_TASK = LEGACY_WRITING_TASK + PRODUCT_STUDY_TASK;

export const GUIDE_REVIEW_TASK = `独立核查这篇整公司研究。对 company-study.v2，必须核查产品覆盖、用途、客户、原理、收费、替代方案、供应链和战略前景；产品与新增章节允许来源支持的型号、规格和收费数值，检查单位与工作负载，不能要求删掉有依据的产品型号。新手应能看懂公司做什么。招聘不等于上市计划，专家答复不是独立证据。逐项确认产品事实由对应 refs 支持。publishedAt 为空时只有查阅日，不应推断其发布时间。局部修订后，逐条检验原质疑是否仍成立，已删除的说法不再追究。只用提交的证据与代码算好的指标，主动找最可能推翻作者判断的证据。逐节核对已陈述的事实是否得到该节引用支持、管理层口径和推论是否区分、因果是否倒置、竞争优势分数是否说明了得失、是否认真考虑替代者、定价上限、周期、前景及可证伪条件。软件公司的 AI 对付费模式的冲击不能遗漏。若只在盘点财务数据或地域收入，或将优质业务直接等同于现价买入，驳回。正文中的数字只能由程序提供，不能要求作者填写数字。若缺少指标，可要求说明证据边界及可证伪条件。不要因缺乏无关数据、假设明确的前瞻判断、或个人写作偏好而驳回。仅列实质问题，写明字段、失实内容、证据及可执行修正。返回 {"approved":true,"issues":[]}，若有实质问题则 approved 为 false，issues 为简短中文字符串数组。`;

const prose = z.string().trim().min(6).max(1200).refine(s =>
  !/[\d０-９%％$¥<>]|https?:\/\/|十亿美元|[零〇一二两三四五六七八九十百千万亿点]+(?:万|亿|美元|元钱|个百分点|倍以上)|百分之|千分之|(?:目标价|仓位)(?:为|是|应为)?[一二三四五六七八九十]/u.test(s),
"Use verified metrics only, without inline numbers or markup");
/** Models sometimes repeat the registered chapter citations inline. Drop
 * only those exact duplicate markers. Numbers, unknown IDs and mixed prose
 * remain subject to the normal factual checks. */
function normalizeCitations(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const fields = { ...raw } as Record<string, unknown>;
  for (const [key] of chapters) {
    const section = fields[key] as Partial<GuideDraftChapter> | undefined;
    if (!Array.isArray(section?.refs) || typeof section.body !== "string") continue;
    const known = new Set(section.refs);
    const body = section.body.replace(/[（(【\[]\s*[SW]\d+(?:\s*[,、，]\s*[SW]\d+)*\s*[）)】\]]/g,
      group => group.match(/[SW]\d+/g)?.every(id => known.has(id)) ? "" : group);
    fields[key] = { ...section, body };
  }
  return fields;
}

type GuideDraftChapter = { refs: string[]; body: string };
const chapter = z.object({
  headline: prose.max(100), body: prose.min(55),
  refs: z.array(z.string().trim().regex(/^[SW][1-9]\d*$/)).min(1).max(5),
});
const studyChapter = z.object({ headline: z.string().trim().min(6).max(100), body: z.string().trim().min(55).max(2400), refs: z.array(z.string().regex(/^[SW][1-9]\d*$/)).min(1).max(8) });
export const guideDraft = z.object({
  studyVersion: z.literal("company-study.v2").optional(),
  introduction: studyChapter.optional(), products: z.array(productStudySchema).min(1).max(8).optional(),
  valueChain: studyChapter.optional(), strategy: studyChapter.optional(),
  title: prose.max(100), thesis: prose.min(25).max(420), signal: z.enum(OUTLOOK_SIGNALS),
  score: z.number().int().min(0).max(20), confidence: z.enum(["高", "中", "低"]),
  model: chapter, moat: chapter, pricing: chapter, cycle: chapter, disruption: chapter, outlook: chapter, decision: chapter,
  diagnostic: z.object({ id: z.string().min(1), interpretation: prose.min(18).max(450) }),
  watch: z.array(prose.max(300)).min(2).max(4),
});
export const reviewResult = z.object({ approved: z.boolean(), issues: z.array(z.string().trim().min(1)) });
export type GuideDraft = z.infer<typeof guideDraft>;
export const chapters = [
  ["model", "商业模式"], ["moat", "护城河与竞争壁垒"], ["pricing", "定价权"],
  ["cycle", "周期与再投资"], ["disruption", "技术与替代风险"], ["outlook", "发展前景"], ["decision", "投资条件"],
] as const;

export function validateDraft(input: unknown, facts: GuideFacts): GuideDraft {
  const draft = guideDraft.parse(normalizeCitations(input));
  const sources = new Map(facts.evidence.map(e => [e.id, e]));
  if (draft.studyVersion && (!draft.introduction || !draft.products?.length || !draft.valueChain || !draft.strategy)) throw Error("Incomplete product study");
  const studyParts = [draft.introduction, draft.valueChain, draft.strategy, ...(draft.products ?? [])].filter(x => x !== undefined);
  const used = new Set([...chapters.flatMap(([key]) => draft[key].refs), ...studyParts.flatMap(p => p.refs)]);
  // Numbers in product explanations must at least exist in their own cited evidence.
  // Semantic support, units and comparability remain independent review requirements.
  for (const part of studyParts) {
    const evidence = part.refs.map(id => sources.get(id)?.text ?? "").join(" ");
    const values = Object.entries(part).filter(([k]) => k !== "refs").map(([,v]) => v).join(" ");
    for (const token of values.match(/\d+(?:[.,]\d+)*/g) ?? []) {
      if (!new Set<string>(evidence.match(/\d+(?:[.,]\d+)*/g) ?? []).has(token)) throw Error("Unsupported product number: " + token);
    }
  }
  if ([...used].some(id => !sources.has(id))) throw Error("Unknown evidence ID in business report");
  const cited = facts.evidence.filter(s => used.has(s.id));
  if (!cited.some(s => s.category === "sec") || new Set(cited.filter(s => s.category === "research").map(s => hostOf(s.url))).size < 2)
    throw Error("Missing SEC or distinct web citations");
  if (!facts.checks.some(x => x.id === draft.diagnostic.id)) throw Error("Unknown financial check");
  if (new Set(chapters.map(([key]) => draft[key].body)).size !== chapters.length) throw Error("Duplicated business analysis");
  if (sellsSoftware(facts.evidence.filter(e => e.category === "sec").map(e => e.text).join(" "))
      && !/AI|人工智能|智能体/i.test(draft.disruption.body)) throw Error("Missing software AI exposure analysis");
  return draft;
}

export const GUIDE_CORRECTION_TASK = `你是原报告的责任编辑。只对当前这篇研究中被审查指出的断言及同步受影响的标题、摘要、跟踪信号做局部修订。不得另起研究或扩充材料。核对 issues 与原文，若审查意见本身不能被证据支持，也不要把它当作事实。慎用独立网页，publishedAt 为空表示发布日期未知，retrievedAt 仅是查阅日期。不能比较年份或口径不明的两条数据。
逐一删除无依据的事实或明确改成有条件且可验证的推论。声明当前证据没有证明的能力，说明相反情景。每节 refs 必须支持该节的具体事实。给出得分和扣分的经济原因，不在正文中写分数。避免无证据的业务间补贴、利润分配、已提价、份额流失、监管生效、已经被替代等陈述。区分客户付费与能提高收费、需求扩张与股东回报。把事实、你的判断、可反驳的条件说清楚，写出客户为什么不换供应商，若改变会影响哪笔利润。标题和摘要必须与调整后的事实一致。保留公司特有的洞察，不堆砌风险和术语。不要使用飞轮、供血、赋能等比喻。不要写货币金额、比例、数字、个性化仓位，财务数值仍由原程序填充。
返回 {"changes":{}}，其中仅包含必要变更，键为原稿的字段名。若修改章节，应返回该章节的完整对象，含 headline、body、refs，body 至少八十字，最多三百字，refs 为一至五个原文编号。若需要也可更正 title、thesis、watch。只把证据编号写在 refs，不要在正文中写出处编号。对 company-study.v2 可局部修订 introduction、valueChain、strategy 或完整 products 数组，保留 studyVersion。新产品字段允许对应引用证据支持的型号、规格、价格数字，但不得自行计算财务数值。不能修改 score、signal、confidence 或 diagnostic.id。全文至少保留一处 SEC 引用和两个不同网站的引用。`;

const corrections = z.object({
  changes: z.preprocess(normalizeCitations, guideDraft.omit({ score:true, signal:true, confidence:true, diagnostic:true })
    .partial().strict().refine(c => Object.keys(c).length > 0)),
}).strict();

/** Apply a bounded editorial patch to the same thesis. Only an independent
 * review of the resulting whole document can approve publication. */
export function correctDraft(draft: GuideDraft, response: unknown, facts: GuideFacts) {
  const patch = corrections.parse(response);
  return validateDraft({ ...draft, ...patch.changes }, facts);
}
