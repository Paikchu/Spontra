# SEC 动态回放与发布

## 本地验证

从本次实测附件 MSFT-SEC-inputs.zip 解压到独立目录。目录含 13 份 XML、1 份 8-K、原始申报清单、原接口快照、已核验的模型返回和当次成功请求计量。基线校验仅覆盖原始输入。以下命令从仓库根目录运行。

```sh
(cd "$SAMPLE" && shasum -a 256 -c baseline.sha256)
node scripts/acceptance/sec-stream-replay.mjs "$SAMPLE" --serve
```

回放运行迁移到内存 SQLite，把 14 份原始文件放进本地材料存储，执行分批登记、解析、摘要、证据核对和接口合并。8-K 使用冻结的原始段落编号输出，不重新推理。可省略 --serve 仅检查并写出 replay.json。带参数时，模拟器测试通过本机 18742 端口读取样本，不使用真实账号。只有点击 SEC 链接时会访问网站。

```sh
xcodebuild -project ios/SpontraApp.xcodeproj -scheme SpontraUI \
  -destination "id=$SIMULATOR_UDID" -parallel-testing-enabled NO \
  -only-testing:SpontraAppUITests/GuestJourneyTests/testSECReplay test
```

未启动回放服务时，这个专用 UI 用例会跳过。运行后可在 xcresult 中检查展开、隐藏日常、重启、重大筛选空态、恢复和跳转。样本只含 14 份申报，重大筛选应为 0。单独用 CompanyStreamTests 中的重大收购样本验证保留逻辑。

## 发布顺序

1. 通过仓库现有发布流程应用 0105_sec_briefs.sql，再启用新 Worker。既有摘要、报告与原材料保留。先检查新申报的材料状态，再查看 sec_activity。摘要与深读分别使用 attempts 和 review_attempts。每阶段最多 4 次。材料阻塞不记为模型调用。
2. SEC_BRIEF_BACKFILL 默认为空。先填一个已启用跟踪且允许分析的代码，支持逗号分隔。每次常规发现每家公司最多补 3 份，优先可见列表，其后回溯 SEC 历史页。星号会处理所有开启的公司，须先评估总量与模型开销。清空设置停止登记下一批，已登记任务继续。历史简报不补发提醒或重跑历史深读。
3. 按公司统计历史和新文件，抽查判作日常的交易、混合交易、投票、6-K 与附件缺失。核对活动列表和财报报告指向同一编号。使用 ai_usage 区分 sec-activity 和 sec-review 的 run_id 与原材料开销。重要事项完成深读后刷新同一动态。确认无重复提醒后再扩大回填范围和分发客户端。
4. 若模型异常，先暂停对应公司的自动分析。保留现有原文、摘要和报告。数据库迁移只加列和索引，回退 Worker 不需要删除已写入的数据。

```sql
SELECT ticker, historical, json_extract(summary,'$.decision.route') AS route,
  count(*) AS total, count(summary) AS briefed, count(review) AS event_reviews,
  sum(summary IS NULL AND attempts >= 4) AS brief_errors,
  sum(review IS NULL AND review_attempts >= 4) AS review_errors
FROM sec_activity WHERE ticker = ? GROUP BY ticker, historical, route;
```

财报的独立发布状态以 research_runs 与 research_current_publications 为准。计数要与 SEC 原始编号集合对账，不能从已显示条数推断摘要覆盖率。
