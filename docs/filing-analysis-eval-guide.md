# SEC 财报分析 Agent Benchmark 与双轨多评委测评指南

> **适用范围**：所有涉及 SEC 单份财报分析（`filing-analysis`）、季报/年报多源归并报告、要点卡片与分析师专题的 Prompt 调整、工具改动、模型切换、渲染排版或报告生成逻辑优化。（*不适用于业务地图 `business-map` / `business-guide`。*）
>
> **唯一数据源**：[`benchmarks/filing-analysis-benchmark.json`](../benchmarks/filing-analysis-benchmark.json)（Schema：`filing-benchmark.v3`）
>
> **Admin 查看入口**：**公司 › 动态（`/admin/stream`）→ 点开对应财报研读**
> - **顶部文章切换栏**：仅切换已发布的线上文章版本（`v6`、`v2` 等，按对应文章与历史版次精准联动右侧面板）；
> - **左侧看原文**：实时渲染选中文章的 HTML 产物（支持桌面 `1024px` / 手机 `390px` / 自适应宽度切换）；
> - **右侧三栏分析区**：严格按当前选中文章联动切换 **评测报告**（当同一文章存在多次评测时显示 `选择评测报告` 与 `对照` 下拉框，版本号按 `v{artifactVersion}.{evalRound}` 展示，如 `v6.1`、`v6.2`）、**Agent 思维链** 与 **数据来源**（旧路径 `/admin/benchmark` 自动跳转至动态）。

---

## 一、快速总览（30 秒看懂架构与铁律）

### 1. 三层数据结构（`filing-benchmark.v3`）

```text
benchmarks[]                     ← 1 个测试标的（如 GOOGL:10-Q:2026-09-30）
  └── versions[]                 ← 1 次文章评测记录（必填 artifactVersion + artifactHash + evalRound 挂载到对应文章；界面展示为 v{artifactVersion}.{evalRound}，如 v6.1、v6.2；未挂载的早期归档保留 v0/v1）
        └── reviews[]            ← N 位独立评委对同一篇文章同一次评测的打分与评语（支持跨模型/跨角色多人评审）
              ├── contentReview  ← 内容分析轨（100 分 · 18 小项 · 3 红线 V1–V3）
              └── visualReview   ← 视觉友好度轨（100 分 · 10 小项 · 3 红线 VV1–VV3）
```

### 2. 核心操作铁律（避免版本污染与断链）

| 场景 | 正确操作 | 禁止操作 |
| :--- | :--- | :--- |
| **改了 Prompt/代码/模型，生成了新版文章** | 向对应标的的 `versions[]` **追加**一条新记录，递增 `versionNumber`，并挂载新文章的 `artifactVersion`、`artifactHash` 与 `"evalRound": 1`（界面展示为 `v{artifactVersion}.1`） | 覆盖或删除已有历史 `versions[]`，或漏填文章挂载字段 |
| **同一篇文章（同版次、同哈希）重新评测一次（第 2 轮评测）** | 向 `versions[]` **追加**一条记录：复用同一文章的 `artifactVersion` 与 `artifactHash`，递增 `versionNumber` 并设置 `"evalRound": 2`（界面展示为 `v{artifactVersion}.2`，且自动激活「选择评测报告」下拉框） | 覆盖该文章已有第 1 轮评测记录 |
| **同一篇文章、同一轮评测内新增不同评委/模型** | 向当前评测版本的 `reviews[]` **追加**一条新 `BenchmarkJudgeReview` | 严禁为了加新评委而复制新建一个 `version` |
| **同一篇文章，先做了内容评测、后补了视觉评测** | 若为不同评委模型，向当前评测版本的 `reviews[]` 追加视觉评委；若为同一评委补全，填充其 `visualReview` | 严禁给历史上未拍截图的旧版本回溯伪造 `visualReview` |

### 3. 双轨独立计分原则

- **内容分析轨（100 分 · 18 小项）**：以异构/更强大模型或买方分析师（CFA / CPA）角色审计事实准确度、增长质量张力、三表传导、买方语感与溯源锚点。
- **视觉友好度轨（100 分 · 10 小项）**：以多模态视觉评审模型对照真实渲染截图（`1440×900 light`、`1280×800 dark`、`390×844 light/dark`）审计版式秩序、图表防碰撞、表格对齐与去 AI 模板感。
- **独立不抵消**：内容写得深但排版溢出，视觉轨照样触发红线；排版极佳但漏掉核心风险，内容轨照样扣分。

---

## 二、Benchmark 闭环工作流（Step 0 → Step 4）

```text
[Step 0] 明确优化目标 + 选定测试标的（如 GOOGL 2026 Q3 10-Q）
   │
   ▼
[Step 1] 查库确认基准：benchmarks[] 中是否已有该标的的历史版本？
   ├── 否 ──▶ 先冻结当前线上原文与多视口截图，完成双轨基线评分，写入 versions[0]（v0 Baseline）
   └── 是 ──▶ 直接以最新 version 的低分小项与 Top 3 负反馈为基线起点
   │
   ▼
[Step 2] 基于根因标签（RC-1~RC-5 / VRC-1~VRC-5）修改通用代码或 Prompt（严禁针对单家公司写特例）
   │
   ▼
[Step 3] 同输入重跑生成新版报告 → 采集多视口真实渲染截图 → 派发 1 位或多位独立评委执行双轨打分
   │
   ▼
[Step 4] 将新版「rawArticle + screenshots + reviews[]」追加写入 benchmarks[].versions[]，
         在 Admin「动态」中左文右评验收后同步更新 docs / 架构图
```

### Step 0–4 执行要点

1. **Step 0 · 对齐目标与标的**：明确**本次修改目标**（如“强化 10-Q 利息负担与表外租赁拆解”“消除分组柱状图中文标签碰撞”）及测试标的（`ticker + form + periodEnd`，可选绑定 `accessionNumber` / `topicId`）。
2. **Step 1 · 基线分流**：无基线必须先建 `v0 Baseline`；已有版本则直接以最新版本的各评委共识短板与负反馈启动优化。
3. **Step 2 · 通用化改动**：围绕根因标签改造通用分析框架、检索策略、审校规则或渲染排版引擎，禁止硬编码特定公司规则。
4. **Step 3 · 同输入复评**：使用冻结的同批材料生成新版报告，在真实 `/article-preview` 或 iOS 舞台截屏；支持同版本由**多位异构评委**独立打分以消除单模型偏好。
5. **Step 4 · 沉淀与左文右评验收**：追加新 version 后，打开 Admin **动态**页面，左侧核对原文及多视口宽度效果，右侧逐项核对 `Δ` 与评委依据。

---

## 三、轨道一：内容分析评分机制（红线否决 + 5 维 / 18 小项）

### 1. 内容一票否决红线（P0 Hard Veto）

触发任意一条，该评委的**内容总分直接封顶 59 分（判定 `FAIL` / C 级）**：

| 红线编号 | 触发条件 |
| :--- | :--- |
| **`V1` · 事实/算式失真** | 核心财务数字、单位（百万/十亿）、同比/环比方向或自算推导（增量利润率、Q4 倒推、利息覆盖等）与原始材料存在实质错误。 |
| **`V2` · 脑补未披露事实** | 将原始文件中未披露的内容（如单客户占比、芯片结构、未公开定价条款、臆测指引细节）写成既定事实，而非诚实声明信息缺口。 |
| **`V3` · 漏掉当期头号主线** | 遗漏了该份申报文件最核心的单一重大变化（如全年指引大调、重大融资摊薄、盈亏反转、会计口径重大变更）。 |

### 2. 内容 18 个细分小项（满分 100 分）

#### D1 · 事实准确与口径严谨（20 分）
| 编号 | 小项名称 | 满分 | 评分锚点（高分 vs 扣分） |
| :---: | :--- | :---: | :--- |
| **`S1.1`** | 核心财务数字与单位零误差 | **6** | 营收、利润、现金流、债务、订单储备等数字与原文/CSV 100% 一致，单位无误；每处错漏按严重度扣 2–6 分。 |
| **`S1.2`** | 同比 / 环比 / 累计口径与期间严谨 | **5** | 明确区分单季（Q3）、前九个月（9M）、TTM 与全年，同比/环比基数对齐；混淆期间或漏写期间扣分。 |
| **`S1.3`** | GAAP 与 Non-GAAP / Adjusted 界限清晰 | **5** | 严守口径标签，主动点出 Non-GAAP 剔除的关键成本（SBC、折旧、重组、利息等）；混用口径重扣。 |
| **`S1.4`** | 信息边界与未披露缺口诚实声明 | **4** | 清楚说明文件类型局限与未披露项；强行脑补或假装全知直接扣光。 |

#### D2 · 核心异动与隐蔽风险召回（25 分）
| 编号 | 小项名称 | 满分 | 评分锚点（高分 vs 扣分） |
| :---: | :--- | :---: | :--- |
| **`S2.1`** | 反直觉张力识别（增长质量背离） | **7** | 跳出管理层 PR 叙事，抓住“高增长但增量利润率下行”“收入涨但现金流恶化”等核心背离；复读新闻稿不超过 3 分。 |
| **`S2.2`** | 盈利质量与非经营项拆解 | **6** | 精准拆解经营利润 vs 净亏损差异来源（利息、SBC、减值、公允价值变动、递延税）；只报净利润不拆结构扣分。 |
| **`S2.3`** | 指引与前瞻压力测算 | **6** | 对管理层指引做隐含倒推（如全年指引减 9M 反推 Q4 所需增速/利润率）；只抄数字不倒推最多 3 分。 |
| **`S2.4`** | 附注与表外风险挖掘 | **6** | 挖出附注中的债务到期墙、可转债/ATM 摊薄、未开始租赁、大额采购承诺、客户集中度或关联交易；遗漏重点风险扣分。 |

#### D3 · 财务因果与三表传导深度（25 分）
| 编号 | 小项名称 | 满分 | 评分锚点（高分 vs 扣分） |
| :---: | :--- | :---: | :--- |
| **`S3.1`** | 业务/合同驱动到利润表的因果穿透 | **7** | 用业务量、定价、产能、合同结构解释毛利率与费用率变化，讲清 Why；纯指标罗列不超过 3 分。 |
| **`S3.2`** | 利润表 → 现金流 → 资产负债表三表联动 | **7** | 串通盈利、营运资本/预收款、Capex、自由现金流缺口与外部融资（债/股/租赁）的完整资金闭环。 |
| **`S3.3`** | 跨期边际变化聚焦 | **6** | 聚焦“相比上期/去年同期真正变了什么”，避免用大段篇幅重复公司基础介绍。 |
| **`S3.4`** | 关键假设与下季度可验证追踪指标 | **5** | 给出清晰、可量化的下期验证清单（利息上限、利润率门槛、RPO 转化节奏），而非空泛“需持续关注”。 |

#### D4 · 决策可读性与结论密度（15 分）
| 编号 | 小项名称 | 满分 | 评分锚点（高分 vs 扣分） |
| :---: | :--- | :---: | :--- |
| **`S4.1`** | 标题与前 30 秒倒金字塔结论密度 | **6** | 标题一句话点透核心矛盾，导语 + 核心要点让投资人 30 秒看懂本期真相；重点后置扣分。 |
| **`S4.2`** | 买方专业语感与零 AI 套话克制度 | **5** | 客观、冷峻、克制；出现“值得注意的是”“展现了强劲韧性”“总体而言”“双刃剑”等 AI 腔逐条扣分。 |
| **`S4.3`** | 表格 / 图表与核心论点的协同度 | **4** | 表格与图表直接支撑论点且含对比列（变动/占比）；无意义搬运原文表或与正文重复念数字扣分。 |

#### D5 · 溯源完整度与下游可消费性（15 分）
| 编号 | 小项名称 | 满分 | 评分锚点（高分 vs 扣分） |
| :---: | :--- | :---: | :--- |
| **`S5.1`** | 核心论断原文/表格行可追溯锚点覆盖率 | **5** | 关键数字与论断均有清晰出处定位（章节、附注或表格行），无凭空断言。 |
| **`S5.2`** | 关键附注与融资条款高保真摘录 | **5** | 保留具体的票据金额、利率/期限、股数上限、电力/产能等定量条款，不压成模糊形容词。 |
| **`S5.3`** | 下游 Agent 消费友好度 | **5** | 产出的判断与传导支线信息密度高，可直接支撑下游 `valuation` 与 `filingImpact` 链路继续深挖。 |

---

## 四、轨道二：视觉友好度评分机制（红线否决 + 5 维 / 10 小项）

> **标准视口范围**：桌面宽屏 `1440×900`（浅色）、窄桌面 `1280×800`（深色）、移动端 / iOS `390×844`（浅色/深色）。

### 1. 视觉一票否决红线（P0 Hard Veto）

触发任意一条，该评委的**视觉总分直接封顶 59 分（判定 `FAIL` / C 级）**：

| 红线编号 | 触发条件 |
| :--- | :--- |
| **`VV1` · 布局崩坏 / 溢出裁切 / 文字重叠** | 任意视口出现正文、卡片或图表横向溢出舞台，文字/数值被裁切不可见，或标签严重重叠遮挡导致不可读。 |
| **`VV2` · 图表或核心组件渲染失效** | 声明的 SVG 图表未绘制、空白或严重错位，交互组件失效或遮挡正文，或页面泄露原始 Markdown/HTML/CSS 源码。 |
| **`VV3` · 深浅色对比度失效 / 移动端不可读** | 深色或浅色任一主题下出现严重低对比度（脱离主题变量的硬编码颜色），或移动端（390px）退化为极小字号/无法滚动阅读。 |

### 2. 视觉 10 个细分小项（满分 100 分）

| 维度 | 编号 | 小项名称 | 满分 | 评分锚点（高分 vs 扣分） |
| :--- | :---: | :--- | :---: | :--- |
| **VD1 版式结构与空间节奏 (20)** | **`VS1.1`** | 网格对齐与留白呼吸感 | **10** | 严格对齐阅读标尺，段间/节间留白均衡；错位、拥挤或无意义空洞扣分。 |
| | **`VS1.2`** | 多视口与移动端自适应表现 | **10** | 1440/1280/390 下网格、表格与图表自适应切换自然；窄屏挤压变形扣分。 |
| **VD2 视觉层级与扫读效率 (20)** | **`VS2.1`** | 首屏焦点与核心结论视觉引导 | **10** | 首屏 3 秒内视线落在标题、核心结论与关键指标锚点；无焦点或被装饰淹没扣分。 |
| | **`VS2.2`** | 模块边界与信息分组清晰度 | **10** | 靠标题、细分隔线与留白区隔章节；边界混乱或层层嵌套边框扣分。 |
| **VD3 图表与数据表质量 (25)** | **`VS3.1`** | 图表可读性与标签防碰撞 | **13** | SVG 坐标轴、零轴、图例与中文数值标签清晰零碰撞；贴边碰撞或字号过小扣分。 |
| | **`VS3.2`** | 数据表格对齐、扫描与对比表达 | **12** | 数值列右对齐且 `tabular-nums`，变动列清晰，含安全水平滚动容器；列宽失衡扣分。 |
| **VD4 排版细节与中文阅读 (20)** | **`VS4.1`** | 信息密度与长文阅读负担控制 | **10** | 长段落配合表格、对比卡或折叠抽屉切分节奏；无断点长墙文本或过度碎片化扣分。 |
| | **`VS4.2`** | 字体对比度与中英数字混排整洁度 | **10** | 深浅双色对比度充足，中文与英文/金额格式统一（如 `1276亿美元` / `$195B–$205B`）；混排断层扣分。 |
| **VD5 风格一致与去 AI 感 (15)** | **`VS5.1`** | Spontra 研报气质与设计变量一致性 | **8** | 严守站点主题变量，呈现专业买方机构研报质感；像通用 SaaS 仪表盘或出现野色值扣分。 |
| | **`VS5.2`** | 去 LLM UI 套路与零冗余装饰 | **7** | 无堆叠圆角边框盒、无滥用胶囊徽标、无标题 emoji 或渐变大色块；存在模板感重扣。 |

### 3. 双轨等级标准（各自独立评级）

- **S 级（90–100 分）**：买方机构级 / 出版级标杆水准。
- **A 级（80–89 分）**：合格上线（无红线且各维度均衡）。
- **B 级（70–79 分）**：存在明显短板，需按负反馈单继续优化。
- **C 级（<70 分 或 触发任意红线）**：不合格，禁止上线。

---

## 五、多评委协同、共识计算与分歧处理规范

为了消除单一评委模型的盲区与打分偏好，同一个 `BenchmarkVersion` 支持录入**多位独立评委**（例如不同大模型家族、不同专业侧重角色或人类金融专家）。

1. **评委身份必填字段**：每条评委记录必须有唯一的 `reviewId`、可读显示名 `judgeName`（如 `买方资深分析师 (CFA/CPA)`、`GPT-5.4 买方风控评委`、`多模态视觉设计评委`）、底层模型标识 `judgeModel`（如 `claude-opus-4` / `gpt-5.4` / `human-cfa`）与 `evaluatedAt`。
2. **轨道按需参与**：一位评委可以**同时提交** `contentReview` + `visualReview`（全能多模态评委），也可以**只提交其中一轨**（例如纯内容评委 `visualReview: null`，或纯视觉评委 `contentReview: null`）。
3. **共识总分与区间展示**：
   - 系统分别统计内容轨与视觉轨的参评人数（`N`）；
   - 当 `N >= 2` 时，Admin 展示 **共识均值（Mean）** 及 **极差区间（Min–Max）**；
   - **红线聚合规则**：任一评委在某条红线判定 `pass: false`，顶部即亮起红线预警（标注触发比例，如 `内容红线 (1/2)`），提示人工对照左侧原文复核。
4. **分歧高亮阈值**：
   - 内容轨同一小项多位评委打分差值 `spread = max - min >= 2` 时，Admin 自动标黄提示 **`分歧 ΔX`**，并将所有评委的依据按评委名堆叠对比，方便在左侧原文直接核对谁是对的；
   - 视觉轨同一小项差值 `spread >= 3` 时同样标黄提示 **`分歧 ΔX`**。
5. **跨版本 `delta` 计算规则**：
   - 评委记录内部的 `deltaFromPrev` / `subItems[].delta`：优先对比**上一版本中同一 `judgeModel`** 的对应分数；若上一版本没有该模型，则对比上一版本的轨道均值（或记为 `null`）。
6. **截图复用规范**：多视口渲染截图统一存放在 `version.screenshots`（或在各视觉评委的 `visualReview.screenshots` 中引用同一路径），Admin 自动去重合并展示，无需为每位视觉评委重复存图。

---

## 六、负反馈机制（`RC-1` ~ `RC-5` / `VRC-1` ~ `VRC-5`）

**收敛规则**：每位评委在所评轨道**最多输出 Top 3 最高杠杆负反馈建议**（按 `预期提分 × 跨公司泛化性` 排序），禁止针对单家测试公司写死特例规则。

### 1. 内容分析根因标签（`RC-1` ~ `RC-5`）

| 根因标签 | 典型症状 | 优先排查模块 | 典型改进动作 |
| :--- | :--- | :--- | :--- |
| **`RC-1` 检索漏读** | 原文/附注/CSV 里有关键条款或风险，但报告未提及（`S2.4` / `S5.2` 低分）。 | `src/agents/company/earnings/recipe.ts`<br>`src/agents/company/earnings/start.ts` | 优化检索引导、补充必查附注清单、调整搜索与阅读轮次分配。 |
| **`RC-2` 验算缺失** | 读到数字却直接照抄，缺少增量利润率、Q4 倒推、利息覆盖或稀释测算（`S2.1` / `S2.3` / `S3.2`）。 | `src/agents/company/earnings/prompts.ts`<br>`src/agents/company/earnings/facts.ts` | 强化“遇到增速/指引/融资必先调验算工具再下结论”纪律。 |
| **`RC-3` 叙事偏软 / PR 捕获** | 被管理层新闻稿带偏，报喜不报忧、淡化亏损与摊薄（`S2.1` / `S2.2` / `S4.2`）。 | `src/agents/company/earnings/prompts.ts`<br>`src/agents/company/earnings/periodic.ts` | 强化买方质疑框架，禁用管理层公关宣传措辞。 |
| **`RC-4` 结构与表达冗余** | 结论后置、AI 套话、表格与正文重复念数字、缺边际变化（`S3.3` / `S4.1` / `S4.2` / `S4.3`）。 | `src/agents/company/earnings/prompts.ts`<br>`src/foundation/publishing/artifact/compose.ts` | 强制倒金字塔结构、禁用套话清单、约束图表只承载增量观点。 |
| **`RC-5` 审校错位** | 审校误杀深度推演导致报告保守，或放过明显口径/引用错误（`S1.1` / `S1.3` / `S5.1`）。 | `src/agents/company/earnings/semantic-audit.ts`<br>`src/agents/company/earnings/recheck.ts` | 区分“有算式支撑的推导”与“无依据脑补”，校准确定性核对规则。 |

### 2. 视觉友好度根因标签（`VRC-1` ~ `VRC-5`）

| 根因标签 | 典型症状 | 优先排查模块 | 典型改进动作 |
| :--- | :--- | :--- | :--- |
| **`VRC-1` 组件选型与版式编排** | 堆叠圆角边框盒、网格失衡、长文无切分、主次层级混乱（`VS1.1` / `VS2.1` / `VS2.2` / `VS5.2`）。 | `src/agents/company/earnings/prompts.ts`<br>`src/foundation/publishing/artifact/compose.ts` | 回归“标题 + 正文 + 细分隔线 + 按需表/图”，禁止卡片套卡片。 |
| **`VRC-2` SVG 图表与数据表渲染** | 中文标签碰撞越界、数值截断、表格列未对齐或缺同比列（`VS3.1` / `VS3.2`）。 | `src/foundation/publishing/lens/render.ts`<br>`src/foundation/publishing/lens/compile.ts` | 修正 SVG 宽字符标签避让与留白，强制表格右对齐与安全滚动包裹。 |
| **`VRC-3` 主题变量与对比度** | 深浅主题对比度不足或出现脱离主题变量的硬编码颜色（`VV3` / `VS4.2` / `VS5.1`）。 | `web/preview/tokens.css`<br>`src/foundation/publishing/artifact/theme.ts` | 对齐 Web 沙箱与 iOS `WKWebView` 同源语义变量，移除野色值。 |
| **`VRC-4` 移动端与多端响应式** | 390px 窄屏或 iOS 端横向溢出、字号过小、图表挤压（`VV1` / `VS1.2`）。 | `web/preview/artifact-frame/`<br>`src/foundation/publishing/artifact/qa.ts` | 使用容器查询与窄屏自适应规则，确保零溢出与可读字号。 |
| **`VRC-5` 中文本地化与排版格式** | 译文混排断层（如 `$195bn-2050亿美元`）、漏译英文破坏中文阅读流（`VS4.1` / `VS4.2`）。 | `src/foundation/publishing/artifact-runtime/localization.ts` | 完善区间货币本地化与中文标点空格规范，消除漏译回退。 |

---

## 七、数据文件与 `filing-benchmark.v3` 字段规范

- **唯一 JSON 文件**：`benchmarks/filing-analysis-benchmark.json`（保留顶部的 `rubric` 与 `visualRubric` 定义不变）。
- **截图存放目录**：`benchmarks/screenshots/<versionId>/`（支持 `.png` / `.jpg` / `.jpeg` / `.webp`，Vite 构建自动打包）。
- **标的匹配与文章挂载字段**：在 `benchmarks[]` 对象上务必准确填写 `ticker`、`form`、`periodEnd`，并推荐补充 `accessionNumber` 或 `topicId`，以便 Admin **动态**页面精准将该评测关联到对应的线上财报条目；每条新写入的 `versions[]` 必须填写 `artifactVersion`、`artifactHash` 与文章内轮次 `evalRound`（`1`、`2` ...），前端据此严格过滤并按 `v{artifactVersion}.{evalRound}`（如 `v6.1`、`v6.2`）展示；`versionId` 推荐使用 `eval_<ticker>_<form>_<period>_v<artifactVersion>_r<evalRound>`（历史 `v000`–`v003` 保持向后兼容）。
- **向后兼容**：前端同时兼容历史 `filing-benchmark.v2` 结构，但所有新增评测必须使用 `filing-benchmark.v3` 的 `reviews[]` 格式。

### `benchmarks[]` 完整多评委示例（1 篇文章 · 2 位评委）

```json
{
  "benchmarkKey": "TICKER:10-Q:2026-09-30",
  "ticker": "TICKER",
  "form": "10-Q",
  "periodEnd": "2026-09-30",
  "accessionNumber": "0000000000-26-000001",
  "topicId": "earnings:2026-09-30",
  "title": "Sample Company Q3 2026 10-Q",
  "versions": [
    {
      "versionId": "eval_sample_10q_2026q3_v3_r1",
      "versionNumber": 1,
      "isBaseline": false,
      "createdAt": "2026-12-03T10:00:00Z",
      "goal": "强化表外租赁与资本开支对自由现金流传导的拆解，并优化移动端图表标签防碰撞",
      "gitCommit": "a1b2c3d4",
      "generatorModel": "deepseek-flash",
      "artifactVersion": 3,
      "artifactHash": "<64位 SHA256 Artifact Hash>",
      "evalRound": 1,
      "rawArticle": {
        "format": "html",
        "content": "<!doctype html><html lang=\"zh-CN\">...</html>"
      },
      "screenshots": [
        {
          "id": "desktop-1440-light",
          "label": "桌面首屏（浅色 1440×900）",
          "viewport": "1440x900",
          "theme": "light",
          "surface": "web",
          "src": "benchmarks/screenshots/eval_sample_10q_2026q3_v001/desktop-1440-light.png",
          "caption": "1440x900 浅色首屏与核心图表渲染"
        }
      ],
      "reviews": [
        {
          "reviewId": "rev_v001_judge_a",
          "judgeName": "买方资深分析师 (CFA/CPA)",
          "judgeModel": "claude-opus-4",
          "judgeRole": "buy-side-cfa",
          "evaluatedAt": "2026-12-03T10:15:00Z",
          "overallComment": "事实与三表传导完整，仅 Q4 隐含折旧增量缺少区间灵敏度。",
          "contentReview": {
            "veto": {
              "triggered": false,
              "v1": { "pass": true, "note": "数字与口径一致" },
              "v2": { "pass": true, "note": "未披露信息边界清晰" },
              "v3": { "pass": true, "note": "完整命中当期主线" }
            },
            "totalScore": 91,
            "grade": "S",
            "deltaFromPrev": 6,
            "dimensions": {
              "D1": { "score": 20, "max": 20 },
              "D2": { "score": 22, "max": 25 },
              "D3": { "score": 22, "max": 25 },
              "D4": { "score": 14, "max": 15 },
              "D5": { "score": 13, "max": 15 }
            },
            "subItems": [
              {
                "id": "S1.1",
                "score": 6,
                "delta": 1,
                "rootCause": null,
                "evidence": "主表与附注数字 100% 一致"
              }
            ],
            "negativeFeedback": [
              {
                "priority": 1,
                "rootCause": "RC-2",
                "targetSubItems": ["S2.3", "S3.4"],
                "suggestion": "补充在建资产转固折旧对未来 4 季度营业利润率的定量拖累区间。",
                "targetFiles": ["src/agents/company/earnings/prompts.ts"]
              }
            ],
            "pairwiseVsPrev": {
              "outcome": "WIN",
              "summary": "修复了表外担保口径重复问题并补齐同比对比列"
            }
          },
          "visualReview": null
        },
        {
          "reviewId": "rev_v001_judge_b",
          "judgeName": "多模态视觉与风控复核评委",
          "judgeModel": "gpt-5.4-multimodal",
          "judgeRole": "cross-model-dual-reviewer",
          "evaluatedAt": "2026-12-03T10:25:00Z",
          "overallComment": "多视口布局稳定；内容端认为对客户集中度风险拆解偏浅，与首位评委在 S2.4 存在 2 分分歧。",
          "contentReview": {
            "veto": {
              "triggered": false,
              "v1": { "pass": true, "note": "" },
              "v2": { "pass": true, "note": "" },
              "v3": { "pass": true, "note": "" }
            },
            "totalScore": 88,
            "grade": "A",
            "deltaFromPrev": null,
            "subItems": [
              {
                "id": "S1.1",
                "score": 6,
                "delta": null,
                "rootCause": null,
                "evidence": "核心数据准确"
              }
            ],
            "negativeFeedback": [],
            "pairwiseVsPrev": null
          },
          "visualReview": {
            "judgeModel": "gpt-5.4-multimodal",
            "evaluatedAt": "2026-12-03T10:25:00Z",
            "viewports": ["1440x900 light", "390x844 dark"],
            "veto": {
              "triggered": false,
              "vv1": { "pass": true, "note": "无溢出与文字重叠" },
              "vv2": { "pass": true, "note": "SVG 图表与交互折叠均正常" },
              "vv3": { "pass": true, "note": "双色对比度达标" }
            },
            "totalScore": 92,
            "grade": "S",
            "deltaFromPrev": null,
            "dimensions": {
              "VD1": { "score": 18, "max": 20 },
              "VD2": { "score": 19, "max": 20 },
              "VD3": { "score": 22, "max": 25 },
              "VD4": { "score": 18, "max": 20 },
              "VD5": { "score": 15, "max": 15 }
            },
            "subItems": [
              {
                "id": "VS1.1",
                "score": 9,
                "delta": null,
                "viewport": "1440x900 light",
                "rootCause": "VRC-1",
                "evidence": "桌面阅读宽度对齐清晰，仅图表标题与 figcaption 略有重复"
              }
            ],
            "negativeFeedback": [
              {
                "priority": 1,
                "rootCause": "VRC-2",
                "targetSubItems": ["VS3.1"],
                "suggestion": "增大 390px 窄屏 SVG 图表坐标轴标签字号比例。",
                "targetFiles": ["src/foundation/publishing/lens/render.ts"]
              }
            ],
            "pairwiseVsPrev": null
          }
        }
      ]
    }
  ]
}
```

---

## 八、评委 Prompt 模板（即拿即用）

### 1. 内容分析评委 Prompt（输出 `BenchmarkJudgeReview` 中的 `contentReview`）

```markdown
你是一位拥有 15 年美股基本面研究经验的买方资深金融分析师（CFA / CPA），以极度严谨、反 PR 话术、擅长从 SEC 财报与附注中发现反直觉风险和商业真相著称。

你的任务是对一份由 AI 生成的 SEC 财报分析报告执行 **18 个细分小项的严格质检评分**，并输出可直接追加写入 `benchmarks/filing-analysis-benchmark.json`（`filing-benchmark.v3`）中对应 `version.reviews[]` 的 JSON 与诊断摘要。

### 严格约束
1. 唯一事实基准是下方提供的【原始 SEC 材料】。严禁依赖外部记忆补充未在材料中出现的数字。
2. 先核查 3 条红线（V1/V2/V3），再逐一为 18 个小项打分。**每个不满分的小项都必须同时引用【待评报告原文】与【原始材料依据】**，严禁泛泛而谈。
3. 严禁虚高打分：“数字全对但只是复读新闻稿”的报告总分不得超过 76 分；只有真正揭示核心张力、完成三表传导且具备买方决策价值的报告才能达到 85 分以上。
4. 若提供了【上一版本报告 Baseline】，优先对比同一评委模型（否则对比上版均值）计算 `delta = 新版得分 - 基线得分` 与 `pairwiseVsPrev`（WIN / TIE / LOSS）。

### 评分细则
- **红线一票否决（触发任一则总分封顶 59 分，评级 C）**：
  - V1 事实/算式失真 | V2 脑补未披露事实 | V3 漏掉当期头号主线
- **18 个细分小项（共 100 分）**：
  - D1 事实准确与口径严谨（20）：S1.1 数字与单位零误差(6) / S1.2 同比环比与期间严谨(5) / S1.3 GAAP与Non-GAAP界限(5) / S1.4 未披露缺口诚实声明(4)
  - D2 核心异动与隐蔽风险召回（25）：S2.1 反直觉张力识别(7) / S2.2 盈利质量与非经营项拆解(6) / S2.3 指引与前瞻压力测算(6) / S2.4 附注与表外风险挖掘(6)
  - D3 财务因果与三表传导深度（25）：S3.1 业务驱动到利润表因果(7) / S3.2 三表联动资金闭环(7) / S3.3 跨期边际变化聚焦(6) / S3.4 下季可验证追踪指标(5)
  - D4 决策可读性与结论密度（15）：S4.1 标题与前30秒倒金字塔密度(6) / S4.2 买方语感与零AI套话(5) / S4.3 图表与论点协同度(4)
  - D5 溯源与下游可消费性（15）：S5.1 原文/表格锚点覆盖率(5) / S5.2 关键附注与条款高保真摘录(5) / S5.3 下游Agent消费友好度(5)

### 输出要求
1. 先输出标准 JSON 对象（包含 `reviewId`, `judgeName`, `judgeModel`, `judgeRole`, `evaluatedAt`, `overallComment`, `contentReview: { veto, totalScore, grade, deltaFromPrev, dimensions, subItems[18项], negativeFeedback[Top 3], pairwiseVsPrev }`, `visualReview: null`）。
2. 再输出简洁中文人类可读诊断摘要（红线结果 + 18 小项表格 + Top 3 通用改造建议，根因标签限定为 `RC-1`~`RC-5`）。

---
【本次修改目标】
{{OPTIMIZATION_GOAL}}

【原始 SEC 材料】
{{RAW_FILING_EXCERPTS_AND_TABLES}}

【待评报告（当前版本）】
{{GENERATED_REPORT}}

（可选）
【上一版本报告与基线分数】
{{BASELINE_REPORT_AND_SCORES}}
```

### 2. 视觉友好度评委 Prompt（输出 `BenchmarkJudgeReview` 中的 `visualReview`）

```markdown
你是一位资深金融研究出版系统与多端界面设计评审专家，擅长审计面向专业买方投资者（Web 桌面端 + iOS 移动端 + 深浅双主题）的深度财报研究页面。

你的任务是**仅根据真实渲染截图与页面测量事实**，对一份已渲染的 SEC 财报分析报告执行 **10 个细分小项的视觉友好度质检评分**，并输出可直接写入 `benchmarks/filing-analysis-benchmark.json`（`filing-benchmark.v3`）中对应 `version.reviews[]` 的 JSON 与诊断摘要。

### 严格约束
1. **只评视觉渲染与排版阅读体验，不评价投资观点对错**（内容深度由内容轨评委负责）。
2. 先核查 3 条视觉红线（VV1 / VV2 / VV3），再逐一为 10 个小项打分。**每个不满分的小项必须明确指出对应的视口（如 `1440x900 light` / `1280x800 dark` / `390x844 light`）与截图中的具体视觉证据**。
3. **Spontra 风格基线（严反 LLM UI 模板感）**：依靠标题层级、正文段落、细分隔线与克制的数据表/SVG 图表组织信息；堆叠圆角边框盒、卡片套卡片、滥用胶囊徽标、渐变大底色块或标题 emoji 必须重扣。
4. 若提供了【上一版本截图与视觉基线分数】，逐项计算 `delta` 并给出视觉成对胜负判定（`WIN / TIE / LOSS`）。

### 评分细则
- **视觉红线一票否决（触发任一则视觉总分封顶 59 分，评级 C）**：
  - VV1 布局崩坏 / 溢出裁切 / 文字重叠 | VV2 图表或核心组件渲染失效 | VV3 深浅色对比度失效 / 移动端不可读
- **10 个细分小项（共 100 分）**：
  - VD1 版式结构与空间节奏（20）：VS1.1 网格对齐与留白呼吸感(10) / VS1.2 多视口与移动端自适应表现(10)
  - VD2 视觉层级与扫读效率（20）：VS2.1 首屏焦点与核心结论视觉引导(10) / VS2.2 模块边界与信息分组清晰度(10)
  - VD3 图表与数据表呈现质量（25）：VS3.1 图表可读性与标签防碰撞(13) / VS3.2 数据表格对齐、扫描与对比表达(12)
  - VD4 排版细节与中文阅读舒适度（20）：VS4.1 信息密度与长文阅读负担控制(10) / VS4.2 字体对比度与中英数字混排整洁度(10)
  - VD5 风格一致性与去 AI 模板感（15）：VS5.1 Spontra 研报气质与设计变量一致性(8) / VS5.2 去 LLM UI 套路与零冗余装饰(7)

### 输出要求
1. 先输出标准 JSON（若追加新视觉评委，则输出完整 `BenchmarkJudgeReview` 且 `visualReview` 必填；若同一评委模型已存在记录，则输出其 `visualReview` 对象：`judgeModel`, `evaluatedAt`, `viewports`, `veto`, `totalScore`, `grade`, `deltaFromPrev`, `dimensions`, `subItems[10项]`, `negativeFeedback[Top 3]`, `pairwiseVsPrev`）。
2. 再输出简洁中文人类可读视觉诊断摘要（红线结果 + 10 小项表格 + Top 3 通用排版改进建议，根因标签限定为 `VRC-1`~`VRC-5`）。

---
【本次修改目标】
{{OPTIMIZATION_GOAL}}

【多视口真实渲染截图清单】
{{RENDERED_SCREENSHOTS}}

【程序测量摘要（可选）】
{{PROGRAMMATIC_QA_METRICS}}

（可选）
【上一版本渲染截图与视觉基线分数】
{{BASELINE_VISUAL_REVIEW_AND_SCREENSHOTS}}
```
