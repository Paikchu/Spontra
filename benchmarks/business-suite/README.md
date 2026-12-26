# 公司业务研究跨行业回放

v1 固定半导体与计算、企业软件与云、会员零售三家公司。同一家公司可有多种业务。每家公司 8 个基于来源的独立检查项，外加六个通用维度。每轮每家公司一次。s2b 为规划截断修正后的复测，s5b 为引用校验与审查预算调整后的复测，均保留初测。适合看具体漏项和实际成本，不能据此断言平均性能差异具有统计显著性。

## 运行方式

从仓库根目录执行。离线检查不会请求模型。运行与评分会向 OpenRouter 提交公开研究材料、报告和相应的提示词并计费，使用环境变量 OPENROUTER_API_KEY。不要将密钥存入仓库。

```sh
npm ci
npm run prepare:assets
node scripts/business-benchmark/check.mjs
node scripts/business-benchmark/run.mjs .audit/business/results/s1
node scripts/business-benchmark/grade-lines.mjs .audit/business/results/s1
node scripts/business-benchmark/compare.mjs .audit/business/results 1
node --experimental-strip-types scripts/business-benchmark/verify.mjs .audit/business/results
```

每阶段从相应的源码快照启动，依次使用 s1 到 s5，并将最后一个命令的阶段数改为已完成的阶段数。新实验使用全新的结果目录，不覆盖旧报告。比较脚本核对各阶段清单与 v1 的锁文件。若需调整材料、规则、模型或回放脚本，另建版本并重跑对照。

## 隔离和边界

- build.mjs 打包实际 ResearchAgent，使用临时 Miniflare D1、R2、Durable Object 和工作区。没有生产绑定。Node 侧只向固定的模型端点转发推理请求，页面和搜索请求由每家公司的冻结资料答复，模型不能访问判卷文件。
- 年报与电话会以引用材料里的中文摘记提供。网页目录带标题和 URL，模型需要通过工具获取其他材料内容。短摘记触发直接读页长度检查后，经原有 fetch 回退读取相同材料。网址不在资料库时返回失败。真实网页检索召回、完整申报准备、财务数据表和实时招聘不在这次测试范围内。
- 规划、工具使用、生成、审查与本地发布都走实际运行路径。记录总耗时、执行耗时、模型逐请求返回、数据库用量、获取资料记录和已发布正文。总 Token 按输入加输出，缓存已经包含在输入里，推理已包含在输出里。模型服务商实际返回用量优先，另存 ai_usage 对账值。底层供应商、网络和缓存可能随请求变化。
- 盲评仅看公开材料、题目和报告正文，不提供版本、运行记录和作者提示词。八项事实各 0、2.5 或 5 分，六项通用维度各 0 到 10 分。每项必须有报告原文片段或明确遗漏。评分模型的用量和耗时单计。未发布或评分失败不计为零分，也不剔除失败样本后宣称完整均分。
- Markdown 正文是所有阶段的公共评分对象。估值假设文件另作结构、可追溯性和发布一致性测试。评测不执行自动估值，不对外发布。

初版 grade.mjs 对连续短引进行逐字校验，首次盲评三家均因省略号拼接等问题未通过。保留原始评分尝试并单计费用，正式比较统一用 judge.sha256 固定的 grade-lines.mjs。评分器指定原文非空行号，由程序提取整行，核对来源范围仍需要独立抽查。


## 五阶段边界

1. 保留变更前的实际研究引擎与内置指令，单独接入本地评测环境。
2. Planner 按业务线选择行业和收费模式。复测缩短规划提示，内置默认配置的规划改用低推理强度，补充年报线索回退，保留正文研究强度。
3. 新增专项材料检索、原文定位和并发预算控制。方法可按需选择，不保证每项都会被调用。
4. 使用同一研究模型的独立请求检查关键判断，保留模型账本，压缩证据记录。审查受时间和 Token 余额限制，未完成时记录原因。正式评分由另一款模型在研究完成后进行。
5. 从最终正文提取估值假设，按报告哈希和版本校验。复测收紧来源校验、增加研究收束提醒、将反方审查输出上限调整到 8192。报告含上下调条件，不生成证券目标价。

verify.mjs 对完整成功的回放检查模型、每笔账本、计时、正文、判分原句和估值假设的版本。失败需先在 comparison.md 中查看，不能将未完成实验视为验收通过。

## 业务引文复测

七项检索方法已合并到业务指令。早期的五阶段说明描述历史对照。使用相同 v1 输入复测新版时，可以给每次运行与评分指定独立的目录名。按实际运行顺序传入目录名，避免把未通过审查的版本当作成功样本。

```sh
node scripts/business-benchmark/compare.mjs .audit/business/results --stages after after2 after3 after4
node --experimental-strip-types scripts/business-benchmark/verify.mjs .audit/business/results
```

汇总脚本允许审查回执乱序到达，核对同一任务的模型、时间及用量。研究成本包含所有失败和修订请求。未发布稿件没有质量分，涉及未完整发布的阶段不计算相对节省。验证输出中的 `published` 表示是否完成本地发布。离线模拟测试可用 `node scripts/checks/check-business-review.mjs` 单独运行。
