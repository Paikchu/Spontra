# 持仓、风控和 SnapTrade

[个人助手架构图](architecture/user-agent.excalidraw.svg) · [工具和权限](architecture/README.md#useragent) · [返回项目总览](../README.md)

Spontra 通过 [SnapTrade Personal 客户端](../src/foundation/brokerage/snaptrade.ts) 在服务端读取账户、余额、持仓、近期订单与交易记录。用户可以模拟调整仓位、设置风险提醒。券商连接不提供下单、改单或撤单工具。

## 谁能看到持仓

| 入口 | 检查 | 代码 |
| --- | --- | --- |
| iOS 的 `/api/profile/v1/portfolio` 和 `/api/profile/v1/portfolio/diagnose` | 验证账户身份，再比对 `PORTFOLIO_OWNER_EMAIL`。没有配置或邮箱不匹配时返回 403 | [账户路由](../src/interface/http/profile-router.ts) |
| UserAgent 对话和主动提醒 | 持仓快照及调仓模拟检查 `hasPortfolioAccess`。事件分发会重新核对订阅者的邮箱 | [对话工具](../src/agents/user/chat/tools.ts) · [事件分发](../src/agents/user/chat/events.ts) |
| 后台的 `/admin/portfolio/dashboard` 和 `/admin/portfolio/diagnose` | 校验管理员会话。浏览器通过 `/api/admin/portfolio/*` 网关进入 | [后台网关](../src/api/admin/gateway.ts) · [持仓后台](../src/api/admin/portfolio.ts) |

持仓汇总按 USD 估算，单个账户和头寸保留原币种。[行情与研究关联](../src/agents/user/portfolio-risk/enrichment.ts) 补充汇率、行情、最新申报和站内研究覆盖情况。持仓页的公司入口打开「财报与动态」。个人风控规则保存在用户实例的 SQLite 中，和券商账户分开。

## 快照多久更新

[持仓服务](../src/agents/user/portfolio-risk/service.ts) 在 D1 的 [portfolio_cache](../migrations/0079_portfolio_cache.sql) 保存快照，在 [portfolio_diagnoses](../migrations/0077_portfolio_snaptrade.sql) 保存诊断。读取时合并宏观信息和所选诊断。

- 正常快照可复用 5 分钟。空账户或部分读取失败时缩短到 1 分钟。并发同步使用 45 秒租约。
- 有旧快照且支持后台刷新时，先显示旧数据，再异步更新。上游整体失败时，服务保留已有的非空快照，并记录 `lastSyncError`。部分失败可查 `partialFailures`。
- [Worker](../src/worker.ts) 每 10 分钟检查一次。距离上次同步不足 15 分钟时跳过预热，实际间隔受调度时间和刷新结果影响。
- 账户 API 支持 `ETag` 和 `If-None-Match`，内容未变时可返回 304。请求 `?refresh=1` 会尝试强制刷新。可通过 `X-Portfolio-Refreshing` 判断是否正在后台更新。
- [iOS 私有缓存](../ios/SpontraApp/Services/LocalDiskCache.swift) 使用系统文件保护并排除设备备份。[退出账户](../ios/SpontraApp/Store/SpontraAccount.swift) 时清理持仓和助手状态。快照更新时间与券商实际数据时间可能不同。

## 持仓新闻

用持仓账户登录[持仓新闻](https://account.businessview.info/portfolio-news)，也可以从管理后台的「持仓风控」进入。功能默认关闭。开启监控后，点击「立即检查」可以试跑一次。页面显示最近一次检查时间、成功读取新闻源的标的数、故障原因和近期核查记录。

在 iPhone 上用同一账户登录，在「设置」的「推送通知」中打开「持仓新闻推送」，允许系统通知并确认设备已登记。此开关只影响当前设备，与「宏观预警推送」独立。已开启宏观提醒的用户升级后仍需单独选择新闻。锁屏预览会显示股票代码、新闻标题和简介，旁人可能由此推测你关注或持有的股票。点按后会跳到对话中的原消息，可查看对持仓的影响、后续观察指标和来源。不开推送也可以在首页对话中查看。详见[推送设置与验收](macro-push.md)。

只有通过自建 Google OAuth 登录且邮箱与 `PORTFOLIO_OWNER_EMAIL` 一致的用户能查看或更改新闻设置。账户域名只对持仓新闻接口开放 `user` 作用域，不开放其他管理接口。需要 `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`、`AUTH_SESSION_SECRET`、`AUTH_ALLOWED_EMAILS`（可选 `ADMIN_ALLOWED_EMAILS`）、`REPORT_ADMIN_PASSWORD`、SnapTrade Personal、分析模型与 DeepSeek 网页检索密钥。详见[Google 登录配置](google-auth.md)。按顺序应用 D1 迁移，包括 [0099 新闻研究](../migrations/0099_news_research.sql)、[0101 事件归并](../migrations/0101_news_intake.sql) 和 [0106 Google 登录](../migrations/0106_google_auth.sql)。首次开通还需成功刷新一次持仓，以便快照关联当前所有者和 SnapTrade 客户端。升级会保留历史记录，不把旧的待核实结果当作新报道补发。

- [定时检查](../src/agents/user/portfolio-risk/news.ts) 复用 Worker 的 10 分钟调度，正常间隔约一小时。只读当前快照，合并重复的股票、ETF 和期权标的。单次最多 24 个标的，超出后轮换。快照超过一小时、账户或头寸读取失败时，暂停本轮查询并显示原因。失败或部分完成后约 20 分钟重试。
- 券商停用时排除对应账户的旧持仓，继续监控正常账户。如果从券商另行核对了最新代码，可为同一持仓所有者和连接保存[临时新闻名单](../migrations/0093_portfolio_news_symbols.sql)，只含股票代码、核实时间与关联键。临时名单在核实后 24 小时失效，连接恢复时清除，页面显示期限。它不改变持仓快照或风控计算。持续跟随调仓需要恢复 SnapTrade 授权。
- [Yahoo Finance](../src/foundation/financials/market/yahoo-news.ts) 按代码返回新闻，每个标的最多取 30 条，再保留最近 24 小时的条目。覆盖取决于该代码的订阅源，非美股代码可能与交易所不匹配。ETF 不会展开到所有成分股。时效受上游更新和调度影响。
- [调研前去重](../src/agents/user/portfolio-risk/news-intake.ts) 先核对新闻源发布时间，过滤明显回顾和无效时间。用标题与摘要的内容指纹、事件主体、动作、数据和财季，比对当前批次和过去七天的报道。改发稿时间不会改变内容指纹。已识别的转载沿用原记录，合并相关持仓代码。原始材料和归并记录按持仓所有者隔离。
- 对疑似同一事件且本地无法确定的报道，用[短模型请求](../src/agents/user/portfolio-risk/news-compare.ts)比较公开标题、摘要和发布时间，不向模型提供账户或持仓列表，不联网检索。每批最多 16 对，每轮最多 4 批。用量在 `ai_usage` 中记作 `news-compare`。超出预算或高相似度仍无法判断时暂缓，待下次采集仍可见时重试。不同标题、缺失摘要或模型判断偏差仍可能造成漏合并或误合并。
- [公开调研](../src/agents/user/portfolio-risk/news.ts) 按新进展发起。若较早版本尚未启动，优先研究最新版本。已有调研时只带上次公共摘要、阶段和时间补查变化，同一链接的实质改稿可产生新版本。每次调度最多启动 6 个研究任务，每个版本最多尝试 3 次。不同公司的独立事件分开处理。
- [时效判断](../src/agents/research/skills/news/freshness.ts) 同时检查报道发布和本次新进展首次公开的时间，两者都须在当前时刻前 24 小时内。公司或监管披露用已读取并引用的原文时间。媒体首发需能在原文或新闻源摘要中定位明确的新事实和首发或当日披露语句。只有日期时按 UTC 当日零点保守计算。新转载、抓取时间和未来执行日均不能替代披露时间。补查还要给出具体变化和新阶段，若上次时间已知，本次证据须更晚。时间不明、证据过旧或没有变化时静默，可能漏掉缺少可核对时间的真实新闻。队列、个人分析和推送前都会重新检查，手动研究可查历史且不推送。
- [UserAgent 影响分析](../src/agents/user/chat/news-analysis.ts) 将新闻线索和公开参与方与当前持仓取交集。没有实质进展时跳过分析。只有一只匹配且已有对应影响时直接复用。需要分析多家公司时，使用 `user-briefing` 配置发送一次短请求，输入为公开事实和候选代码，输出为各公司是否相关、各自影响和观察点。模型不接收账户、股数、权重、成本、个人红线或持有理由，也不再搜索。已分析和已排除的股票均缓存，后来匹配的新股票只补分析缺少的部分。旧版 Muse 路由在生成前返回 HTTP 404 时，沿用聊天服务已配置的 DeepSeek 备用模型，并复查权限。模型失败或遗漏时下次只重试缺项一次。按共同的 run ID 查看 `ai_usage` 中的 `user-briefing-news-impacts` 阶段。
- [UserAgent](../src/agents/user/chat/news-briefing.ts) 在私有会话里合并共同事实，逐只说明影响、观察点、依据和个人持仓关系。对于不同来源的报道，按事件主体、进展和具体内容比对过去 24 小时的个人简报。仅主题相似的独立公司动态不应合并。后到的公司分析更新原消息和简报，保留原始 ID、已读及关闭状态，不再推送。新进展仍可单独提醒。归并依赖新闻源覆盖和模型判断，存在漏判或误判的可能。
- [新闻调研 Skill](../src/agents/research/skills/news/SKILL.md) 由 ResearchAgent 执行。它收到单个标的、公开报道、最近披露索引、最多两段归档原文、官方站点和近期调研摘要。简单事件可直接结束。需要查证时，优先阅读公司、SEC 或监管机构原文，区分报道、已披露事实与推断。来源链接取自实际读取的材料，引文可省略。默认关闭深度推理，单任务预算 90 秒、48,000 Token、3 次搜索，单轮输出最多 2,400 Token，最多 4 轮模型回复。费用随新闻数量和实际使用量变动。按 run ID 在 `ai_usage` 中查询 `research-news` 和联网用量。
- 后台可在「研究技能」调整指令、模型和预算，在「研究任务」手动输入一条新闻查看结果。手动任务不触发推送。自动任务先按进展归并，再按原始链接和版本复用，结果写入 `research_news_results`，不会进入公开研报。可在[持仓新闻页](https://account.businessview.info/portfolio-news)查看近期核查记录。
- [UserAgent](../src/agents/user/chat/durable-agent.ts) 在投递前复查持仓、订阅和接收人，再结合股票或期权方向、可靠的权重、个人仓位上限和报道前记录的持有理由生成简报。这些个人数据只用于私有会话。已核实、已澄清的进展和有实质内容的可信报道可以提醒。只有媒体报道时会标明「尚待官方确认」。缺乏依据或没有新进展的结论静默保留。模型判断可能出错，重要信息请打开原文核对。
- [检查记录](../src/agents/user/portfolio-risk/news-store.ts) 保留约七天。完成事件触发投递，定时任务补偿漏掉的事件。站内投递失败后在新闻发布后 24 小时内重试。个人助手按事件去重，暂停监控不会删除历史简报。Apple 推送失败时仍可在首页对话中查看消息。

## 宏观提醒怎样分析持仓

[个人助手](../src/agents/user/chat/durable-agent.ts) 为系统预警和个人宏观红线生成站内简报。收到新提醒时，只有获授权的持仓所有者会读取券商快照，缓存过期会先尝试刷新。快照缺失、过期、账户数据不全、包含模拟账户或用到兜底汇率时，简报会说明原因并跳过组合盈亏估算。自选股不会作为持仓参与计算。

[情景选择](../src/agents/user/chat/macro-portfolio.ts) 使用已有的[组合压力测试](../src/agents/user/portfolio-risk/engine.ts)，压力测试本身按固定公式计算。利率上行和通胀采用利率上升与波动加大情景。名义收益率急跌时，单独检验增长转弱的可能。期限利差与就业信号使用增长放缓情景，信用和流动性信号使用信用利差扩大情景，波动信号使用大盘回落情景。

每个标的的净值贡献（百分点）等于该标的跨账户现货与期权的情景盈亏之和除以组合净值，再乘 100。卡片最多显示四个标的，优先展示影响最大的损失项和抵消项。组合合计包含未显示的头寸。资产敏感度可能取自类别默认值，期权使用简化假设。这些数字描述假设场景下的风险，不能用作实际损益或价格预测。

点击简报会定位到生成时的分析。若本机缺少该条消息，客户端通过 `GET /api/profile/v1/agent/state?threadItemId=…` 向当前用户的会话补取。历史消息按会话原有规则保存，断开持仓授权不会自动清除过去的分析。

## 重大变化后的逐公司分析

用户可以在首页对话里记录、查看或删除某只股票的投资逻辑。例如发送 `记录投资逻辑 ACME 订单增长能覆盖新增利息`。查看用 `查看投资逻辑 ACME`，删除用 `删除投资逻辑 ACME`。新记录会替换该标的的上一条。分析优先对照用户记录，其次参考事发前已发表的公司业务研报，注明各自来源。缺少两种依据时，助手会说明无法判断原逻辑是否成立。删除记录后，历史会话和原有简报仍会保留。

1. 系统预警或高危信号首次出现、升级、解除倒挂以及个人宏观红线新越线时，[个人助手](../src/agents/user/chat/durable-agent.ts)合并同一轮的变化。持续状态按冷却规则更新站内简报，不反复调用模型和锁屏推送。
2. 仅持仓所有者进入公司分析。按股票和个股期权的底层公司合并多个账户，保留多空方向，权重按净市值计算，期权权利金占比不等于名义敞口。分析覆盖全部可识别公司，和压力卡片最多四项的展示限制无关。不穿透 ETF 或指数。未接入或持仓过期时只提供能够核实的宏观信息。
3. [后台任务](../src/agents/user/chat/macro-review.ts)在用户私有存储里按四家公司一批保存进度。每批核对授权和[触发时已披露的财报](../src/agents/user/chat/macro-evidence.ts)，通过 [SEC EDGAR](../src/agents/user/chat/macro-edgar.ts) 查询最新申报和后续业绩公告。SEC 访问受限时使用有明确日期的站内证据，并提示核实限制。缺少匹配资料、申报时间无法确认或材料过大时，分析可能不完整。
4. [分析模块](../src/agents/user/chat/macro-company.ts)使用后台已有的 `portfolio-risk` 持仓诊断模型设置，调用归入 `user-briefing` 用量。每批有可用证据时发一次请求，按提供方计费，调用和 token 记入 `ai_usage`。模型接收事件指标、公司代码、仓位方向、可用比例、财报摘录及相应判断依据。程序不向该模型传入券商账号、持仓数量、账户余额或订单。用户自行输入的投资逻辑会作为依据传入，请勿在其中填写凭据。逐项验证标的和引用是否匹配，不能保证模型推理正确。估值分析限于方向和条件，不自动估算目标价或下单。
5. 全部公司处理完才保存消息、简报并尝试[发送 iOS 通知](macro-push.md)。个别失败的公司单列原因，其他结果正常显示。任务中断后可从已完成的批次继续，待处理的部分可能重新产生调用。定时分发中的 `accepted` 仅表示事件已接收，Apple 接受请求和用户读到通知属于另外两个阶段。

运行 `node scripts/acceptance/macro-review-local.mjs` 可在内存数据库复现多批次重启、越线合并、授权撤销及通知顺序。模型和设备均使用模拟数据。

## 本地配置与排查

只在本地 `.dev.vars` 填写个人凭证。生产环境通过 Worker Secret 设置同名配置，禁止把凭证写入客户端或提交到 Git。

```dotenv
SNAPTRADE_CLIENT_ID=
SNAPTRADE_CONSUMER_KEY=
PORTFOLIO_OWNER_EMAIL=
```

管理入口还需 `REPORT_ADMIN_PASSWORD`。账户与管理入口均使用自建 Google OAuth，需配置 `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`、`AUTH_SESSION_SECRET` 与 `AUTH_ALLOWED_EMAILS`（参见[Google 登录配置](google-auth.md)）。可参考 [配置示例](../.dev.vars.example) 和 [Worker 绑定](../wrangler.jsonc)。

```sh
npm ci
npx wrangler d1 migrations apply DB --local --config wrangler.jsonc
npm run dev
```

如果持仓页显示授权已停用，先检查 SnapTrade 中的券商连接。数据陈旧时，对照 `cache.syncedAt`、`retrievedAt` 和券商的时间戳，再检查同步错误。调用诊断会使用配置的模型，单纯执行[缓存测试](../src/agents/user/portfolio-risk/cache.test.ts) 不需要真实券商连接。
