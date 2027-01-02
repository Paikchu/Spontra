# 从架构图查到代码

[返回项目总览](../../README.md) · [打开系统图](overview.excalidraw.svg) · [研究助手](#researchagent) · [个人助手](#useragent) · [更新图和代码](#更新图和代码)

## 一份报告从哪里来

1. [Worker](../../src/worker.ts) 的定时入口（`*/2 * * * *`）采用双频调度：每 2 分钟检查 SEC 新申报并写入 `sec_activity`；每 10 分钟执行队列准备、完整 SEC 发现、宏观更新、持仓预热、日频估值刷新、持仓新闻监控，以及行情、财报日历与期权到期事件分发。后台也可以通过 [研究管理接口](../../src/api/admin/research.ts) 手动发起研究，或对运行中的任务发送 `steer` 纠偏。
   新申报先按公司和申报编号写入 `sec_activity`，动态页先显示待分析状态。随后由[初筛校验](../../src/pipeline/filing-triage.ts)与[公告解读任务](../../src/pipeline/sec-activity.ts)执行两阶段处理：第一阶段生成结构化简报（Form 4 在材料完整时优先走 `ownershipActivity` 确定性解析），判定重要性（`key` / `normal` / `routine`）与分流方向（`earnings` / `event` / `review` / `brief`）。`earnings` 触发既有 `research-earnings` 财报分析流程；`event` 与 `review` 再执行高推理强度的 `sec-review` 专项复核。长文节选或存在未读取的附件时，正文会注明范围。首次启用补录过去 48 小时内的普通申报，不发送历史提醒。UserAgent 按申报编号引用同一份解读。
2. [SEC 归档层](../../src/foundation/sec-archive/index.ts) 统一接入 EDGAR。[事件写入器](../../src/pipeline/outbox.ts) 从 D1 的 `pipeline_outbox` 发送到 `PIPELINE_EVENTS`。[路由器](../../src/pipeline/router.ts) 按公司、任务和开关筛选并合并请求，再交给 `PIPELINE_TASKS` 执行。超过重试上限的消息进入 `spontra-pipeline-dlq`，消费者记录错误并确认消息。
3. [任务订阅](../../src/pipeline/registry.ts) 决定哪些变化值得检查。[自动研究](../../src/pipeline/research-tasks.ts) 再检查资料、正在进行的任务和已完成的输入指纹。仅部署任务新版本不会让所有公司重新生成报告。
4. 研究通过校验后，公开接口 `GET /api/business/v2/research` 返回报告列表，`GET /api/business/v2/research/{id}` 返回详情。公司动态、行情和宏观仍走 [v1 的对应路径](../../src/interface/http/public-gateway.ts)。旧的 `/api/business/v1/research` 返回暂停状态。
5. 发布事件还经 [队列消费者](../../src/pipeline/consumer.ts) 送到[订阅筛选](../../src/agents/user/chat/events.ts)。简报分发失败会记录错误，不会撤回报告。读者可以直接通过报告接口查看新版本。
6. ResearchAgent 发布财报时，同一事务还会写入一条独立的 `earnings.card.requested` 消息。[评分任务](../../src/agents/research/store/earnings-cards.ts) 按发布编号和正文 SHA-256 读取原文，使用财报技能的模型生成[七档基本面判断和 2 至 4 条要点](../../src/agents/research/skills/earnings/card.ts)。每条要点保留所引行号，校验通过后才写入 `research_earnings_cards`，并只更新该公司的 `filings` 缓存版本。失败时原报告仍可阅读。

动态接口在每份申报顶层返回 `overallSignal` 和 `highlights`，研究报告接口按版本返回 `reportCard`。向上或向下的 1 至 3 个箭头表示基本面变化的方向和强度。中性为 `null`，仍有要点。没有评分时省略这些字段。评分不预测股价。

补评时向 [D1 补评语句](../../scripts/backfill-earnings-cards.sql) 绑定一个 JSON 数组字符串，每项只需指定已核对的 `publicationId` 和 `contentSha256`。已评分、已有排队请求、已换版和正文不符的记录会跳过。补评不创建研究任务，也不触发估值或订阅通知。可按 `ai_usage.run_id = 'card:' || publication_id` 核对用量，按 `research_earnings_cards.last_error` 查看失败原因。

| 资源 | 主要内容 | 实现 |
| --- | --- | --- |
| D1 · `DB` | 申报索引、报表、宏观序列、研究进度与版本、订阅、持仓缓存和模型用量 | [数据库迁移](../../migrations) · [用量记录](../../src/ai/runs/usage.ts) |
| R2 · `SEC_FILINGS` | 申报原件与材料快照、网页证据、已发布 Markdown 与随附的估值假设文件 | [材料存储](../../src/foundation/filing-material/store.ts) · [报告存储](../../src/agents/research/store/publications.ts) |
| 实例内的 SQLite | 研究的运行状态、工作区和用量预留，或用户的消息、简报、规则和提醒冷却时间 | [研究实例](../../src/agents/research/agent.ts) · [用户实例](../../src/agents/user/chat/durable-agent.ts) |
| `LOADER`、`BROWSER`、`AI` | 分别运行隔离代码、渲染申报 PDF、转换网页。模型经单独的服务商配置调用 | [工作区](../../src/agents/research/tools/index.ts) · [PDF](../../src/foundation/filing-material/pdf-render.ts) · [网页](../../src/ai/web-search/research-search.ts) · [模型](../../src/ai/providers/index.ts) |

[服务商配置](../../src/ai/providers/types.ts) 支持 DeepSeek、OpenRouter 和 OpenAI 协议。研究使用已选技能的模型，个人助手分别读取 `user-chat-guard`、`user-chat` 和 `user-briefing` 的[配置](../../src/ai/config.ts)。这些是模型用途。它们和可以调用的业务工具分开注册。

[电话会采集](../../src/foundation/sec-filings/transcripts/library.ts) 可以使用 Alpha Vantage 和网页来源。[宏观采集](../../src/foundation/macro/collect.ts) 接入 FRED、美国财政部、纽约联储、OFR、CFTC、DefiLlama 和 Yahoo 等来源。Agent 读的是系统准备好的记录，数据时点以记录为准。

## ResearchAgent

[![从计划到发布，按技能查看可用的工具和资料](research-agent.excalidraw.svg)](research-agent.excalidraw.svg)

[每个实例](../../src/agents/research/binding.ts) 名为 `RESEARCH:{runId}`（私有深度研究使用 `INQUIRY:{id}`）。ResearchAgent 构建在 Agents、`@cloudflare/computer` 与 `@earendil-works/pi-durable`（`PiHarness`）之上，通过 `setState` 同步实时进度并支持管理员 `steer` 纠偏。启动时记录技能版本、准备资料，并在启用记忆的技能中按 `asOf` 时点载入公司历史研究记忆。长报告任务还会生成计划，失败时使用[预设问题](../../src/agents/research/planner.ts)。管理员可以先编辑并确认计划，等待确认的时间不计入执行预算。

运行时核心扩展包括：
- **只读子研究委派**：[子研究扩展](../../src/agents/research/runtime/subagent.ts) 注册 `delegate_research_subtask`，仅在公司业务与市场预期技能开放。子会话使用 `codemode-utils-readonly` 只读后端，只开放只读工作区工具、`web_search`/`web_fetch` 和只读 `exec`（仅含纯计算 `codemode:utils`），禁止修改工作区文件，最多执行 8 轮，经 `SubmissionSettled` 信号只向主会话返回精炼摘要。
- **Pi 原生 LLM 上下文压缩**：研究会话统一使用 `@earendil-works/pi-durable` 原生 `CompactionTask`（新闻调研关闭），并在 `beforeCompact` 记录压缩步骤事件；管理员 `steer` 纠偏指令持久保存在实例 SQLite 中并在 `beforeRequest` 持续提醒模型。
- **工具护栏与熔断**：[护栏扩展](../../src/agents/research/extensions/guardrails.ts) 在 `ToolTask` 前后拦截已停止任务，并在估值技能启用连续工具失败熔断（默认保留上一版报告）。
- **时点研究记忆**：[记忆模块](../../src/agents/research/runtime/memory.ts) 在 D1 `sec_cache` 维护公司级已核实来源、业务分类、待解问题与验证信号，按 `dataAsOf` 与 `knownAt` 严格截断至当前 `asOf` 后挂载至 `/workspace/in/memory.json`。
- **持久审查任务**：[审查任务](../../src/agents/research/runtime/review-tasks.ts) 实现 `BusinessReviewTask`（分批引文与反方审查）和 `ValuationReviewTask`，审查调用通过实例 SQLite 的 `research_review_accounting` 做幂等计量。

| 技能 | 自动检查时机 | 工作区只读输入（`/workspace/in`） | 按需延迟挂载（`/workspace/in/prior-filings/`） |
| --- | --- | --- | --- |
| [新闻调研 news](../../src/agents/research/skills/news/SKILL.md) | 持仓订阅源发现新报道，或后台单独手动调研。手动调研不推送 | 单条报道、公司网站、最近申报索引和原文片段（`news.json`）。自动调研还可对照近期公开事件摘要 | 按申报编号直接 `read`/`grep` 读取往期申报全文 |
| [公司业务 business](../../src/agents/research/skills/business/index.ts) | 财务数据发布、年报材料就绪或 `tree` 设置变化。需要已有可用财务报表 | 公司信息、财务 CSV、申报索引、近一年内最多两篇电话会与补充资料（`research_journal` 冻结快照） | 按申报编号直接 `read`/`grep` 读取历年 10-K/10-Q/20-F/8-K 全文与附注 |
| [公司估值 valuation](../company-valuation.md) | 管理员手动发布首版。自动复核需开启公司设置，可由业务与财报更新、重大披露或复核到期触发 | 四季财务、资本结构、冻结业务假设、财报分析、申报索引。不挂载行情及上版估值 | 按申报编号直接 `read`/`grep` 核对生成假设所用的数量原文 |
| [市场预期 expectations](../../src/agents/research/skills/expectations/index.ts) | 管理员手动按股票发起，无自动推送 | 行情、财务和资本结构线索、申报索引、上期研究信息 | 按申报编号直接 `read`/`grep` 读取历次申报原文 |
| [财报 earnings](../../src/agents/research/skills/earnings/index.ts) | 符合表单条件的材料就绪、电话会入库或 `filings` 设置变化。自动任务重新选取最近符合条件的申报 | 申报信息、最多 12 期财务 CSV、当期申报全文与表格、电话会全文和补充资料 | 按申报编号直接 `read`/`grep` 读取往期申报全文（最多近 6 期） |

公司估值主题键为 `valuation:{ticker}`。市场预期主题键为 `expectations:{ticker}`。业务主题键为 `business:{ticker}`。财报主题键为 `earnings:{ticker}:{accessionNumber}`，没有指定编号时使用 `latest`。存在申报索引不代表已经取得正文。所有只读输入文件均通过 `@cloudflare/computer` 原生 `PassthroughMount` 挂载在 `/workspace/in`（[输入挂载](../../src/agents/research/tools/input-mount.ts)），`/workspace/in/prior-filings/` 目录按需触发 [往期申报按需加载](../../src/agents/research/skills/prior-filings.ts) 并锁定精确 `MaterialRef` 与 `sec-<accession>-<docNumber>` 出处编号。

公司业务和财报两种技能共用[财务 CSV 转换](../../src/agents/research/skills/workspace-inputs.ts)。利润表取 `figures` 的营收、毛利、营业利润和净利润，按季度的 `scale` 还原为原币金额。现金流取同季度同币种的 `cashFlow`，不代入年初至今累计值。资本开支取投资现金流的 `capex` 分组并反转现金流符号，让支出为正。业务表中的 `cash` 和 `debt` 分别汇总资产与负债的对应分组，现金组可能包含短期投资。没有可用金额时留空，币种记录在 `currency` 列。

### 工具怎样拿到数据

ResearchAgent 全部 5 个研究技能统一使用纯 SDK 内置工具栈，不再在 `exec` 中注入宿主 I/O 桥接模块（已移除 `codemode:research`、`codemode:web`、`codemode:sec`、`codemode:business`）：

- **[工作区工具](../../src/agents/research/tools/registry.ts)（`@cloudflare/computer/tools/pi-ai`）**：`read`、`ls`、`find`、`grep` 允许并行只读访问 `/workspace/in` 和 `/workspace/out`；`write`、`edit`、`delete` 读写工作区草稿与输出；`exec` 依赖 `LOADER` 并在 `globalOutbound: null` 沙箱内仅暴露纯计算模块 `codemode:utils`。
- **[联网检索与网页抓取](../../src/ai/pi/web-sources.ts)（`agents/websearch/pi` 与 `agents/webfetch/pi`）**：技能启用联网且搜索上限大于零时，向模型直接注册 SDK 原生 `web_search` 与 `web_fetch` 工具。搜索走 DeepSeek Search（支持 `asOf` 截止与 `EXCLUDED_HOSTS` 过滤）；抓取优先走 SDK `createDirectWebFetch` + `env.AI.toMarkdown` 原生直读，必要时回退至 DeepSeek Fetch。已抓取正文按 `O(1)` 独立行持久化到实例 SQLite `research_web_pages` 并归档至 R2。

| 模块 / 工具来源 | 方法或工具 | 资源和条件 |
| --- | --- | --- |
| `@cloudflare/computer/tools/pi-ai` | `read`、`ls`、`find`、`grep`、`write`、`edit`、`delete`、`exec` | 虚拟工作区读写与搜索；`/workspace/in` 原生只读，`/workspace/in/prior-filings/` 按需加载 SEC 原文 |
| `codemode:utils`（`exec` 内唯一模块） | `parseCsvRows`、`parseCsv`、`round`、`safeDiv`、`pctChange`、`bpsDiff`、`cagr`、`reverseMultiple` | [本地 CSV 解析和财务计算](../../src/ai/computer/utils.ts)，不访问网络 |
| `agents/websearch/pi` + `agents/webfetch/pi` | `web_search`、`web_fetch` | 技能启用联网且搜索上限大于零时开放。DeepSeek Search + 直读优先/DeepSeek Fetch 回退，按网址哈希 `w<sha256[0:16]>` 归档 D1/R2 |
| `delegate_research_subtask` | 只读子研究委派 | 仅公司业务与市场预期技能开放，最多 8 轮，只返回精炼摘要 |

[默认配置](../../src/agents/research/store/skills.ts) 允许业务研究执行 20 分钟、800 万 Token、20 次搜索，财报研究执行 25 分钟、1,000 万 Token、12 次搜索。市场预期研究默认执行 20 分钟、800 万 Token、16 次搜索。公司估值默认 20 分钟、400 万 Token、关闭联网。新闻默认关闭深度推理，执行 90 秒、48,000 Token、3 次搜索和 3 次网页读取，最多 4 轮模型回复，研究轮单轮最多输出 2,400 Token，收尾轮关闭工具并预留至多 4,096 Token 合成结论，无额外计划或审稿轮次。实际任务采用 D1 中的技能版本和模型选择，可由后台调整。这些数值不代表线上实时设置或费用上限。

[用量控制](../../src/ai/pi/request-budget.ts) 在估值、新闻及个人助手的模型 HTTP 请求发出前预留额度；长报告技能（业务、财报、市场预期）改由 Pi 原生 `maxTurns` 与执行超时约束，并按真实结果实行 Fail-Closed 结算（仅在模型正常完成结算、草稿或结构化产物通过全部校验与审查后才允许发布）。运行列表里的 `tokensUsed` 不计缓存读取，不能直接用它判断还剩多少预算。

### 报告何时可见

[新闻调研](../../src/agents/research/skills/news/index.ts) 先[归并重复报道](../../src/agents/user/portfolio-risk/news-intake.ts)，以 `news:article:{urlHash}` 复用原调研。同一链接有实质更新时将内容版本纳入指纹，仅把上次已完成的自动调研摘要和阶段传给补查任务。手动任务单独使用 `manual:news:{ticker}:{urlHash}`。旧任务仅在标的和链接均匹配时复用。技能从模型最后一条回复取结构化结论，引用只绑定已读来源。[保存结果](../../src/agents/research/store/news.ts)时，在一次 D1 事务中写入 `research_news_results`、结束任务并为自动调研登记 `news.researched` 事件。事件只携带代码和研究任务 ID。个人数据留在用户侧，新闻不进入公开研报。

公司估值只读取 `/workspace/out/valuation.json`，正文由程序生成。其余报告技能的[执行器](../../src/agents/research/agent.ts)仅在 Pi 会话正常结算后读取 `/workspace/out/report.md`（文件为空时回退读取最后一条模型回复），异常中止、超时、报错或耗尽轮次一律按失败结束，不再误发草稿。两种来源都经过[同一校验](../../src/agents/research/reports/validate.ts)，包括最少 300 个字符、一级标题、代码围栏和危险标签或链接检查。这一步检查文档结构，不核实财务事实。

公司业务报告还要通过[行内引文核对](../../src/agents/research/skills/business/citations.ts)和[独立反方审查](../../src/agents/research/skills/business/review.ts)（由持久审查任务 `BusinessReviewTask` 统一调度）。只有正文中的引文全部指向本次已读取的申报、电话会、补充材料或已抓取网页，且反方审查核对上下文支持文中判断后才能发布。自定义指令也要经过这两项检查。只有[内置业务模板](../business-research.md)要求六个章节，并从最终稿提取 `valuation-drivers.json`。

[发布器](../../src/agents/research/store/publications.ts) 先把正文和随附的估值假设文件写入 R2，回读并核对内容，再用一个 D1 批次登记版本、更新当前版本指针并写入 `research.published`。审查或写入校验失败时，上一版报告保持可读。取消与失败分别记作 `cancelled` 和 `failed`。

## UserAgent

[![用户消息、主动事件、定时检查和工具权限](user-agent.excalidraw.svg)](user-agent.excalidraw.svg)

[账户接口](../../src/interface/http/profile-router.ts) 在 `account.businessview.info` 校验自建 Google OAuth 签发的会话 Cookie 或 Bearer JWT（[认证模块](../../src/foundation/auth/index.ts)），加载自选股并检查持仓权限。[实例名](../../src/agents/user/chat/binding.ts) 使用用户标识摘要的前 32 位。同一用户的聊天复用 `ROOT_SESSION`。

`POST /api/profile/v1/agent/messages` 发送消息。[金融范围检查](../../src/agents/user/chat/guard.ts) 先处理自由文本。只有已清洗的结构化附件且没有文字时可直接通过。越界请求会被拦截，检查服务故障时提示重试。通过的聊天请求排队执行，SSE 返回接收确认、工具进度、气泡、卡片和最终结果。客户端可用 `GET /api/profile/v1/agent/state` 补读历史。

iOS 在消息和历史请求的 `X-Spontra-Agent-Capabilities` 中声明 `progress_v1`。每次提问有独立的[进度记录](../../src/agents/user/chat/progress.ts)。SSE 的 `progress` 事件用 `operationId` 对应提问，只带阶段、标题和短标题。新版不下发临时正文、旧工具状态或历史步骤明细。未声明能力的客户端仍使用旧协议。

工具开始时，根据已校验的参数选择[操作名称](../../src/agents/user/chat/tool-progress.ts)。只有工具实际返回有效资料、下一轮上下文包含同一调用的结果、模型服务返回成功响应头后，才显示相应的分析主题。主题概括本轮输入，不能证明某个具体推断。Pi 实时流里的非空推理片段和正文分别触发思考和内容生成状态。进度不包含原文，不增加模型请求，也不写入会话。

私有深研沿用历史同步通道。单个待办返回正在执行的阶段，多个待办只显示数量。iOS 在前台聊天页有待办时每 8 秒同步，可能跳过较短的阶段。同步失败或超过 30 秒未刷新就清除旧阶段。

在聊天里直接说「客户回报率也看看」或「用美元吧」，UserAgent 会结合对话和进行中的研究主题判断该把要求交给谁。指向不明时先询问用户。iOS 收到上一条消息的送达确认后就发送下一条，独立问题在服务端排队，补充要求可以在原回答结束前生效。

[UserAgent](../../src/agents/user/chat/durable-agent.ts) 在金融检查后，按当前会话和[本人的委派记录](../../src/agents/user/chat/inquiry.ts)选择目标。当前回答通过 Pi 的 `steer` 接收要求，空闲时拒绝。委派的[私有研究](../../src/agents/research/inquiry/state.ts)按消息编号去重并持久保存要求，每条最多 2000 字，累计约 6000 字。后续检索决策、写稿和审阅均读取要求。写稿期间收到补充时须先修订，再审阅。进入终审或预算仅够收尾时停止接收。聊天不提供修改公共研究的权限。

启用 OpenAI 官方接口 `https://api.openai.com/v1` 并配置 `OPENAI_API_KEY` 或后台密钥后，主页聊天、金融范围检查和主动简报默认使用 `gpt-6-luna`。需要工具的对话和简报通过 Responses API 调用，默认推理强度为 `low`。金融检查通过 Chat Completions 请求 JSON，默认关闭推理。两种请求都设置 `store: false`。OpenAI 调用失败时不会把消息转发给其他供应商。

迁移 `0108` 只将匹配旧配置的三项恢复为跟随默认值。管理员仍可单独指定服务商、模型和推理强度。没有可用的官方 OpenAI 配置时沿用原有选路。研究技能、独立审查、持仓诊断和网页检索各自使用原配置。

若管理员仍指定免费版 Muse，且金融检查遇到 404 后改用官方 DeepSeek 通过，同一轮对话会跳过相同的失效模型。若只有对话返回 404，且还没有输出或调用工具，助手会用已配置的官方 DeepSeek 继续一次。两次调用共用原来的超时和用量上限，分别记录成功或失败。

| [工具](../../src/agents/user/chat/tools.ts) | 它能做什么 | 读取或修改什么 |
| --- | --- | --- |
| `read_company_research` | 查公司有哪些已发布研究和最新动态 | D1 中的财报、公司业务、公司估值、市场预期报告摘要与目录，以及 SEC 事件 |
| `read_sec_filing` | 列申报、按英文短语查原文或续读指定段落 | 按股票、表单和申报编号查 D1、R2，缺材料时尝试只读 SEC 主文件。原文和表格都按外部数据处理 |
| `read_research_report` | 按编号读短报告、长报告目录或某个章节。读取业务报告的「估值假设与验证信号」章节时可按页获取结构化假设 | 通过[报告服务](../../src/interface/services/research.ts) 读 D1 和 R2。私有报告用 `pr_` 编号读本人的摘要或单节证据 |
| `attach_report_card` | 在对话中附带跳转入口 | 报告、申报、公司动态、宏观或持仓的卡片 |
| `read_macro_monitor` | 读收益率曲线、风险信号、估值参数及历史序列 | [宏观数据快照](../../src/foundation/macro/reader.ts)，可附提醒卡片 |
| `get_portfolio_snapshot` | 查看持仓、敞口、压力测试和风险诊断 | 限持仓账户所有者，默认读取快照，可要求只读刷新 |
| `simulate_position_change` | 比较调仓前后的敞口和压力测试 | [模拟器](../../src/agents/user/chat/simulator.ts) 需要已授权且非空的快照，不提交订单 |
| `manage_risk_guardrails` | 列出、提议、应用或删除个人规则 | `propose` 只生成确认卡片，`apply` 和 `delete` 会写入个人实例的规则表 |
| `manage_scheduled_task` | 创建、查看、修改、暂停、恢复或取消定时检查 | 在本人的 UserAgent 保存条件、执行时间和最近结果，由后台回调执行 |
| `present_onboarding_choices` | 给出投资偏好选项 | 显示选择卡片 |
| `save_investment_profile` | 保存投资偏好 | 写入用户资料，更新汇报节奏 |
| `manage_watchlist` | 增删或列出自选股 | 读写本人的自选列表 |
| `prompt_brokerage_connection` | 提示绑定只读持仓 | 显示入口，不提交交易 |
| `web_search` | 检索公开财经信息 | 经 `agents/websearch/pi` 接入 DeepSeek Search，需要服务密钥，自动排除 SEC 域名与受限站点 |
| `web_fetch` | 获取公开网页正文（支持 `offset` 分页续读） | 经 `agents/webfetch/pi` 优先走原生直读（`env.AI.toMarkdown`），必要时回退 DeepSeek Fetch，网页内容按不可信外部资料隔离 |

[主动简报](../../src/agents/user/chat/events.ts) 覆盖以下来源：新研报与新申报（`research_published`、`filing_published`，按自选或授权持仓筛选，共享 `sec_activity` 解读）、[持仓新闻](../portfolio-snaptrade.md#持仓新闻)（`portfolio_news`，同一报道经 `news` 技能调研一次后，由 [UserAgent](../../src/agents/user/chat/news-impact.ts) 在单次无检索工具的简报模型请求中批量结合仓位与持有理由，晚到分析保留原消息 ID 与已读状态）、宏观变化（`macro_signal`、`macro_sync`，检查个人规则并支持宏观深度复核与影响卡片）、持仓预热与行情日历（`portfolio_sync`、`market_signals_batch`、`earnings_preview`、`option_expiry`，触发风控红线、技术信号、财报预告与期权到期提醒），以及个人定时任务与周期汇报（`runScheduledTask`、`scheduled_digest`）。满足设备设置与免打扰时段时，经 [APNs 推送](../../src/agents/user/chat/macro-push.ts) 发送不含私人持仓细节的公开摘要；券商断连只在侧边栏的持仓旁标记，不生成主动消息或简报。并非每个事件都调用模型。分发会限制订阅者数量，个人实例还会去重并限制提醒频率。

### 个人定时任务

登录后点击 iOS 主页顶栏的 **Spontra** 即可打开[任务列表](../../ios/SpontraApp/Views/HomeScheduledTasksView.swift)。正在跟踪的任务按下次执行时间排序，已暂停的任务单独列出。展开一项可查看时间、提醒条件和最近检查结果。如果有对应简报，可以直接打开最近的提醒。完成和取消的任务从列表移除，历史提醒仍可在首页对话中查看。

列表随 `agent/state` 同步，即使消息序号未变也会更新。下拉可手动刷新。读取失败时，客户端标注同一账号的上次同步结果。旧服务端没有任务字段时，仍可正常读取聊天与简报。

用户在聊天里说出关注对象、检查时间和希望收到提醒的条件。比如「每两小时查一次零售协会的新销售报告，有官方数据再提醒我」「每周一纽约时间上午九点告诉我最新的十年期美债收益率」「明天早上八点提醒我复核估值假设」。有结果时写入个人会话和未读简报。设备开启伴投提醒且处于免打扰时段之外时，系统还会尝试推送一条不含任务内容的通知。

用户可以直接说「改为每天下午三点查」「暂停这个任务」「不用再盯了」。发送 `查看定时任务` 能看到编号、下次时间和上次结果。指定编号的 `暂停任务 tsk_…`、`恢复任务 tsk_…`、`取消任务 tsk_…` 与列表命令在登录后的 UserAgent 内处理，不依赖对话模型。替换省略号为实际编号。取消后不再检查，历史消息保留。

| 任务来源 | 到点后执行的检查 | 发送条件及限制 |
| --- | --- | --- |
| 公开财经动态 `web` | 用公开关键词调用 DeepSeek 搜索，从有时间标记的结果中读取最多三篇正文，交给 `user-briefing` 判断是否有新事实 | 必须能在对应正文中找到引用。系统生成原始链接，并按网址、发布时间、引文和近期简报去重。检索覆盖有限，可能漏掉未标日期或未收录的公告。搜索、抓取和模型调用会计入用量 |
| 申报 `sec` | 通过已有 SEC 读取器核对公司和最新申报目录，检查受理时间与申报编号 | 跟踪建立任务后的 10-K、10-Q、8-K、20-F、40-F、6-K 及相应修订，可筛选表单。监测申报到达，不代表已读完正文 |
| 股价 `price` | 从 Yahoo Finance 读取美元常规交易时段报价，核对代码、币种和报价时间 | 按采样时点比较阈值，脱离区间后再次满足才重新提醒。行情可能延迟，轮询之间的短暂穿越可能遗漏 |
| 宏观指标 `macro` | 先用 `read_macro_monitor` 的 `catalog` 核对编号、单位和频率，再从 D1 读取已启用指标的值和观测日期 | 可按阈值提醒，也可跟踪新一期数据或修订。检查频率不会加快原始数据更新 |
| 投资提醒 `reminder` | 原样提醒用户安排的事项 | 只适用于明确的提醒请求，不查询信息 |

[金融范围检查](../../src/agents/user/chat/guard.ts)识别本轮任务意图，避免误加自选或委托一次性研究。变更需要当前聊天授权。工具回执来自实际保存的计划。定时执行器只接收任务配置与精简的比较记录，不能下单、读取私人持仓、修改偏好或再创建任务。公开资料不会进入长期模型会话。

- [时间规则](../../src/agents/user/chat/scheduled/plan.ts)支持指定一次、固定间隔和按本地日期每周选日，省略星期表示每天。默认沿用创建时的用户时区。跨夏令时时跳过不存在的本地时刻，重复时刻只执行一次。未指定频率的持续跟踪默认每小时，网页检查至少间隔 60 分钟，其余间隔任务至少 15 分钟。每人最多保留 10 个未结束任务，每 24 小时可新建 24 个。
- [任务存储](../../src/agents/user/chat/scheduled/store.ts)在用户自己的 SQLite 中按需建表。沿用 [Agents SDK 调度器](https://developers.cloudflare.com/agents/agent-class/schedule-tasks/)，不依赖全局十分钟定时任务、客户端轮询或新增 D1 迁移。`GET /api/profile/v1/agent/state` 返回 `scheduledTasks`，包括未结束的任务和最近完成的任务。已取消或已完成的任务记录在 30 天后清理。
- [执行检查](../../src/agents/user/chat/scheduled/check.ts)前后核对定时器编号。默认持续跟踪只在出现变化时通知，可要求每次汇报、首次命中即停或指定截止时间。遇到数据源错误，分别延迟 5 分钟、15 分钟重试，仍失败则暂停并说明。任务进度、简报和会话消息同一事务写入，推送失败不回滚。错过多次检查时只查当前情况。
- `npm run test:chat-research` 包含[定时任务验收](../../scripts/acceptance/scheduled-tasks.mjs)，在本地运行真实的 UserAgent 和定时器，远程模型及网页使用固定样本。加上 `-- --scheduled-calendar` 会再等到下一个完整分钟，核对实例从内存移除后的唤醒、报价检查、次日调度和取消。`npm run test:agents` 覆盖时间换算、故障重试、数据校验、撤销和并发去重。

### 聊天中的只读图表

[金融范围检查](../../src/agents/user/chat/guard.ts)判断请求是否属于金融主题、是否需要深研、是否适合配图。它不再根据业务场景指定控件。单个数字、定义、只要文字等请求省略图表。

[数值表](../../src/agents/user/chat/visual-tables.ts)和[工具数据](../../src/agents/user/chat/chart-data.ts)提供可核对的列、单位和行。模型从本轮有数据的候选项里选择零到两个互补组件，服务端按[只读目录](../../src/agents/user/chat/visual-spec.ts)校验，计算差值并绑定观测值。分次读取同一指标时，先按期间与单位对齐，再选择布局。利差、估值、调仓等比较使用各自的工具获取数据，共享同一套布局选择机制。

[消息适配](../../src/agents/user/chat/macro-impact.ts)核对授权和客户端能力。iOS 的新目录使用本地打包的 [shadcn/ui 与 A2UI React](../../ios/ChatVisuals/index.tsx)，旧记录仍支持 SwiftUI。详见[消息与组件约束](chat-visuals.md)和[本地验收说明](../../ios/README.md#只读图表的本地验收)。

### 私有深度研究

- [分流](../../src/agents/user/chat/guard.ts)使用既有金融检查模型。单个数字、定义、明确要求简答、组合操作或具体的报告追问保留普通问答。争议性行业判断和需要多期材料的公司分析可返回研究范围和简短问题。分流依据是核实问题所需的工作量。模型可能误判，不能保证每次相同。
- [受理](../../src/agents/user/chat/inquiry.ts)把用户摘要标识和消息编号映射到唯一的私有报告编号。每人最多同时两项。只传研究问题、范围、标识和资料截止时间，不传整段对话、用户资料或账户快照。聊天先结束本轮流式响应，用户可继续提问。
- [ResearchAgent](../../src/agents/research/inquiry/state.ts) 在独立的 `INQUIRY:{id}` 实例内处理一项委托。使用公司业务研究的模型配置、联网开关和预算。个人助手没有研究工作区的写入权限。
- [设计调查](../../src/agents/research/inquiry/investigate.ts)时，模型提出 2 至 4 种待验证解释、观察方法和推翻条件。最初可选择 1 至 6 家公司。观察结果返回后，模型最多再做四轮决策，自主决定换词、选其他公司、检索、打开线索、保留证据或结束调查。没有新增行动就收束。调查状态和已完成批次的证据保存在私有实例中，冷启动可从上个检查点继续。分流时会核对模型是否擅自加了用户未提到的年份。
- [证据工具](../../src/agents/research/inquiry/evidence.ts)每次公司查询同时检索申报和截至研究时点已入库、有可核验公开网址的最近两期电话会资料。电话会资料可能是第三方摘要。模型无法直接指定任意网页地址，只能用已检索到的线索编号打开正文。搜索摘要仅用于选择行动，不能充当原文。未标发布时间的网页标明采集时间，不能据此推断历史。关闭联网时，既有申报和电话会路径仍可用，报告注明缺口。
- 单次最多九次公司查询、八次检索、十次网页读取、84 处原文，写作阶段最多 42 处。实际联网次数还受技能配置限制。模型上下文会压缩旧的未选证据，写作时再取回入选原文。研究实例每次模型调用前在本地 SQLite 预留用量，最多 11 次模型请求，超过八分钟不再交付。公共用量账本 `ai_usage` 记录模型和网页请求。搜索和读取不折算成模型 token。
- [情景测算](../../src/agents/research/inquiry/impact.ts)要求指出经营主体、影响渠道、计量单位、基准和压力输入。模型选择经营指标与四则运算表达式，服务端检查输入数字能否在所引片段中定位，标出假设，计算两种情景和差值。数字出现不等于语义正确，公式的单位、条件和适用对象由[独立审查](../../src/agents/research/inquiry/analyze.ts)再核对。没有可靠业务基数时，允许明确标为假设的归一化例子。市场报价本身不能作为经营测算的终点。
- 行业判断需要不同 SEC 发行人的正文，单公司研究须引用研究对象自己的申报。模型先写稿，引用、公式和结构通过检查后才进入独立审阅。审阅需覆盖标题与摘要、每项发现、反证、情景测算和后续信号，缺少任一项不能交付。最多三次写作尝试、两次审阅。审查有实质性异议时要求修订，未通过时不发报告卡片。
- [申报查询](../../src/foundation/filing-material/query.ts)优先使用准备好的材料。无相符索引时可从 SEC 目录查公司和最近申报。没有材料快照时对首份申报尝试财务归档或 [EDGAR 主文件](../../src/foundation/filing-material/on-demand.ts)。在线路径只读主 HTML，限制 4 MiB，不启动材料准备或公开发布。缺少材料、仅读取主文件、未命中或访问受限都会明确说明。已有索引可能滞后，研究范围不涵盖全部申报。
- [会话存储](../../src/agents/user/chat/research-context.ts)对公司研究、申报及网页工具仅持久化收据。当轮模型可用原文，下一轮须按需再查。长期会话保留用户对话、偏好、简报和入口。个人研究完成时，下次读取状态或发送消息会取回简报及卡片。只取回一次，旧客户端仅显示简报。
- [账户接口](../../src/interface/http/profile-router.ts)的 `GET /api/profile/v1/agent/research/{id}` 在账户身份验证和报告所有者校验后返回私有内容。报告不会加入公开研报、发布事件或订阅推送。iOS [详情页](../../ios/SpontraApp/Views/PrivateResearchView.swift) 按需载入，每项可展开申报、电话会资料或公开网页的原文并前往来源。测算可展开查看公式、变量和假设。
- 本地执行 `npm run test:chat-research` 使用临时数据库、两类真实 Agent 和模拟模型，核对分流、续读、引用、重放、权限、跨轮上下文和公开研报隔离。脚本的 `--live` 为另行选择的付费模式，需要本地 SEC 测试材料、电话会材料、OpenRouter 凭据和搜索服务。参见[私有研究验收说明](../inquiry-evaluation.md)。

## 更新图和代码

三张 `.excalidraw.svg` 可以直接浏览，也可以用 Excalidraw 作为场景打开。编辑后导出 SVG 时保留场景数据，覆盖同名文件。

- 修改工具、技能或 Worker 绑定后，运行 `npm run check:architecture`，再检查图中的箭头、权限说明和数据来源。检查会比对绑定、工具名、技能中的导入示例与打包后的提示词。图中的箭头和说明仍需人工核对。
- 修改[系统提示](../../src/agents/research/prompts/system.md)、技能说明或计算函数后，运行 `npm run prepare:assets`。它会生成 `prompts-source.ts` 和 `utils-source.ts`。已有的 D1 自定义技能版本仍由后台管理。
- 修改 [Worker 配置](../../wrangler.jsonc) 后，运行 `npx wrangler types --config=wrangler.jsonc` 更新 [Worker 类型](../../worker-configuration.d.ts)。D1 和 Durable Object 的历史迁移只能追加。
- 运行 `npm run check` 和 `npm run lint` 验证代码。项目将研究、个人助手和数据层的依赖方向写入了[边界检查](../../scripts/checks/check-analysis-boundary.ts)。
