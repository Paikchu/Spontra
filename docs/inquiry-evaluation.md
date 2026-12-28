# 私有研究验收

日常回归执行 `npm run test:chat-research`。Miniflare 启动两个真实 Agent、隔离的 D1 和 R2 以及本地测试身份。模型和网络请求由测试数据回答。场景覆盖跨来源取证、检索摘要污染、计算、私有报告读取和跨轮清理。不访问生产账户。

## 真实测试

[验收程序](../scripts/acceptance/chat-research.mjs)的真实测试会产生服务商费用。模型密钥只保留在本地 Node 进程。每次使用新的测试目录，保存资料清单、哈希和计量口径，勿将密钥、私有问题、原文或模型记录加入 Git。

1. 编译前执行 `npm ci` 和 `npm run prepare:assets`。测试目录应包含 `seed.json`（带 accession_number 的数组）、`filings/{accession_number}.json`（含 ref、filing、documents 和完整 blocks 的归档快照）、`index-only.json`（未就绪的 sec_filings 记录数组）和 `calls.json`（company_transcripts 的可核对公开资料数组）。未覆盖的来源用空数组。测试不从线上补录 SEC 文件。
2. 通过环境变量提供 `OPENROUTER_API_KEY` 和 `DEEPSEEK_API_KEY`，运行 `node scripts/acceptance/chat-research.mjs --live <新目录>`。本地仅允许模型、搜索与已命中网页的提供商读取。Worker 使用占位凭据。仅当确有独立搜索适配器时才使用 `--web-bridge`。该模式会按编号写入 `web/{n}.request.json`，适配器应在 45 秒内原子写入同编号的 `.response.json`。search 的返回值须有 results 数组，每项含 title、url、snippet、date（可空）、rerank_score。fetch 仅返回指定公开网页的 content。不得人工替换搜索请求、指定厂商、挑选页面或代答。不同检索后端的速度和覆盖不可视为同一条件。
3. 对照 `run.json` 的逐次服务商用量与账本。累计输入已含缓存，输出已含服务商计入的推理。超时、截断和重试独立计入。有请求缺失时标作未知。分开报告启动至结束、发送至简报、实际用量和失败率。并行网络时长不能直接相加。
4. 验证 `report.json` 每项引用的原文位置、所属主体、期间和计量口径，按原始变量独立重算模型影响。区分原始披露、管理层说法、第三方整理和报价。检查反面证据、验证条件和结论边界。样本只有一题时，不推断其他行业的成功率。
5. 只复核已引用的证据时，可执行 `node scripts/acceptance/inquiry-recheck.mjs <原目录> <新输出目录>` 检查旧稿能否通过当前结构校验。追加 `--live` 才会调用写作和独立审阅，使用原问题与原始已引证据，新增调用单独计费。该结果不代表重新检索或整轮端到端耗时。
