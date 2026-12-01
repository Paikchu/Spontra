<div align="center">

# ⚡ SPONTRA

**构建一支能够自主进化的投研与资产管理智能体团队——自己复盘、历史回测、全天候风控、前瞻推演。**

[![Runtime](https://img.shields.io/badge/Runtime-Cloudflare_Workers-F38020?style=flat-square&logo=cloudflare&logoColor=white)](wrangler.jsonc)
[![Node](https://img.shields.io/badge/Node-%3E%3D22.13-339933?style=flat-square&logo=nodedotjs&logoColor=white)](package.json)
[![Architecture](https://img.shields.io/badge/Architecture-Single_Worker_%2B_DO-0A0A0A?style=flat-square)](src/worker.ts)
[![iOS Client](https://img.shields.io/badge/iOS-SpontraApp-1D1D1F?style=flat-square&logo=apple&logoColor=white)](https://github.com/Paikchu/SpontraApp)

</div>

---

## 🧭 愿景：AI-Native 投研与资管智能体团队

Spontra 不止于财报摘要或静态指标看板，我们的目标是打造一支协同作战的 **Agent Fleet**：

> **从投资组合敞口、风险情景与保证金管理，到核心研究成果、财务模型与 AI 推演情景；再到持续监控潜在的优质标的、协助寻找最优期权表达方式并测算执行成本，乃至税务追踪、核对交易差错（Trade Breaks）等等。**

- **前瞻推演（Forward Simulation）**：以 Discovery Agent 为核心，从原始披露与市场信号出发，自主提出假设、推演多维情景与隐含预期，提前捕捉非共识机会与潜在拐点。
- **全天候风控（24/7 Risk Control）**：将组合敞口、相关性冲击、极端回撤压力测试、保证金安全边际与执行成本测算纳入同一套智能体闭环，让每一次研究判断都带风险边界。
- **历史回测与自我复盘（Backtest & Self-Postmortem）**：Agent 对历史判断、财务假设与交易表达进行回测验证，自动比对「当时预测 vs 实际演化」，沉淀失误归因与胜率校准，不靠人催、自己复盘。
- **自主进化（Autonomous Evolution）**：开发与投研能力均由 Agent 知识驱动——结合自我复盘结论，持续从前沿网络获取最新金融工程、AI Harness 与市场认知，自主迭代策略逻辑与分析框架。

```mermaid
flowchart LR
    Sim["🔭 前瞻推演<br/>情景假设与期权表达"] --> Risk["🛡️ 全天候风控<br/>敞口 / 保证金 / 压力测试"]
    Risk --> Track["📡 实盘跟踪与核对<br/>新披露 / 税务 / Trade Breaks"]
    Track --> Review["🪞 自我复盘与回测<br/>预测 vs 现实 / 归因校准"]
    Review -->|"吸收前沿知识 · 修正模型"| Evolve["🧬 自主进化<br/>迭代研究框架与 Harness"]
    Evolve --> Sim
```

---

## 🛸 智能体协作矩阵（Target Capabilities & Current Core）

| 战线 | 智能体能力域 | 解决的核心问题 | 当前仓库落点 |
| :--- | :--- | :--- | :--- |
| **深度投研** | **财报研究 & 宏观/行业/资金面调研** | 从 SEC 原始披露（含 8-K/Form 4）、电话会与宏观/行业/跨资产资金面信号中自主发现异动，输出可溯源的 Live Report | [`company/earnings`](src/agents/company/earnings/) · [`market/macro`](src/agents/market/macro/) · [`market/industry`](src/agents/market/industry/) · [`market/capital-flow`](src/agents/market/capital-flow/) · [`filing-material`](src/foundation/filing-material/) |
| **商业解构** | **公司业务产品分析 Agent** | 拆解业务树、收入结构、同行分类标签与业务产品解读，并结合 [`financials`](src/foundation/financials/) 三表底座 | [`company/business`](src/agents/company/business/) · [`financials`](src/foundation/financials/) |
| **前瞻推演** | **估值分析 Agent & 催化剂规划** | 构建动态假设树、估值隐含预期、卖方盈利预期差与多情景前瞻推演；[`company/events`](src/agents/company/events/) 聚焦非 SEC 外部新闻与催化剂（骨架就位） | [`company/valuation`](src/agents/company/valuation/) · [`company/events`](src/agents/company/events/) · [`ai/`](src/ai/) |
| **择时与表达** | **技术面分析 & 期权分析 Agent** | 结合多周期量价结构与期权链隐含预期/Gamma 墙寻找波段买卖点、最优工具表达并测算执行成本（骨架就位） | [`company/technicals`](src/agents/company/technicals/) · [`company/options`](src/agents/company/options/) |
| **用户专属** | **仓位风控 & 对话 Agent** | 按用户隔离的组合敞口风控、保证金管理与投研交互对话（骨架就位，待接入用户态上下文） | [`user/portfolio-risk`](src/agents/user/portfolio-risk/) · [`user/chat`](src/agents/user/chat/) |
| **复盘进化** | **RSI 自我进化 Agent** | 评估报告质量、回测归因并汇总负反馈，驱动分析框架与 Harness 持续自我迭代（骨架就位） | [`rsi/evolution`](src/agents/rsi/evolution/) |

---

## 🧠 核心交互与研发范式

### 1. Discovery-Driven：让发现驱动研究，而非模板填空
Agent 在 Harness 内自主完成工具调用与推理循环，不用死板的固定 Workflow 限制调查路径：
1. **建立图景** — 梳理商业模式、关键经营变量与可用数据源
2. **捕获异常** — 识别跨期口径变化、经营现实与财务数据的背离
3. **深入求证** — 调取原文、交叉计算、检索外部信息并主动寻找反证
4. **持续演进** — 新披露或追问到来时，沿已有证据链修订结论并记录判断变化

### 2. 固定 Sider + Agent 渲染的研究舞台
- **Sider（固定代码）**：统一交互入口，承载标的切换、研究指令、追问、材料补充与任务进度。
- **Stage（Agent 渲染）**：页面其余舞台空间完全交由 Agent 通过 Harness 动态组织组件分布、图表叙事与阅读动线，承载可核验、可接续的 **Live Report**。

---

## 🏗️ 系统架构：单 Worker 引擎（`spontra-analysis`）

整个仓库只构建与部署 **1 个 Cloudflare Worker（`spontra-analysis`）**，由 [`wrangler.jsonc`](wrangler.jsonc) 统一托管 API、Cron 发现、Queues 异步流水线、`TaskRunner` Durable Object 及静态资源。iOS 客户端在 [SpontraApp](https://github.com/Paikchu/SpontraApp) 独立维护。

```mermaid
flowchart LR
    iOS["SpontraApp (iOS)"] -->|"REST + Edge Cache"| Interface["src/interface (/api/business/v1/* + /api/profile/v1/*)"]
    Admin["Admin SPA"] -->|"Cloudflare Access JWT"| AdminAPI["Admin API (/api/admin/*)"]

    subgraph Worker["Cloudflare Worker: spontra-analysis"]
        Interface
        AdminAPI
        Pipeline["Event Pipeline (Cron */10 + Queues + translation/)"]
        DO["TaskRunner Durable Object (Pi Runtime)"]
        Agents["Agent Team: market -> company -> user -> rsi (12 Agents)"]
        Foundation["Foundation Primitives (sec-archive / filing-material / financials / publishing)"]
    end

    Interface --> Agents
    Interface --> Foundation
    Pipeline --> DO
    DO --> Agents
    Agents --> Foundation
    Foundation --> D1[("D1 Database")]
    Foundation --> R2[("R2 Filings Bucket")]
    Foundation -.->|"sec-archive only"| EDGAR["SEC EDGAR"]
```

### 4 层 12-Agent 智能体矩阵

| 层级 | Agent ID | 中文角色 | 对应界面 / 用途 | 状态 | 路径 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Market** | `market/macro` | 宏观分析 Agent | iOS 宏观 Tab | `active` | [`src/agents/market/macro/`](src/agents/market/macro/) |
| **Market** | `market/industry` | 行业调研 Agent | iOS 行业 Tab | `active` | [`src/agents/market/industry/`](src/agents/market/industry/) |
| **Market** | `market/capital-flow` | 资金面 Agent | iOS 资金面 Tab | `active` | [`src/agents/market/capital-flow/`](src/agents/market/capital-flow/) |
| **Company** | `company/earnings` | 财报研究 Agent | iOS 财报分析/动态 Tab（含全量 SEC 披露、8-K / Form 4 事件） | `active` | [`src/agents/company/earnings/`](src/agents/company/earnings/) |
| **Company** | `company/business` | 公司业务产品分析 Agent | iOS 业务 Tab | `active` | [`src/agents/company/business/`](src/agents/company/business/) |
| **Company** | `company/valuation` | 估值分析 Agent | iOS 估值 Tab | `active` | [`src/agents/company/valuation/`](src/agents/company/valuation/) |
| **Company** | `company/events` | 事件 Agent | 非 SEC 外部新闻、官网/社交动态与催化剂 | `planned` | [`src/agents/company/events/`](src/agents/company/events/) |
| **Company** | `company/technicals` | 技术面分析 Agent | iOS 估值/交易视图叠加层 & 技术面（量价支撑阻力、趋势、波段 R:R） | `planned` | [`src/agents/company/technicals/`](src/agents/company/technicals/) |
| **Company** | `company/options` | 期权分析 Agent | iOS 估值/交易视图叠加层 & 期权结构（隐含波动带、GEX、策略表达） | `planned` | [`src/agents/company/options/`](src/agents/company/options/) |
| **User** | `user/portfolio-risk` | 仓位风控 Agent | 组合敞口与保证金风险（每用户隔离） | `planned` | [`src/agents/user/portfolio-risk/`](src/agents/user/portfolio-risk/) |
| **User** | `user/chat` | 对话 Agent | 用户个性化投研对话与舞台编排（每用户隔离） | `planned` | [`src/agents/user/chat/`](src/agents/user/chat/) |
| **RSI** | `rsi/evolution` | RSI 进化 Agent | 报告质量评估、回测归因与 Harness 自主进化 | `planned` | [`src/agents/rsi/evolution/`](src/agents/rsi/evolution/) |

#### 各智能体职责详述

1. **Market 层（市场与跨资产底座，无公司级反向依赖）**
   - **`market/macro`（宏观分析 Agent）**：追踪增长、通胀、利率曲线、信用利差、汇率、能源与政策变量；经双路 Pi 调研与独立反证审查后自动发布可被下游冻结引用的宏观声明（`PublicReportVersion`），并在版本更新时触发下游行业与公司依赖失效。
   - **`market/industry`（行业调研 Agent）**：研究行业供需、产能周期、单位经济、资本开支与融资约束；支持基于最新宏观声明做增量 Enrichment，并维护 `tag-exposure` 公司业务标签暴露映射（`CompanyResearchExposure`），发布可冻结行业结论（`FrozenCompanyResearch`）。
   - **`market/capital-flow`（资金面 Agent）**：跟踪六维跨资产资金面与流动性账本——美元流动性管道（Net Liquidity / TGA / ON RRP / SOFR）、对冲基金杠杆与仓位、美股板块轮动、大宗商品、加密流动性以及企业资本配置与跨境资金流；经独立反证审查与确定性 Stage 编译器自动发布 `CompiledCapitalFlowStageResponse` 供 iOS 资金面舞台与下游公司决策消费。

2. **Company 层（公司深度投研、定锚与择时表达）**
   - **`company/earnings`（财报研究 Agent）**：统一负责全量 SEC 披露（10-Q/10-K/20-F、8-K/6-K、Form 4、增发与代理文件）与电话会纪要；通过 `topic-router` 归并 Living Topic（`earnings:*` / `event:*`），抽取跨期记忆与结构化账本，经语义审计与多视口视觉 QA 发布可追溯 Live Report 与事件轨（`EventsPublication`）。
   - **`company/business`（公司业务产品分析 Agent）**：基于 `company/earnings` 跨期记忆、三表分部数据与网页存证调研，构建公司业务树（`BusinessTree`）、产品拆解（`BusinessExplainer`）、同业标签配对（`BusinessTagsView`）与买方商业利益地图（`BusinessMapDocument`，含分部 EBIT/OPM 利润池与敏感度）。
   - **`company/valuation`（估值分析 Agent）**：专注「慢变量」基本面内在价值定锚——整合公司财务、业务地图、宏观/行业/资金面约束及管理层目标与卖方盈利预期差，经四阶段 Pi 配方、确定性估值计算器与红队反证输出五维评分、情景估值带（Bear/Base/Management/Bull）与价格指引（`ValuationResponse`）；保持价格独立性，不反向依赖短期量价或期权结构。
   - **`company/events`（事件 Agent · `planned`）**：与全权负责 SEC 披露的 `company/earnings` 明确解耦，专注非 SEC 外部实时情报（美股新闻流、公司官网、X 平台动态、产品发布、监管与供应链突发催化）；基于 Novelty 去重与权威度分级，结合估值/业务上下文生成二阶传导归因与主动推送快讯（`CompanyEventsFeedResponse`）。
   - **`company/technicals`（技术面分析 Agent · `planned`）**：专注「快变量」择时与波段点位——消费日线/小时线 OHLCV 与成交量结构，通过确定性量化引擎计算趋势状态、支撑/阻力位、VWAP/均线与量价背离，并结合 `company/valuation` 估值带、`company/events` 催化窗口与 `market/capital-flow` 流动性输出波段买卖区间、止损/止盈与盈亏比（`TechnicalAnalysisSnapshot`）。
   - **`company/options`（期权分析 Agent · `planned`）**：专注「市场实时隐含预期与工具表达」——基于期权链确定性计算 7D/30D/财报日隐含波动带（Expected Move ±1σ）、IV Rank、25-Delta Skew、期限结构与做市商 Gamma 结构（GEX / Zero-Gamma Flip / Put-Call Wall），结合估值安全边际、技术关键位与事件窗口推荐最优正股/期权策略（如分批正股、Cash-Secured Put、Vertical Spread、Collar）并测算执行成本（`OptionsAnalysisSnapshot`）。

3. **User 层（按用户 `cloudflare_access_jwt_sub` 严格隔离）**
   - **`user/portfolio-risk`（仓位风控 Agent · `planned`）**：消费个人持仓与全套 Market/Company 分析（含估值安全边际、事件催化、技术关键位与期权 IV/Greeks），运行组合净/总敞口、行业与因子暴露、极端回撤压力测试、保证金安全边际（Margin Buffer）及交易差错/税务核对（`PortfolioRiskSnapshot`）。
   - **`user/chat`（对话 Agent · `planned`）**：每用户独有的研究助手与舞台编排器——配合固定 Sider 交互承接用户追问，按权限检索并汇总 Market/Company/Portfolio-Risk 证据链生成带精确引用的回答（`UserChatTurnResponse`），并通过 `StageRenderDirective` 驱动前端 Stage 动态组合图表与研究视图。

4. **RSI 层（系统全局复盘与自主进化）**
   - **`rsi/evolution`（RSI 进化 Agent · `planned`）**：对各业务 Agent 产物执行 AI 金融分析师质检评分（含 `filing-analysis` 评测与负反馈汇总，按规范豁免 `business-map`），并对历史预测进行回测归因——将「基本面估值判断偏差」「事件归因偏差」「技术择时偏差」与「期权结构表达偏差」独立拆解，生成可审计的 Harness 与策略升级提案（`ReportQualityEvaluation` / `HarnessEvolutionProposal`）。

### 核心模块职责

| 模块 | 职责 | 路径 |
| :--- | :--- | :--- |
| **Worker 入口** | 请求分发、Cron 定时发现（`*/10`）、Queues 消费、`TaskRunner` DO | [`src/index.ts`](src/index.ts) · [`src/worker.ts`](src/worker.ts) |
| **统一对外接口层** | 面向 iOS 的 `/api/business/v1/*`、`/api/profile/v1/*`、`MapReads`（`/api/v1/*`）与签名预览，直连进程内读服务 | [`src/interface/`](src/interface/) |
| **运维后台 API** | `/api/admin/*` 接口与 Cloudflare Access JWT 鉴权 | [`src/api/admin/`](src/api/admin/) |
| **事件流水线** | 事件路由、任务注册表、防抖沉降与自动中文翻译（`translation/`） | [`src/pipeline/`](src/pipeline/) |
| **智能体团队** | 4 层 12 个分析与进化 Agent（含公共注册表与 manifest / reader / index 出口） | [`src/agents/`](src/agents/) |
| **基础设施底座** | `sec-archive` · `filing-material` · `financials` · `publishing` · `storage` · `policy` · `auth` | [`src/foundation/`](src/foundation/) |
| **AI 与 Agent 底座** | Pi 运行时、`TaskRunner` DO、工具循环、网页搜索、独立评审 | [`src/ai/`](src/ai/) |
| **内部前端资产** | 运维后台 SPA（`web/admin`）、签名预览壳（`web/preview`）、公共页（`web/public/spontra-ios`） | [`web/`](web/) |
| **迁移与校验脚本** | D1 迁移 SQL、Agent 分层与前后端边界 / i18n / issuer / 迁移检查与验收脚本 | [`migrations/`](migrations/) · [`scripts/`](scripts/) |

### 架构边界与数据约束

- **数据隔离**：D1 `earning-report-analysis-sec-web` 与 R2 `earning-report-analysis-sec-filings` 由 `spontra-analysis` 独占。
- **数据源单一入口**：[`src/foundation/sec-archive/`](src/foundation/sec-archive/) 是唯一允许访问 EDGAR 的模块；其余模块仅从 D1/R2 归档读取。
- **Agent 团队与前后端强边界**：[`scripts/checks/check-analysis-boundary.ts`](scripts/checks/check-analysis-boundary.ts) 校验 `src/foundation/` 零向上依赖、Agent 分层序（`market -> company -> user -> rsi`）、跨 Agent 值导入仅走公共出口、`src/interface/` 边界及 `src/` 与 `web/` 隔离。
- **平滑过渡入口**：`spontra-analysis` 保留 `MapReads` 与 `AdminGateway` 具名入口以兼容存量 Service Binding。

---

## 📁 目录结构

```text
wrangler.jsonc               唯一的 Cloudflare Worker 配置（spontra-analysis）
vite.config.ts               统一构建 web/admin、web/preview、web/artifact-frame 到 dist/
migrations/                  D1 数据库迁移 SQL（按序号追加）
src/
  interface/                 统一对外接口层（/api/business/v1/*、/api/profile/v1/*、MapReads、preview）
  api/admin/                 运维后台 API 与 Cloudflare Access 校验
  agents/                    4 层智能体团队（company / market / user / rsi + registry.ts）
  foundation/                共享非 Agent 底座（sec-archive / filing-material / financials / publishing / policy / storage / auth）
  pipeline/                  事件驱动调度（registry / router / consumer / discovery / translation）
  ai/                        Pi 运行时、TaskRunner DO、工具与模型调用底座
  lib/                       无业务耦合的通用工具与基础类型
web/
  admin/                     运维后台 React SPA
  preview/                   签名报告预览壳与沙箱 iframe（/artifact-frame）
  shared/                    后台与预览共用的 UI、i18n、样式与字体
  public/                    静态资产（spontra-ios 隐私支持页、theme.js、_headers）
scripts/
  checks/                    构建与 CI 校验（边界、i18n、issuer 字面量、D1 迁移、PDF.js 准备）
  acceptance/                SEC 材料与报告验收脚本
docs/                        架构说明、设计文档与运维指引
```

---

## 🚀 本地开发与发布

需要 **Node.js >= 22.13.0**。环境变量模板见 [`.dev.vars.example`](.dev.vars.example)（真实 `.dev.vars*` 仅保留在本地）。

```bash
npm ci
npm run build        # 构建 web/ 到 dist/ 并准备 PDF.js 静态资产
npm run dev          # 启动本地单 Worker（wrangler dev --config wrangler.jsonc）
npm run dev:web      # 启动 Vite 前端开发服务（127.0.0.1:4190，/api 代理到 127.0.0.1:8787）
```

### 全量检查

```bash
npm run check        # 依次执行 check:i18n、check:issuer-literals、check:boundary、typecheck、build、deploy:dry-run
npm run lint         # ESLint 检查
```

### 自动部署（GitHub → Cloudflare）

**唯一上线方式是推送 `origin/main`**，由 Cloudflare Workers Builds 自动执行 `npm run check` 与 `npm run deploy`（禁止本地手动部署）：

| 构建目标 | Build command | Deploy command |
| :--- | :--- | :--- |
| Spontra Analysis（单 Worker） | `npm run check` | `npm run deploy` |

`npm run deploy` 会先执行 D1 迁移与核对（[`migrations/`](migrations/)），再将 `dist/` 静态资产与 Worker 源码发布至 `spontra-analysis`。

---

## 📚 相关文档

- [五层分析架构](docs/spontra-analysis-architecture.md)
- [财务数据与三表](docs/financial-data.md)
- [SEC 归档](docs/sec-archive.md)
- [BusinessView 后台](docs/businessview-admin.md)
