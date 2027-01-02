# Spontra

Spontra 把上市公司的公开资料整理成中文研究报告。登录后，用户还可以结合自选股、宏观数据和获授权的只读持仓提问。

[系统总图](#系统总图) · [研究助手](#研究助手) · [个人助手](#个人助手) · [工具和数据来源](docs/architecture/README.md) · [本地验证](#本地验证)

## 系统总图

**看一份新财报怎么走。** 双频定时任务每 2 分钟将 SEC 新申报写入 `sec_activity`，每 10 分钟执行归档、估值刷新、持仓新闻与信号分发。队列对申报做初筛与专项复核并准备材料，研究助手写出并审查报告，系统校验并发布。个人助手收到发布事件或主动信号后，给关注或持有这家公司的订阅者生成简报与推送。

[![Spontra 系统架构。双频 Cron 与队列驱动 SEC 初筛复核及自动研究，报告经 R2 和 D1 发布，iOS 可直接阅读。UserAgent 通过已发布事件协作并委派 INQUIRY 私有深研。](docs/architecture/overview.excalidraw.svg)](docs/architecture/overview.excalidraw.svg)

[Worker 入口](src/index.ts) 导出两类有独立存储的 Durable Object。[请求、定时任务和队列](src/worker.ts) 在同一个 Worker 中处理。两类 Agent 各有多个实例，分别按研究任务和用户划分。

| 从哪里开始 | 代码入口 | 职责 |
| --- | --- | --- |
| 管理后台 | [Web](web/admin/business-view-admin.tsx) · [网关](src/api/admin/gateway.ts) | 发起研究、确认计划、维护公司数据和模型设置 |
| iOS | [客户端](ios/README.md) · [公开 API](src/interface/http/public-gateway.ts) · [账户 API](src/interface/http/profile-router.ts) | 查报告与公司动态，登录后使用个人会话和持仓功能 |
| 定时任务与队列 | [发现申报](src/pipeline/discovery.ts) · [初筛复核](src/pipeline/sec-activity.ts) · [事件订阅](src/pipeline/registry.ts) · [消费者](src/pipeline/consumer.ts) | 每 2 分钟检查 SEC 新申报入 `sec_activity`，每 10 分钟调度归档、估值日频、持仓新闻与主动信号 |
| 数据与模型 | [数据源](src/foundation) · [模型路由](src/ai/providers/index.ts) · [绑定配置](wrangler.jsonc) | 管理 SEC、财务、宏观、券商数据，以及模型、队列和存储连接 |

## 研究助手

**ResearchAgent 每次负责一项研究。** [公司业务分析](docs/business-research.md)、[独立估值](docs/company-valuation.md)和[市场预期研究](docs/market-expectations.md)按公司组织，财报分析还要区分每一份申报的编号。[新闻调研](src/agents/research/skills/news/SKILL.md)按标的和报道链接复用简短结论，优先查公司原始披露。研究工作区接收公司材料，不接入个人会话或持仓工具。

公司业务研究通过通用的 `codemode:web` 搜索和阅读网页，专用模块 `codemode:business` 只提供 `collectEvidence` 来定位原句。发布前，ResearchAgent 会另发一次或多次独立审查请求，核对证据是否支持最终稿中的判断。审查未通过时，读者仍能看到上一版报告。

[![ResearchAgent 基于 Agents、Computer 与 pi-durable 的执行生命周期、八个工作区工具、只读子研究 delegate_research_subtask、五个模块、扩展护栏与公开/非公开产出路径。](docs/architecture/research-agent.excalidraw.svg)](docs/architecture/research-agent.excalidraw.svg)

公司估值技能只提交经营假设。后台程序计算未来五年三种情景，独立审查通过才发布。每日收盘比较与模型研究分别更新。[方法、更新和本地验收](docs/company-valuation.md)

[启动任务](src/agents/research/binding.ts) → [准备资料与执行研究](src/agents/research/agent.ts) → [校验报告](src/agents/research/reports/validate.ts) → [发布新版本](src/agents/research/store/publications.ts)

## 个人助手

**UserAgent 为每位用户保留一个长期会话。** 它按需查询研报、SEC 申报和原文段落。复杂的行业判断或公司分析由单独的 ResearchAgent 实例完成。研究助手先提出可被证伪的解释，按需查阅申报、电话会和公开网页，补查矛盾后测算经营影响。聊天先返回受理消息，研究完成后显示简报和个人报告入口。详细材料留在私有研究实例中。它可以保存个人风控规则，调仓工具只在快照上模拟，不能向券商下单。持仓所有者可以在后台开启[持仓新闻](docs/portfolio-snaptrade.md#持仓新闻)。个人助手在发送前重新核对持仓，把重要动态和个人仓位、持有理由放在同一份简报中。仅有媒体报道时会标明尚待官方确认。

首次打开 iOS 应用时，在欢迎页使用 Google 登录即可进入对话。已有登录会话的用户直接进入对话。登录后可通过侧边栏的自选股加号或 ⌘K 查找公司研究。退出登录后会回到欢迎页。

发出问题后，顶部的半透明按钮向右展开，显示当前操作。以对比两家公司的毛利率为例，查询时显示「正在查询多家财务数据」。两家公司都有读数，且模型服务已接收带这些读数的请求，才显示「正在对比毛利率」。只有观察到模型发出有效推理片段时才可能显示「正在思考」，推理原文不会发给客户端。空间不足时改用短标题，结束后收回到图标。聊天列表只显示已确认的正文和卡片。

用户可以直接说「每小时帮我检查这家公司的新 8-K，有了再通知我」。确认公司后，助手会返回任务编号和下次检查时间。即使退出聊天，[定时任务](docs/architecture/README.md#个人定时任务)也会继续运行。点首页顶部的 **Spontra 图标** 查看正在跟踪和已暂停的任务。提醒会显示在首页对话里。点对话页右上角的头像，在「投资风格」中写下投资偏好和风控红线。

[![UserAgent 的消息检查、实时纠偏与 INQUIRY 委派、SSE 与 A2UI 只读图表、15 个工具、主动事件与 APNs 推送以及各用户独立的存储。](docs/architecture/user-agent.excalidraw.svg)](docs/architecture/user-agent.excalidraw.svg)

[私有深度研究](docs/architecture/README.md#私有深度研究) · [消息入口](src/interface/http/profile-router.ts) → [个人会话](src/agents/user/chat/durable-agent.ts) → [工具清单](src/agents/user/chat/tools.ts) · [主动简报](src/agents/user/chat/events.ts) · [持仓接入](docs/portfolio-snaptrade.md)

## Codex Cloud 初始化

在仓库根目录运行 `npm run setup:cloud`。仓库的 [安装配置](.agents/environment.json) 使用同一条命令。若在 Codex Cloud 环境编辑器中单独设置了 Install script，请在该命令合入后也使用它。后台同步代码可能不会重新执行安装脚本，更新分支后可以再次运行此命令。

首次运行按锁文件安装依赖。再次运行时，脚本核对 Node、npm、系统平台、依赖清单、锁文件和已安装的直接依赖。通过后跳过重装。每次都会构建网页、检查 iOS 离线聊天资源，并用 Wrangler 补齐本地 D1 迁移。已有数据库会保留，不连接生产数据库。完成后用 `npm run dev` 启动本地服务。

如依赖文件损坏，运行 `npm run setup:cloud -- --reinstall` 强制重装。完整测试仍按下方步骤单独执行。

## Cloudflare 自动部署

`spontra-analysis` 监听 `main`。普通推送如果只改了 `docs/`、README、AGENTS、iOS、测试或基准数据等[排除项](docs/cloudflare-build-paths.json)，Workers Builds 会跳过整次构建，包括 `npm run check`。只要同时改了一个未排除的文件，就照常检查，通过后部署。研究助手的提示词和技能 Markdown 会打包进 Worker，需要正常部署。

过滤规则保存在 Cloudflare 的 **Settings → Build → Build watch paths**。仓库中的 JSON 用于记录和回归测试，修改后需运行 `npm run check:guards` 并同步到 Cloudflare。空推送、单次推送达到 20 个提交或 3000 个文件时，[Cloudflare 会跳过路径过滤](https://developers.cloudflare.com/workers/ci-cd/builds/build-watch-paths/)。

## 本地验证

使用 Node.js 22.13 或以上版本。以下命令在仓库根目录运行，不发布到生产环境。

```sh
npm ci
npm run check
npm run lint
```

单独运行 `npm run check:architecture` 可核对图中的 Agent、工具和资源绑定。[维护说明](docs/architecture/README.md#更新图和代码) 包含图的编辑方法和验证范围。iOS 构建步骤见 [iOS 说明](ios/README.md)。
