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

用持仓账户登录[持仓新闻](https://account.businessview.info/portfolio-news)，也可以从管理后台的「持仓风控」进入。功能默认关闭。开启监控后，点击「立即检查」可以试跑一次。页面显示最近一次检查时间、成功读取新闻源的标的数、故障原因和近期核查记录。用同一账户打开一次 iOS 个人助手，完成简报订阅。点「查看新闻详情」可读事实、可能影响、报道时间和原文。提醒通过站内简报送达，不包含系统推送。

只有通过 Cloudflare Access 验证且邮箱与 `PORTFOLIO_OWNER_EMAIL` 一致的用户能查看或更改新闻设置。账户域名只对持仓新闻接口使用 `PROFILE_ACCESS_AUD`，不开放其他管理接口。若管理后台没有配置 `ACCESS_AUD`，页面会引导用户前往账户域名。需要 `ACCESS_TEAM_DOMAIN`、`REPORT_ADMIN_PASSWORD`、SnapTrade Personal、分析模型与 DeepSeek 网页检索密钥。首次升级需应用 [0091 检查记录](../migrations/0091_portfolio_news.sql) 和 [0092 官方域名](../migrations/0092_portfolio_news_domains.sql) 两项迁移，并成功刷新一次持仓，新快照会关联当前所有者和 SnapTrade 客户端。

- [定时检查](../src/agents/user/portfolio-risk/news.ts) 复用 Worker 的 10 分钟调度，正常间隔约一小时。只读当前快照，合并重复的股票、ETF 和期权标的。单次最多 24 个标的，超出后轮换。快照超过一小时、账户或头寸读取失败时，暂停本轮查询并显示原因。失败或部分完成后约 20 分钟重试。
- 券商停用时排除对应账户的旧持仓，继续监控正常账户。如果从券商另行核对了最新代码，可为同一持仓所有者和连接保存[临时新闻名单](../migrations/0093_portfolio_news_symbols.sql)，只含股票代码、核实时间与关联键。临时名单在核实后 24 小时失效，连接恢复时清除，页面显示期限。它不改变持仓快照或风控计算。持续跟随调仓需要恢复 SnapTrade 授权。
- [Yahoo Finance](../src/foundation/financials/market/yahoo-news.ts) 按代码返回新闻，每个标的最多取 30 条，再保留最近 24 小时的条目。覆盖取决于该代码的订阅源，非美股代码可能与交易所不匹配。ETF 不会展开到所有成分股。时效受上游更新和调度影响。
- [线索筛选](../src/agents/user/portfolio-risk/news-review.ts) 只从标题和摘要提取需要核查的事件与检索词。单次最多三批，每批 32 条，优先查两条独立线索，其余保留后续筛选资格。新闻过期或掉出订阅源可能漏掉。
- [SEC 原文](../src/agents/user/portfolio-risk/news-filings.ts) 和 [官方公告](../src/agents/user/portfolio-risk/news-official.ts) 同时回查。申报仅使用已归档且正文校验通过的材料，最多查 180 天内六份申报。官网、监管查询只接受指定主机和栏目，公告日期需由正文或日期路径与搜索日期相互印证。仅有检索摘要不能作为证据。缺少公司域名时仍可查申报和有限的监管公告。新发行人需要在 `portfolio_news_domains` 核对并登记主机和栏目；未点名公司的行业政策可能漏报。
- [证据评估](../src/agents/user/portfolio-risk/news-assessment.ts) 要求逐字引文能在对应原文中找到。只有近期披露直接支持的重大新增或澄清，才进入隐藏媒体标题和摘要的复核。复核检查数字与阶段、是否超出原有指引、是否重复和是否含交易诱导。没有新进展或无法核实的只留后台，后者满六小时仍在窗口内可以重查。模型可能误判，重要结论请打开原文复核。
- 费用随新增新闻量变化。每个候选事件至多两次检索、两次正文获取和两次模型评估，另有每批一次线索筛选。用量记入 `ai_usage` 的 `portfolio-news`。只传相关代码、公开信息和近期简报事实，排除账户、股数、成本和盈亏。
- [检查记录](../src/agents/user/portfolio-risk/news-store.ts) 用链接和标准化标题去重，模型对照近期简报识别转载。后台保留约七天的指纹和重要新闻，个人助手沿用原有会话保留规则。投递失败后会在新闻发布后 24 小时内重试，重试前重新核对持仓和收件人。暂停后停止后续检查，已有简报保留。

## 本地配置与排查

只在本地 `.dev.vars` 填写个人凭证。生产环境通过 Worker Secret 设置同名配置，禁止把凭证写入客户端或提交到 Git。

```dotenv
SNAPTRADE_CLIENT_ID=
SNAPTRADE_CONSUMER_KEY=
PORTFOLIO_OWNER_EMAIL=
```

管理入口还需 `REPORT_ADMIN_PASSWORD`。账户入口需可验证的 Access 身份和对应的 `PROFILE_ACCESS_AUD`。可参考 [配置示例](../.dev.vars.example) 和 [Worker 绑定](../wrangler.jsonc)。

```sh
npm ci
npx wrangler d1 migrations apply DB --local --config wrangler.jsonc
npm run dev
```

如果持仓页显示授权已停用，先检查 SnapTrade 中的券商连接。数据陈旧时，对照 `cache.syncedAt`、`retrievedAt` 和券商的时间戳，再检查同步错误。调用诊断会使用配置的模型，单纯执行[缓存测试](../src/agents/user/portfolio-risk/cache.test.ts) 不需要真实券商连接。
