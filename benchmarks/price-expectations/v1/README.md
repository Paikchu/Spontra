# 只改变股价的 CRWV 实验

本目录是历史情景实验。公司事实与假设价分开保存。[公司原始披露摘要](issuer.md)、[财务输入](issuer.json)、[模型与情景设置](experiment.json)、[事先约定的判据](rubric.md) 以 SHA256SUMS 固定。样本使用 [2026 年第三季度 10-Q](https://www.sec.gov/Archives/edgar/data/1769628/000176962826000465/crwv-20260930.htm) 和 [业绩公告](https://investors.coreweave.com/news/news-details/2026/CoreWeave-Reports-Strong-Third-Quarter-2026-Results/default.aspx)。价格均为实验输入，不能用作交易报价。

## 运行

在仓库根目录执行 `npm run test:price-expectations`。默认模式检查输入摘要、组内输入差异，并在一次性 workerd 中运行工具。默认不调用模型。

需要生成新报告时，在当前进程提供 OpenRouter 密钥，使用下列命令。只发送冻结的公开资料、Skill 指令和测试会话内容。调用会产生模型费用。目录名要使用未用过的名称，防止覆盖先前结果。

```sh
node --env-file=.dev.vars --experimental-strip-types scripts/acceptance/price-expectations.mjs --generate my-trial
```

最后可加 `controlled` 或 `open` 单跑一组。产物在 `outputs/crwv-price-study/my-trial/`。每篇包含实际提供的输入、更新后的计划、Markdown 和请求用量。用量按模型返回的实际值统计，耗时包括工具操作与模型等待。超出轮数或文件不合格保留失败记录，不用人工续写替代。

## 读法

- 同组输入除 `/workspace/in/market.json` 的 `quote.price` 外均一致。删除该字段后，逐份计算输入摘要，结果写入 manifest.json。生产追踪使用近期收盘史，实验不给历史曲线，避免加入虚拟跳空或涨跌。
- 统一假设组使用 4、5、6 倍 EV / 2027 年收入。四个价格独立运行。自主组仅跑 50 与 200 美元，去掉上述约定。对比时先看相同经营参照下的临界倍数。若模型自选倍数不同，不能直接比较两份中档结果。
- 工具走项目的 ResearchAgent 工作区、codemode:utils 与本地 SQLite。Agent 可直接写报告，研究进度与计划仅保存在各自的临时沙盒。外网、实时 SEC 读取和生产发布均关闭。宿主用 OpenRouter 工具调用驱动研究，并固定使用该 Skill 的基础计划，避免随机规划改变输入。没有使用生产调度、线上模型配置、真实联网取证或正式发布流程。
- `temperature=0` 仍不承诺全文一致。重跑比较应以同一批输入的经营门槛、证据使用、解释和下一次披露为准。对比表只判断假设下的相容性，不根据股价认定某一项坏消息已被市场吸收。
